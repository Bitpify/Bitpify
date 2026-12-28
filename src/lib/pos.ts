// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Point of sale: sell at a counter, paid in Bitcoin through the shop's own payment app. The screen is
 * routes/admin/pos.tsx, the rules are in core/pos.ts, what follows the payment is in lib/posPaid.ts.
 *
 *   quote ──▶ charge: one batch reserves the order (channel 'pos'), its stock and the till's key ──▶ invoice at once,
 *   whatever the shop's approval setting ──▶ the till shows the code and asks for the state every few seconds
 *
 * A counter sale is an ordinary order. Prices, stock, discounts and VAT are worked out here; payment goes through the
 * same state machine as any order (lib/orders.ts), which alone marks it paid. Without an email the order's buyer
 * fields are empty and it has no blind index, so nothing groups walk-in customers together or writes to them.
 */
import { getProducts, resolveKey, splitKey, type Product } from '../core/catalog';
import { countryCode, countryName } from '../core/countries';
import { loadLiveDiscounts } from '../core/discounts';
import { loadLocations, type StockLocation } from '../core/locations';
import { quantityRule } from '../core/quantityRules';
import { resolvePicks } from '../core/addons';
import { paymentPolicy, invoiceExpiryMs } from '../core/paymentPolicy';
import { pickDiscounts } from '../core/placeOrder';
import { counterBlock, isOpenState, payTarget, saleState, stateText, type Sale, type SaleState } from '../core/pos';
import { priceTip, tipSettings } from '../core/pwyw';
import { createOrderId, isOrderId, reserveOrder, StockError } from '../core/stock';
import { DEFAULT_COUNTRY } from '../core/store';
import { formatRate, taxMode } from '../core/vat';
import { orderTax, taxTermsFor, vatOnTop, type TaxLine, type TaxTerms } from '../core/orderTax';
import { t as t9n } from '../i18n/index.ts';
import { notifyOwner } from '../core/notify';
import type { Env, OrderView, Settings } from '../types';
import { btcpayReady, ensureInvoice, issueStaffInvoice } from './autoInvoice';
import { getInvoice, getInvoicePaymentMethods, markInvoiceInvalid } from './btcpay';
import { sha256Hex } from './crypto';
import { storeSuspended } from './managed';
import { addEvent, applyInvoice, bitcoinDue, canSendInvoice, closeOrder, fromOtherConnection, getLines, getOrder, issuedInvoice, ORDER_SELECT, refreshFromBtcpay } from './orders';
import { eidx, orderSealKeys } from './pii';
import { addonLines, lineTotal } from './addons';
import { counterCredit, returnOfSale, returnStatements, type Credit } from './posExchange';
import { checkReplaced, emailReceipt, handOver, lateOnClosedSale, SALE_WINDOW_MS } from './posPaid';
import { orderLang } from './mail';
import { qrSvg } from './qr';
import { fromTzInput, money, toTzInput } from './util';
import { emitWebhook } from './webhooks';

export const posOn = (s: Pick<Settings, 'pos_enabled'>) => s.pos_enabled === 1;

export type Refused = { ok: false; status: 400 | 404 | 409 | 502 | 503; code: string; error: string; slug?: string };
const refuse = (status: Refused['status'], code: string, error: string, slug?: string): Refused => ({ ok: false, status, code, error, slug });

/** Who is selling: the signed-in staff member, and their name for the order's timeline. */
export type Seller = { id: string; name: string; /** May open Orders: no time limit on exchanges. */ orders?: boolean };

// ── Where the sale happens ───────────────────────────────────────────────

/** ISO code of the shop's own country for counter sales, or null when neither the owner nor the file says. */
export const shopCountry = (s: Pick<Settings, 'pos_country'>): string | null => countryCode(s.pos_country) ?? countryCode(DEFAULT_COUNTRY);

/** The goods change hands at the counter, so the counter's country decides the VAT, never the customer's. */
export const counterCountry = (s: Pick<Settings, 'pos_country'>, at: StockLocation | null): string | null => countryCode(at?.country) ?? shopCountry(s);

type Picked = Awaited<ReturnType<typeof pickDiscounts>>;

/** The one place a counter sale's VAT is worked out: each product's rate in the counter's country. The order keeps these terms. */
async function counterVat(db: D1Database, s: Settings, country: string, picked: Picked): Promise<{ terms: TaxTerms; taxLines: TaxLine[] }> {
  const terms = await taxTermsFor(db, { mode: taxMode(s), country, slugs: picked.lineSlugs });
  const lines = picked.lineCents.map((cents, i) => ({ slug: picked.lineSlugs[i], cents, breakCents: picked.lineBreaks[picked.lineSlugs[i]] ?? 0, extraCents: picked.lineExtras[picked.lineSlugs[i]] ?? 0 }));
  return { terms, taxLines: lines };
}

export const sellingLocations = async (db: D1Database) => (await loadLocations(db)).filter((l) => l.active);

// ── Quote ────────────────────────────────────────────────────────────────

export type Quote = {
  /** In the order the till sent them; prices with what was added. */
  lines: { slug: string; name: string; quantity: number; unitCents: number; lineCents: number }[];
  subtotalCents: number;
  discounts: { title: string; cents: number }[];
  /** Codes that change nothing, with the reason. A charge is refused while there is one. */
  codeErrors: { code: string; message: string }[];
  tipCents: number;
  /** One row per rate. */
  vat: { label: string; cents: number }[];
  /** VAT is added on top of the prices, not included in them. */
  vatAdded: boolean;
  /** What the customer pays. */
  dueCents: number;
  /** An exchange: what comes back, what of it pays for this sale, and what is left for the customer. */
  exchange: { items: { name: string; quantity: number }[]; creditCents: number; refundCents: number } | null;
};

type Priced = { ok: true; quote: Quote; at: StockLocation | null; country: string; terms: TaxTerms; picked: Picked; tip: { cents: number; maxPct: number } | null; totalCents: number; credit: Credit | null };

/** Prices a sale from the shop's own data. Writes nothing. */
export async function quoteSale(env: Env, s: Settings, sale: Sale, by?: Pick<Seller, 'orders'>): Promise<Priced | Refused> {
  const db = env.DB;
  const locations = await sellingLocations(db);
  const at = locations.find((l) => l.id === sale.locationId) ?? null;
  if (locations.length && !at) return refuse(400, 'location', 'Pick the location you are selling from.');
  const country = counterCountry(s, at);
  if (!country) return refuse(409, 'country', 'The owner has to set the shop’s country first (Settings → Point of sale): it decides the VAT.');

  const products = await getProducts(db, sale.lines.map((l) => l.slug));
  const lines: Quote['lines'] = [];
  for (const l of sale.lines) {
    const p = products.get(splitKey(l.slug).slug);
    const block = p ? counterBlock(p) : null;
    const item = p && resolveKey(p, l.slug);
    if (!p || block || !item) return refuse(409, 'not_sellable', p && block ? `${p.name} can’t be sold here: ${block}.` : 'This item is no longer in the shop. Remove it.', l.slug);
    const name = item.title ? `${p.name} — ${item.title}` : p.name;
    // Minimums and case sizes are for buyers: the counter sells single items from an open case.
    const most = quantityRule(p).max;
    if (l.quantity > most) return refuse(409, 'too_many', `One sale can have at most ${most} of ${name} (${p.maxQty === null ? 'Settings → Order limits' : 'set on the product'}).`, l.slug);
    for (const x of sale.sent) {
      if (x.slug !== l.slug) continue;
      const extras = resolvePicks(p, x.picks);
      if (!extras.ok) return refuse(409, 'addons', extras.error, l.slug);
      const unitCents = item.priceCents + extras.unitCents;
      lines[sale.sent.indexOf(x)] = { slug: l.slug, name, quantity: x.quantity, unitCents, lineCents: unitCents * x.quantity };
    }
  }

  const idx = sale.email ? await eidx(sale.email) : null;
  const picked = await pickDiscounts(db, [...products.values()], sale.lines, sale.codes, idx, () => 0, null, !idx);
  // Nothing ships, so a free-shipping discount does nothing here and must not use up one of its uses.
  picked.applied = picked.applied.filter((a) => !a.freeShipping);
  const live = sale.codes.length ? await loadLiveDiscounts(db) : [];
  const codeErrors = sale.codes.flatMap((code) => {
    const d = live.find((x) => x.method === 'code' && x.code === code);
    if (d?.type === 'shipping') return [{ code, message: 'This code is for shipping, and nothing ships here.' }];
    if (d?.oncePerCustomer && !idx) return [{ code, message: 'This code works once per customer. Enter the customer’s email to use it.' }];
    return picked.codeErrors.filter((e) => e.code === code);
  });
  const discountCents = Math.min(picked.goodsCents, picked.breakCents + picked.discountCents);
  const tips = tipSettings(s);
  const tip = priceTip(tips, picked.subtotalCents - discountCents, sale.tip);
  if (!tip.ok) return refuse(400, 'tip', tip.error);
  const { terms, taxLines } = await counterVat(db, s, country, picked);
  const back = sale.exchange ? await counterCredit(db, s, sale.exchange, !!by?.orders, { terms, lines: taxLines, discountCents }) : null;
  if (back && !back.ok) return refuse(409, back.unknown ? 'exchange_unknown' : 'exchange', back.error);
  const credit = back?.credit ?? null;
  const vat = orderTax(terms, taxLines, discountCents + (credit?.discountCents ?? 0), 0);
  const added = terms.mode === 'exclusive';
  const totalCents = picked.subtotalCents - discountCents - (credit?.discountCents ?? 0) + tip.cents;
  const dueCents = totalCents + vatOnTop(terms, vat);
  return {
    ok: true, at, country, terms, picked, totalCents, credit,
    tip: tip.cents > 0 ? { cents: tip.cents, maxPct: tips.maxPercent } : null,
    quote: {
      lines, subtotalCents: picked.subtotalCents, codeErrors, tipCents: tip.cents, dueCents,
      discounts: [...picked.breaks.map((b) => ({ title: b.title, cents: b.amountCents })), ...picked.applied.map((a) => ({ title: a.discount.title, cents: a.amountCents }))].filter((d) => d.cents > 0),
      vat: vat.bands.filter((b) => b.rate > 0).map((b) => ({ label: added ? `VAT ${formatRate(b.rate)}` : `Includes ${formatRate(b.rate)} VAT`, cents: b.vat })),
      vatAdded: added && vat.vatCents > 0,
      exchange: credit && { items: credit.returned.map((l) => ({ name: l.name, quantity: l.quantity })), creditCents: credit.discountCents, refundCents: credit.refundCents },
    },
  };
}

// ── Charge ───────────────────────────────────────────────────────────────

const cartHash = async (sale: Sale) => sha256Hex(JSON.stringify([
  [...sale.lines].sort((a, b) => (a.slug < b.slug ? -1 : 1)).map((l) => [l.slug, l.quantity]), sale.codes, sale.tip, sale.locationId, sale.expectCents, !!sale.email, !!sale.note,
  // Typed add-ons are the customer's words: only a keyed fingerprint of them is kept.
  ...(sale.exchange ? [[sale.exchange.orderId, sale.exchange.lines.map((l) => [l.slug, l.quantity]), sale.exchange.reason, sale.exchange.restock]] : []),
  ...(sale.sent.some((l) => Object.keys(l.picks).length) ? [await eidx(JSON.stringify(sale.sent.map((l) => [l.slug, l.quantity, l.picks])))] : []),
]));

type SaleRow = { order_id: string; cart_sha256: string; admin_id: string };
const saleByKey = (db: D1Database, key: string) =>
  db.prepare('SELECT order_id, cart_sha256, admin_id FROM pos_sales WHERE client_key = ?1').bind(key).first<SaleRow>();

export type Charged = { ok: true; order: OrderView; /** The invoice could not be made yet; the sale stands. */ problem: string | null };

/** A key that was already used: the same sale again, or refused when it was for another cart or another cashier. */
async function replay(env: Env, s: Settings, row: SaleRow, sale: Sale, by: Seller, fetchImpl?: typeof fetch): Promise<Charged | Refused> {
  if (row.cart_sha256 !== await cartHash(sale) || row.admin_id !== by.id) return refuse(409, 'already_charged', 'This sale was already charged. Look at it under Sales before you start another.');
  return invoiceNow(env, s, row.order_id, by, fetchImpl);
}

/** The invoice, made at once: the customer is standing there, so the shop's approve-by-hand setting does not apply. */
async function invoiceNow(env: Env, s: Settings, id: string, by: Seller, fetchImpl?: typeof fetch): Promise<Charged> {
  const o = (await getOrder(env.DB, id))!;
  // An exchange with nothing to pay whose handover was interrupted.
  if (o.status === 'paid') return { ok: true, order: await handOver(env, o), problem: null };
  if (o.status !== 'reserved') return { ok: true, order: o, problem: null };
  const r = await ensureInvoice(env, s, o, { shippingCents: 0, email: false, author: by.name, fetchImpl });
  const order = (await getOrder(env.DB, id))!;
  // Cancelled while the payment app was answering: the new invoice must not stay payable.
  if (order.status === 'cancelled' && order.btcpay_invoice_id) await markInvoiceInvalid(env, order.btcpay_invoice_id, fetchImpl).catch(() => undefined);
  return { ok: true, order, problem: r.ok || r.pending ? null : 'The payment app did not make an invoice.' };
}

export async function chargeSale(env: Env, s: Settings, sale: Sale, by: Seller, fetchImpl?: typeof fetch): Promise<Charged | Refused> {
  const db = env.DB;
  if (storeSuspended(env)) return refuse(503, 'suspended', 'This store is suspended, so it can’t sell right now.');
  const noApp = () => refuse(503, 'payments_not_connected', 'No payment app is connected. The owner connects one in Settings → Payments.');
  if (!sale.exchange && !btcpayReady(env)) return noApp();
  const before = await saleByKey(db, sale.key!);
  if (before) return replay(env, s, before, sale, by, fetchImpl);

  const priced = await quoteSale(env, s, sale, by);
  if (!priced.ok) return priced;
  const { quote, picked, credit } = priced;
  if (quote.codeErrors.length) return refuse(409, 'code', `${quote.codeErrors[0]!.code}: ${quote.codeErrors[0]!.message}`);
  if (quote.dueCents !== sale.expectCents) return refuse(409, 'price_changed', 'The total changed. Check the new one with the customer, then charge again.');
  const free = !!credit && quote.dueCents === 0;
  if (!free && !btcpayReady(env)) return noApp();
  if (quote.dueCents < 1 && !free) return refuse(409, 'nothing_due', 'There is nothing to pay, and an invoice of 0 can’t be paid in Bitcoin.');

  const id = createOrderId();
  const t = Date.now();
  // An exchange belongs to the customer of the old order, who is known when they gave an email then.
  const known = credit?.order.buyer_email.includes('@') ? credit.order.buyer_email : null;
  try {
    await reserveOrder(db, {
      id, channel: 'pos', locationId: priced.at?.id ?? null, status: 'reserved', seal: orderSealKeys(),
      lines: sale.lines,
      // Nothing may be sold that is not there: an empty list refuses any line that would go on backorder.
      seenBackorders: {},
      buyerName: '', buyerEmail: sale.email ?? known ?? '', buyerCountry: countryName(priced.country), buyerNote: sale.note,
      shipping: { name: 'Counter sale', quoteCents: 0 },
      discounts: picked.applied.map((a) => ({
        id: a.discount.id, amountCents: a.amountCents, freeShipping: false, title: a.discount.title, code: a.discount.code,
        usageLimit: a.discount.usageLimit, oncePerCustomer: a.discount.oncePerCustomer,
      })),
      extraDiscounts: [...picked.breaks, ...(credit ? [{ title: t9n('Exchange credit', undefined, orderLang(s, credit.order)), amountCents: credit.discountCents }] : [])],
      // The credit is money, not a sale: it pays for add-ons too.
      discountAddons: !!credit, lineBreaks: picked.lineBreaks,
      taxTerms: priced.terms,
      tip: priced.tip,
      also: [
        // The order is priced again inside reserveOrder. If a price moved in between, none of it happens.
        db.prepare('INSERT INTO exchange_guard (sentinel) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND total_cents = ?2)').bind(id, priced.totalCents),
        db.prepare("INSERT INTO cms_order_meta (order_id, source, paid_at, customer_id, updated_at) VALUES (?1, 'admin', ?3, ?4, ?2)").bind(id, t, free ? t : null, credit?.order.customer_id ?? null),
        db.prepare('INSERT INTO pos_sales (order_id, client_key, cart_sha256, admin_id, location_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
          .bind(id, sale.key, await cartHash(sale), by.id, priced.at?.id ?? null, t),
        ...(credit ? returnStatements(db, credit, id, by.name, t) : []),
        ...(free ? [db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id)] : []),
      ],
    });
  } catch (e) {
    // The other of two taps was first (it may also have taken the last piece): its order is this sale.
    const twin = await saleByKey(db, sale.key!);
    if (twin) return replay(env, s, twin, sale, by, fetchImpl);
    if (!(e instanceof StockError)) throw e;
    const name = quote.lines.find((l) => l.slug === e.slug)?.name;
    if (e.code === 'unavailable' || e.code === 'backorder') return refuse(409, 'out_of_stock', `There is not enough stock${name ? ` of ${name}` : ''}. Someone may have just bought it.`, e.slug);
    if (e.code === 'exchange' || e.code === 'price_changed') return refuse(409, 'price_changed', 'A price changed just now. Check the new total with the customer, then charge again.');
    if (e.code === 'addons') return refuse(409, 'addons', e.message, e.slug);
    if (e.code === 'discount') return refuse(409, 'code', 'A discount in this sale was used up just now.');
    return refuse(409, 'refused', e.message);
  }
  await addEvent(db, id, 'system', `Counter sale by ${by.name}${priced.at ? ` at ${priced.at.name}` : ''} — stock reserved`, by.name);
  if (credit) {
    const list = (l: { name: string; quantity: number }[]) => l.map((x) => `${x.quantity}× ${x.name}`).join(', ');
    await addEvent(db, credit.order.id, 'return', `Exchange at the counter by ${by.name}: ${list(credit.returned)} for ${list(quote.lines)}. New sale ${id}.${credit.refundCents ? ` ${money(credit.refundCents)} left to refund for the price difference.` : ''}`, by.name);
    await addEvent(db, id, 'system', `Exchange for items of order ${credit.order.id}. Exchange credit ${money(credit.discountCents)}, to pay ${money(quote.dueCents)}.`, by.name);
  }
  await emitWebhook(env, 'order.created', id);
  if (free) {
    const o = (await getOrder(db, id))!;
    await emailReceipt(env, s, o, await getLines(db, id));
    await notifyOwner(env, { title: `🔁 ${id} exchanged`, body: `At the counter, for items of order ${credit.order.id}. Nothing to pay.${credit.refundCents ? ` ${money(credit.refundCents)} left to refund.` : ''}` });
    await emitWebhook(env, 'order.paid', id);
  }
  return invoiceNow(env, s, id, by, fetchImpl);
}

// ── Looking at sales ─────────────────────────────────────────────────────

/** Midnight in the shop's time zone, in ms. */
export const dayStart = (t = Date.now()): number => fromTzInput(`${toTzInput(t).slice(0, 10)}T00:00`)!;

/**
 * What a cashier may see: counter sales that are open, or were made or paid today. Older ones are in Orders, for staff
 * with that permission.
 */
const MINE = `SELECT p.order_id FROM pos_sales p JOIN orders x ON x.id = p.order_id LEFT JOIN cms_order_meta y ON y.order_id = p.order_id
  WHERE p.created_at > ?1 AND (p.created_at >= ?2 OR y.paid_at >= ?2 OR x.status IN ('reserved', 'awaiting_payment'))`;

export async function loadSale(db: D1Database, id: string, t = Date.now()): Promise<OrderView | null> {
  if (!isOrderId(id)) return null;
  const mine = await db.prepare(`SELECT 1 FROM (${MINE}) WHERE order_id = ?3`).bind(t - SALE_WINDOW_MS, dayStart(t), id).first();
  const o = mine ? await getOrder(db, id) : null;
  return o?.channel === 'pos' ? o : null;
}

export type SaleBrief = { id: string; state: SaleState; title: string; tone: string; total: string; at: number; open: boolean };

const brief = (o: OrderView): SaleBrief => {
  const state = saleState(o);
  const x = stateText(state, { confirmations: paymentPolicy.confirmationsBeforeShipment, status: o.status });
  return { id: o.id, state, title: x.title, tone: x.tone, total: money(bitcoinDue(o)), at: o.created_ms, open: isOpenState(state) && o.status !== 'expired' };
};

/** Today's sales and every open one, newest first. The open ones are asked for in the payment app, a few at a time. */
export async function listSales(env: Env, s: Settings, t = Date.now()): Promise<SaleBrief[]> {
  const read = async () => (await env.DB.prepare(`${ORDER_SELECT} WHERE o.channel = 'pos' AND o.id IN (${MINE}) ORDER BY o.created_at DESC LIMIT 200`)
    .bind(t - SALE_WINDOW_MS, dayStart(t)).all<OrderView>()).results;
  const list = await read();
  const stale = list.filter((o) => o.status === 'awaiting_payment' && (o.invoice_checked_at ?? 0) < t - 30_000).slice(0, 5);
  if (!stale.length) return list.map(brief);
  await Promise.all(stale.map((o) => refreshFromBtcpay(env, s, o, 30_000)));
  return (await read()).map(brief);
}

export type SaleView = SaleBrief & {
  text: string;
  lines: { name: string; quantity: number; total: string; extras: string[] }[];
  /** When the invoice runs out (ms), while it can be paid. */
  expiresAt: number | null;
  /** Changes when the code has to be fetched again (a new invoice, or part of it paid). */
  payKey: string | null;
  /** The payment app's own page for this invoice, with every way to pay it offers. */
  payPage: string | null;
  canCancel: boolean;
  canRetry: boolean;
  receipt: boolean;
  /** An exchange: what the customer brought back, and what to do with it now. */
  back: { order: string; items: string[]; text: string; left: string | null } | null;
};

const PAYABLE: readonly SaleState[] = ['waiting', 'part_paid'];

/** One sale as the till shows it. No buyer details in it. */
export async function saleView(env: Env, o: OrderView): Promise<SaleView> {
  const claim = o.status === 'reserved'
    ? await env.DB.prepare('SELECT 1 FROM cms_order_meta WHERE order_id = ?1 AND invoice_claim IS NOT NULL AND invoice_claim_at > ?2').bind(o.id, Date.now() - 30_000).first() : null;
  const state = saleState(o, !!claim);
  const x = stateText(state, { confirmations: paymentPolicy.confirmationsBeforeShipment, status: o.status });
  const payable = PAYABLE.includes(state), back = await returnOfSale(env.DB, o.id);
  return {
    ...brief(o), state, title: x.title, tone: x.tone, text: x.text,
    lines: (await getLines(env.DB, o.id)).map((l) => ({ name: l.name, quantity: l.quantity, total: money(lineTotal(l)), extras: addonLines(l) })),
    expiresAt: payable && o.invoice_sent_at ? Date.parse(o.invoice_sent_at) + invoiceExpiryMs() : null,
    payKey: payable ? `${o.btcpay_invoice_id}:${o.invoice_additional ?? ''}` : null,
    payPage: payable ? o.checkout_link : null,
    canCancel: ['no_invoice', 'held', 'waiting', 'expired'].includes(state) && o.status !== 'expired',
    canRetry: (state === 'no_invoice' || state === 'expired') && canSendInvoice(o),
    receipt: state === 'paid',
    back: back && {
      order: back.orderId, items: back.items.map((l) => `${l.quantity} × ${l.name}`),
      text: state === 'paid' ? 'Keep the returned items.' : state === 'cancelled' || o.status === 'expired' ? 'No exchange: give the returned items back.' : 'Keep the returned items aside until this is paid.',
      left: back.refundCents && state !== 'cancelled' && o.status !== 'expired' ? money(back.refundCents) : null,
    },
  };
}

const svgUri = (text: string, label: string) => { try { return `data:image/svg+xml,${encodeURIComponent(qrSvg(text, label))}`; } catch { return null; } };

/**
 * The codes for the customer: the on-chain address with the amount still due, and the payment app's page (which also
 * covers any other way to pay the app offers). Without the first, the page's code is the one to show.
 */
export async function payView(env: Env, o: OrderView, fetchImpl?: typeof fetch): Promise<{ btc: string | null; qr: string | null; pageQr: string | null }> {
  if (!o.btcpay_invoice_id || !PAYABLE.includes(saleState(o))) return { btc: null, qr: null, pageQr: null };
  let target: ReturnType<typeof payTarget> = null;
  try { target = payTarget(await getInvoicePaymentMethods(env, o.btcpay_invoice_id, fetchImpl)); } catch (e) { console.error('counter payment code', o.id, e instanceof Error ? e.name : 'Error'); }
  return { btc: target?.btc ?? null, qr: target ? svgUri(target.uri, 'Bitcoin payment code') : null, pageQr: o.checkout_link ? svgUri(o.checkout_link, 'Payment page code') : null };
}

// ── Try again, cancel ────────────────────────────────────────────────────

/** A sale without an invoice, or whose invoice ran out: a new one. The old one is voided first, and never replaced once paid. */
export async function retrySale(env: Env, s: Settings, o: OrderView, by: Seller, fetchImpl?: typeof fetch): Promise<Charged | Refused> {
  if (!canSendInvoice(o) || saleState(o) === 'attention') return refuse(409, 'state', 'This sale can’t get a new code now.');
  if (!btcpayReady(env)) return refuse(503, 'payments_not_connected', 'No payment app is connected. The owner connects one in Settings → Payments.');
  try {
    return { ok: true, order: await issueStaffInvoice(env, s, o, 0, { email: false, author: by.name, fetchImpl }), problem: null };
  } catch (e) {
    console.error('counter invoice', o.id, e instanceof Error ? e.name : 'Error');
    return refuse(502, 'invoice', 'The payment app did not make an invoice. Try again in a moment, or cancel the sale.');
  }
}

const PAID_NOW = 'The customer has just paid. To take the goods back, record a return in Orders.';

/**
 * Cancels an unpaid sale: its stock goes back in the batch that closes it, then the invoice is voided. The payment app
 * is asked first, and a sale with any money on it is not cancelled here. If a payment slips in between the question and
 * the void, the sale stays cancelled and the money shows in Payment issues (here, by webhook, or by the job).
 */
export async function cancelSale(env: Env, s: Settings, sale: OrderView, by: Seller, fetchImpl?: typeof fetch): Promise<{ ok: true; order: OrderView } | Refused> {
  const db = env.DB;
  const again = async () => (await getOrder(db, sale.id))!;
  let o = sale;
  if (o.status === 'cancelled' || o.status === 'expired') return { ok: true, order: o };
  if (o.status === 'reserved' && await db.prepare('SELECT 1 FROM cms_order_meta WHERE order_id = ?1 AND invoice_claim IS NOT NULL AND invoice_claim_at > ?2').bind(o.id, Date.now() - 30_000).first()) {
    return refuse(409, 'busy', 'The invoice is being made. Try again in a few seconds.');
  }
  const invoice = o.btcpay_invoice_id;
  if (invoice) {
    if (fromOtherConnection(env, await issuedInvoice(db, invoice))) return refuse(409, 'attention', 'This sale’s invoice is in a payment app the shop no longer uses. The owner has to check it there.');
    let inv;
    try { inv = await getInvoice(env, invoice, fetchImpl); } catch { return refuse(502, 'app_unreachable', 'The payment app did not answer, so it isn’t known whether the customer has paid. Try again in a moment.'); }
    if (!inv) return refuse(409, 'attention', 'The payment app does not know this invoice. The owner has to check it.');
    o = await applyInvoice(env, s, o, inv);
    // The customer may have paid a code that a new one replaced.
    try { if (await checkReplaced(env, o, fetchImpl)) o = await again(); } catch { console.error('replaced codes', o.id); }
  }
  const state = saleState(o);
  if (o.status === 'cancelled' || o.status === 'expired') return { ok: true, order: o };
  if (state === 'paid') return refuse(409, 'paid', PAID_NOW);
  if (state === 'seen' || state === 'part_paid' || state === 'underpaid') return refuse(409, state, 'Money has arrived for this sale, so it can’t be cancelled here. Leave it open; if it is never paid in full, the owner finds it in Payment issues.');
  if (state === 'attention') return refuse(409, state, 'The owner has to look at this sale first.');
  if (!(await closeOrder(env, o, 'cancelled', false, by.name))) {
    // It moved on in between: paid, or closed by someone else.
    o = await again();
    return o.status === 'cancelled' || o.status === 'expired' ? { ok: true, order: o } : refuse(409, 'paid', PAID_NOW);
  }
  if (invoice) {
    try { await markInvoiceInvalid(env, invoice, fetchImpl); } catch { /* read back below; the job tries again */ }
    try {
      const inv = await getInvoice(env, invoice, fetchImpl);
      if (inv) await lateOnClosedSale(env, await applyInvoice(env, s, await again(), inv), inv, fetchImpl);
    } catch { console.error('counter sale void', o.id); }
  }
  return { ok: true, order: await again() };
}

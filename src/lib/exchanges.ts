// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Exchanges in returns (core/exchange.ts for the arithmetic). The replacement is an ordinary order of its own, so
 * stock, shipments, tracking, the Bitcoin invoice, its webhooks and expiry all work as for any order:
 *
 * - nothing left to pay: it is created as paid and can ship, free of charge;
 * - something left to pay: it is invoiced for that difference and ships only once paid. If the invoice runs out, the
 *   order expires, its stock goes back and the exchange counts as never made.
 *
 * The return record, the replacement order and its stock are written in one batch.
 */
import type { LineAddons, Picks } from '../core/addons';
import { addonNames, staffLines } from './addons';
import { fillStatement } from '../core/backorders';
import { forOrder, orderDone } from '../core/locations';
import { getProducts, splitKey, CURRENCY } from '../core/catalog';
import { exchangedSql, overReturnedSql, priceExchange, priceMixedExchange, voidExchangeSql, type ExchangeMoney } from '../core/exchange';
import { newPickupCode } from '../core/shipping';
import { createOrderId, pricedLines, reserveOrder, RETURN_REASONS, StockError, type ReturnReason } from '../core/stock';
import { taxMode, type TaxMode } from '../core/vat';
import { orderTax, singleRate, stampedTerms, taxLinesOf, taxTermsFor, type TaxTerms } from '../core/orderTax';
import { parseCheck } from './vies';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import { t } from '../i18n/index.ts';
import type { Env, OrderLine, OrderView, Settings } from '../types';
import { btcpayReady, ensureInvoice } from './autoInvoice';
import { exchangeEmail, orderLang, sendMail } from './mail';
import { onTerms } from '../core/deposits';
import { addEvent, getLines, getOrder, orderLink } from './orders';
import { owedCents } from './orderEdits';
import { orderSealKeys } from './pii';
import { exchangedCents, giftContext, listRefunds, refundedCents } from './refunds';
import { currentMarket } from '../core/market.ts';
import { money, moneyOn } from './util';
import { emitWebhook } from './webhooks';

export type ItemQty = { slug: string; quantity: number };
export type ExchangeRequest = { returned: ItemQty[]; replacement: (ItemQty & { picks?: Picks })[]; waive?: boolean };

export type ReturnedRow = { id: number; lines: string; exchange_order_id: string | null; received_at: number | null; restocked: number; void: number; replacement_status: string | null; counter_restock: number | null };

/** Every return of the order, with what became of its exchange. */
export async function listReturnRows(db: D1Database, orderId: string): Promise<ReturnedRow[]> {
  return (await db.prepare(
    `SELECT r.*, ${voidExchangeSql('r')} AS void, (SELECT status FROM orders x WHERE x.id = r.exchange_order_id) AS replacement_status
       FROM order_returns r WHERE r.order_id = ?1 ORDER BY r.created_at, r.id`,
  ).bind(orderId).all<ReturnedRow>()).results ?? [];
}

/** Pieces of each line already returned or exchanged. */
export function returnedPieces(rows: Pick<ReturnedRow, 'lines' | 'void' | 'received_at'>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (r.void && r.received_at == null) continue;
    for (const l of JSON.parse(r.lines) as ItemQty[]) out.set(l.slug, (out.get(l.slug) ?? 0) + l.quantity);
  }
  return out;
}

/** For the order pages: the order this one replaces items of, and the replacements made for this one. */
export async function exchangeLinks(db: D1Database, orderId: string): Promise<{ replaces: string | null; replacedBy: string[] }> {
  const { results } = await db.prepare(
    `SELECT order_id, exchange_order_id FROM order_returns r
      WHERE exchange_order_id = ?1 OR (order_id = ?1 AND exchange_order_id IS NOT NULL AND NOT ${voidExchangeSql('r')})`,
  ).bind(orderId).all<{ order_id: string; exchange_order_id: string }>();
  return {
    replaces: results.find((r) => r.exchange_order_id === orderId)?.order_id ?? null,
    replacedBy: results.filter((r) => r.order_id === orderId).map((r) => r.exchange_order_id),
  };
}

/** Why this order can't have an exchange, or null. Staff text. `counter`: at the till, where the goods change hands and nothing is sent. */
export async function exchangeBlocked(db: D1Database, o: OrderView, counter = false): Promise<string | null> {
  if (o.channel === 'pos' && !counter) return 'This was sold at the counter. Exchange it at the till, once that is on in Settings → Point of sale. Or record a return.';
  if (o.status !== 'shipped') return 'Exchanges start once the whole order has shipped. Before that, record a return or cancel.';
  if (onTerms(o)) return 'This order is on payment terms and not paid yet. Record a return and take it off what is owed, then create a new order.';
  if (o.shipping_kind === 'pickup' && !o.delivered_at) return 'This order has not been picked up yet.';
  if (o.pii_erased_at && !counter) return 'The buyer’s details were erased, so nothing can be sent. Create a new order with the address they give you.';
  if (o.flag === 'needs_attention') return 'This order’s payment needs attention first.';
  if (o.currency !== CURRENCY) return `This order is in ${o.currency}, not the shop currency.`;
  if (owedCents(o, refundedCents(await listRefunds(db, o.id)))) return `Refund the ${money(owedCents(o, refundedCents(await listRefunds(db, o.id))))} owed from the change to this order first.`;
  if ((await exchangeLinks(db, o.id)).replaces) return 'This order is itself a replacement. Record a return and create a new order instead.';
  return null;
}

/** What the buyer paid for the order, VAT included: the most that refunds and exchanges together can use. */
export const paidCents = (o: OrderView) => o.invoice_total_cents != null
  // The invoice is only for what a balance did not cover.
  ? o.invoice_total_cents + (o.tender_cents ?? 0)
  : o.total_cents + (o.shipping_cents ?? 0) + (o.vat_mode === 'exclusive' ? o.vat_cents ?? 0 : 0);

/**
 * What the buyer paid for each line in all, without shipping: less what a price rule took off that line and its share
 * of the other discounts. An order from before rates were stored has one rate.
 */
const paidPerLine = (o: OrderView, lines: OrderLine[], sold: TaxTerms | null) => {
  const own = taxLinesOf(lines).map((l) => ({ slug: l.slug, off: Math.min(l.cents, l.breakCents ?? 0), cents: l.cents }));
  return orderTax(
    sold ?? { mode: (o.vat_mode ?? 'off') as TaxMode, country: '', stdBps: o.vat_rate_bps ?? 0, rates: {}, reverse: false },
    own.map((l) => ({ slug: l.slug, cents: l.cents - l.off })), Math.max(0, (o.discount_cents ?? 0) - own.reduce((n, l) => n + l.off, 0)), 0,
  ).lines.map((l, i) => ({ slug: l.slug, quantity: lines[i].quantity, paidCents: l.paidCents }));
};

export type Quote = ExchangeMoney & {
  returned: (ItemQty & { name: string })[];
  /** lineCents: with its add-ons. */
  replacement: (ItemQty & { name: string; lineCents: number; addons: LineAddons[] })[];
  subtotalCents: number;
  seen: number;
  lockedCents: number;
  tax: { mode: TaxMode; rateBps: number; vatCents: number };
  /** What the replacement is sold at: today's rates, and reverse charge when the order it replaces was sold under it. */
  terms: TaxTerms;
};

/** What comes back, checked against the order, and what the buyer paid for it. */
export async function returnedValue(db: D1Database, o: OrderView, wanted: readonly ItemQty[]) {
  const fail = (error: string) => ({ ok: false as const, error });
  const [lines, rows] = [await getLines(db, o.id), await listReturnRows(db, o.id)];
  const gone = returnedPieces(rows);
  const asked = wanted.filter((r) => r.quantity !== 0);
  if (!asked.length) return fail('Pick at least one item that comes back.');
  const returned: (ItemQty & { name: string })[] = [];
  for (const r of asked) {
    const line = lines.find((l) => l.slug === r.slug);
    const left = line ? line.quantity - (gone.get(r.slug) ?? 0) : 0;
    if (!line || line.digital || !Number.isInteger(r.quantity) || r.quantity < 0 || r.quantity > left || returned.some((n) => n.slug === r.slug)) {
      return fail(line?.digital ? `${line.name} is a digital item and can’t be exchanged.` : `You can exchange at most ${Math.max(0, left)} of ${line?.name ?? r.slug}.`);
    }
    returned.push({ ...r, name: line.name });
  }
  const sold = stampedTerms(o, lines);
  // Value still out on gift cards this order bought can't pay for a replacement too.
  const lockedCents = (await giftContext(db, o.id)).lockedCents;
  const spent = refundedCents(await listRefunds(db, o.id)) + await exchangedCents(db, o.id) + lockedCents;
  return { ok: true as const, lines, seen: rows.length, returned, sold, lockedCents, paidLines: paidPerLine(o, lines, sold), refundableCents: paidCents(o) - spent };
}

/**
 * Checked inside the transaction that writes the return: the order still stands, nobody added a return meanwhile (a
 * double submit), and no piece or cent is used twice.
 */
export const returnGuard = (db: D1Database, o: OrderView, seen: number, lockedCents: number) => db.prepare(
  `INSERT INTO exchange_guard (sentinel) SELECT 1
    WHERE NOT EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND status = 'shipped')
       OR (SELECT COUNT(*) FROM order_returns WHERE order_id = ?1) <> ?2
       OR (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1) + ${exchangedSql} > ?3
       OR ${overReturnedSql}`,
).bind(o.id, seen + 1, paidCents(o) - lockedCents);

export async function quoteExchange(db: D1Database, s: Settings, o: OrderView, input: ExchangeRequest): Promise<{ ok: true; quote: Quote } | { ok: false; error: string }> {
  const fail = (error: string) => ({ ok: false as const, error });
  const blocked = await exchangeBlocked(db, o);
  if (blocked) return fail(blocked);
  const back = await returnedValue(db, o, input.returned);
  if (!back.ok) return back;
  const { lines, returned, sold, refundableCents } = back;
  // The same key twice is one line.
  const wanted = staffLines(input.replacement.filter((r) => r.quantity !== 0).map((r) => ({ slug: r.slug, quantity: r.quantity, picks: r.picks ?? {} })));
  if (!wanted.length) return fail('Pick at least one replacement item and its quantity.');
  const products = await getProducts(db, wanted.map((l) => l.slug));
  let priced: Awaited<ReturnType<typeof pricedLines>>;
  try {
    priced = await pricedLines(db, wanted);
  } catch (e) {
    if (e instanceof StockError) return fail(e.message);
    throw e;
  }
  const replacement: Quote['replacement'] = [];
  for (const l of priced) {
    const p = products.get(splitKey(l.slug).slug)!;
    if (p.kind !== 'physical') return fail(`${p.name} does not ship, so it can’t be a replacement.`);
    replacement.push({ slug: l.slug, quantity: l.quantity, lineCents: l.lineCents + l.addonCents, addons: wanted.find((w) => w.slug === l.slug)!.addons, name: (l.variantTitle ? `${p.name} — ${l.variantTitle}` : p.name) + addonNames(l.addons) });
  }
  const mode = taxMode(s);
  // Under reverse charge the replacement is too: it is part of the same sale, to the same business and country.
  const terms = await taxTermsFor(db, { mode, country: o.buyer_country, slugs: replacement.map((l) => l.slug), reverse: !!sold?.reverse });
  const newLines = priced.map((l) => ({ slug: l.slug, cents: l.lineCents, extraCents: l.addonCents }));
  // Extras are worked out line by line: a credit comes off the products first (core/orderTax.ts).
  const oneRate = !newLines.some((l) => l.extraCents) && singleRate(terms, newLines) && (!sold || singleRate(sold, taxLinesOf(lines)));
  const m = !oneRate ? priceMixedExchange({
    paidLines: back.paidLines,
    returned, terms, replacement: newLines, refundableCents, waive: input.waive,
  }) : priceExchange({
    // Gift card lines are never discounted, so none of the order's discount belongs to them. A price rule's saving
    // belongs to its own line (break_cents); only the rest of the discount is shared out.
    bought: lines.map((l) => ({ slug: l.slug, quantity: l.quantity, lineCents: l.giftCard ? 0 : l.line_cents - (l.break_cents ?? 0) })),
    orderDiscountCents: Math.max(0, (o.discount_cents ?? 0) - lines.reduce((n, l) => n + (l.break_cents ?? 0), 0)),
    returned,
    soldTax: { mode: (o.vat_mode ?? 'off') as TaxMode, rateBps: o.vat_rate_bps ?? 0 },
    tax: { mode, rateBps: orderTax(terms, newLines, 0, 0).rateBps },
    replacementCents: replacement.map((l) => l.lineCents),
    refundableCents,
    waive: input.waive,
  });
  const vat = orderTax(terms, newLines, m.discountCents, 0);
  return {
    ok: true,
    quote: {
      ...m, lockedCents: back.lockedCents, returned, replacement, seen: back.seen,
      subtotalCents: replacement.reduce((n, l) => n + l.lineCents, 0),
      tax: { mode, rateBps: vat.rateBps, vatCents: vat.vatCents }, terms,
    },
  };
}

export type CreateInput = ExchangeRequest & {
  reason: ReturnReason;
  note: string;
  author: string;
  /** The person confirming is the owner. */
  owner?: boolean;
  /** What the preview showed: nothing is created when prices, refunds or returns moved since. */
  expect: { dueCents: number; creditCents: number; seen: number };
  fetchImpl?: typeof fetch;
};

export type Created =
  | { ok: true; orderId: string; quote: Quote; invoiced: boolean; invoiceError: string | null; emailed: boolean }
  | { ok: false; error: string };

export const OWNER_ONLY = 'Only the owner can confirm an exchange with nothing to pay, because the replacement can ship before the returned items arrive.';
const CHANGED = 'Prices or the order changed since the preview. Check the new figures and confirm again.';

export async function createExchange(env: Env, s: Settings, o: OrderView, input: CreateInput, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Created> {
  const db = env.DB;
  if (!(input.reason in RETURN_REASONS)) return { ok: false, error: 'Pick a reason.' };
  const q = await quoteExchange(db, s, o, input);
  if (!q.ok) return q;
  const quote = q.quote;
  if (quote.dueCents !== input.expect.dueCents || quote.creditCents !== input.expect.creditCents || quote.seen !== input.expect.seen) return { ok: false, error: CHANGED };
  // Nothing to pay means the replacement can ship before the returned items are back: the owner decides that.
  if (!quote.dueCents && !input.owner) return { ok: false, error: OWNER_ONLY };

  const id = createOrderId();
  const at = Date.now();
  const free = quote.dueCents === 0;
  const kind = o.shipping_kind ?? 'ship';
  const returnedLines = quote.returned.map((l) => ({ slug: l.slug, quantity: l.quantity }));
  const reserve = () => reserveOrder(db, {
    id,
    lines: quote.replacement.map((l) => ({ slug: l.slug, quantity: l.quantity, addons: l.addons })),
    // The credit is money, not a sale: it pays for extras too.
    discountAddons: true,
    buyerName: o.buyer_name,
    buyerEmail: o.buyer_email,
    buyerCountry: o.buyer_country,
    buyerAddress: o.buyer_address,
    buyerCity: o.buyer_city,
    buyerPostalCode: o.buyer_postal_code,
    buyerPhone: o.buyer_phone,
    lang: o.lang,
    // The replacement reads in the currency of the order it replaces (set for the request, routes/admin/index.tsx).
    market: currentMarket(),
    seal: orderSealKeys(),
    extraDiscounts: [{ title: t('Exchange credit', undefined, orderLang(s, o)), amountCents: quote.discountCents }],
    // Replacements ship free of charge, the same way as the order they replace.
    shipping: { name: o.shipping_rate || 'Exchange', quoteCents: 0, kind, rateId: o.shipping_rate_id },
    locker: kind === 'locker' ? o.buyer_locker : null,
    pickupCode: kind === 'pickup' ? newPickupCode() : null,
    vat: { rateBps: quote.tax.rateBps, vatCents: quote.tax.vatCents, netCents: 0 },
    vatMode: quote.tax.rateBps > 0 && quote.tax.mode !== 'off' ? quote.tax.mode : null,
    taxTerms: quote.terms,
    vatCheck: quote.terms.reverse ? parseCheck(o.vat_check) : null,
    company: o.buyer_company, vatId: o.buyer_vat_id, companyId: o.company_id,
    also: [
      db.prepare(
        `INSERT INTO order_returns (order_id, lines, reason, note, restocked, refund_cents, author, created_at, exchange_order_id, credit_cents)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?9)`,
      ).bind(o.id, JSON.stringify(returnedLines), input.reason, input.note.slice(0, 1000), quote.refundCents, input.author, at, id, quote.creditCents),
      // After the rows above, and at the price previewed.
      returnGuard(db, o, quote.seen, quote.lockedCents),
      db.prepare('INSERT INTO exchange_guard (sentinel) SELECT 1 WHERE (SELECT subtotal_cents FROM orders WHERE id = ?1) <> ?2').bind(id, quote.subtotalCents),
      db.prepare('INSERT INTO cms_order_meta (order_id, source, shipping_cents, paid_at, customer_id, updated_at) VALUES (?1, \'admin\', 0, ?2, ?3, ?4)')
        .bind(id, free ? at : null, o.customer_id ?? null, at),
      ...(free ? [db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(id)] : []),
      db.prepare("UPDATE return_requests SET status = 'closed', closed_at = ?2 WHERE order_id = ?1 AND status = 'open'").bind(o.id, at),
    ],
  });
  try {
    // A clashing pickup code (very unlikely) rolls the batch back; try another one.
    for (let attempt = 1; ; attempt++) {
      try { await reserve(); break; } catch (e) {
        if (!(e instanceof StockError && e.code === 'pickup_code') || attempt >= 5) throw e;
      }
    }
  } catch (e) {
    if (!(e instanceof StockError)) throw e;
    if (e.code === 'unavailable') return { ok: false, error: `Not enough stock${e.slug ? ` for ${e.slug}` : ''}. Nothing was changed.` };
    return { ok: false, error: e.code === 'exchange' ? CHANGED : e.message };
  }

  const items = (l: { name: string; quantity: number }[]) => l.map((x) => `${x.quantity}× ${x.name}`).join(', ');
  const summary = `${items(quote.returned)} for ${items(quote.replacement)}`;
  await addEvent(db, o.id, 'return', `Exchange by ${input.author}: ${summary}. Replacement order ${id}.${quote.refundCents ? ` ${money(quote.refundCents)} left to refund for the price difference.` : ''}`, input.author);
  await addEvent(db, id, 'system', `Replacement for order ${o.id}, created by ${input.author} (stock reserved)${input.waive ? ', price difference waived' : ''}. Exchange credit ${money(quote.discountCents)}, to pay ${money(quote.dueCents)}.`, input.author);
  await emitWebhook(env, 'order.created', id, { ctx });

  let fresh = (await getOrder(db, id))!;
  let invoiced = false;
  let invoiceError: string | null = null;
  let emailed = false;
  if (free) {
    await emitWebhook(env, 'order.paid', id, { ctx });
    const r = await sendMail(env, { to: fresh.buyer_email, ...exchangeEmail(s, fresh, await getLines(db, id), o.id, quote.refundCents ? moneyOn(o, quote.refundCents) : '', await orderLink(env, id)) });
    await addEvent(db, id, 'email', r.ok ? 'Exchange confirmation emailed to the buyer' : `Exchange email failed: ${r.error}`);
    emailed = r.ok;
  } else if (btcpayReady(env)) {
    const r = await ensureInvoice(env, s, fresh, { shippingCents: 0, email: true, author: input.author, fetchImpl: input.fetchImpl });
    invoiced = r.ok;
    if (!r.ok) invoiceError = r.error;
  } else {
    invoiceError = 'No payment app is connected.';
  }
  return { ok: true, orderId: id, quote, invoiced, invoiceError, emailed };
}

/**
 * The returned items of an exchange arrived. Recorded once; with `restock` they go back on sale in the same batch.
 * Refused for an exchange that fell through before anything arrived: record a plain return for those items.
 */
export async function receiveExchange(db: D1Database, orderId: string, returnId: number, restock: boolean): Promise<boolean> {
  const iso = new Date().toISOString();
  const res = await db.batch<{ id: number }>([
    ...(restock ? [forOrder(db, orderId)] : []),
    db.prepare(
      `UPDATE order_returns SET received_at = ?1, restocked = ?2
        WHERE id = ?3 AND order_id = ?4 AND exchange_order_id IS NOT NULL AND counter_restock IS NULL AND received_at IS NULL AND NOT ${voidExchangeSql('order_returns')}
        RETURNING id`,
    ).bind(Date.now(), restock ? 1 : 0, returnId, orderId),
    ...(restock ? [
      db.prepare(
        // A returned bundle goes back as the items its order recorded.
        `UPDATE stock SET qty = qty + (SELECT SUM(json_extract(j.value, '$.quantity') * v.per_unit) FROM order_returns r, json_each(r.lines) j, order_line_stock v
              WHERE r.id = ?1 AND v.order_id = r.order_id AND v.line_slug = json_extract(j.value, '$.slug') AND v.slug = stock.slug), updated_at = ?2
          WHERE changes() = 1 AND slug IN (SELECT v.slug FROM order_returns r, json_each(r.lines) j, order_line_stock v
              WHERE r.id = ?1 AND v.order_id = r.order_id AND v.line_slug = json_extract(j.value, '$.slug'))`,
      ).bind(returnId, iso),
      orderDone(db),
      htmlCacheBump(db),
      fillStatement(db),
    ] : []),
  ]);
  return res[restock ? 1 : 0].results.length === 1;
}


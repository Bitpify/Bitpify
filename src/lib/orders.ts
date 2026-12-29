// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Orders live in `orders`, `order_lines` and `stock` (migrations/0001_shop.sql).
 * The checkout (core/placeOrder.ts) writes them; everything else only moves
 * orders.status along these transitions:
 *
 *   reserved ──invoice──▶ awaiting_payment ──BTCPay Settled──▶ paid ──ship──▶ shipped
 *       │                      │
 *       │                      ├── Processing: still awaiting_payment (confirmations)
 *       │                      └── Expired/Invalid: grace, then expired (stock restored)
 *       └──────────── cancel / expire (stock restored by restoreOrder) ───┘
 *
 * Staff can bring an expired order back to awaiting_payment with a new invoice (lib/reopen.ts): its stock is taken again.
 *
 * Everything extra (shipping quote, BTCPay invoice, tracking, flags) is in
 * cms_order_meta.
 */
import { namesIn } from '../core/lineText';
import { isLang } from '../i18n/index';
import { eidx, openOrder, sealOrderPii } from './pii';
import type { Env, Flag, Issue, OrderLine, OrderView, Settings } from '../types';
import { getInvoice, getPaymentTxids, type Invoice } from './btcpay';
import { hmacSha256Hex, timingSafeEqual } from './crypto';
import { invoiceEmail, orderDeclinedEmail, orderPaidEmail, sendMail } from './mail';
import { notifyOwner } from '../core/notify';
import { emitWebhook } from './webhooks';
import { expiryReleasePolicy, type ExpiryRelease } from '../core/paymentPolicy.ts';
import { restoreOrder } from './site';
import { fillStatement } from '../core/backorders';
import { forOrder, orderDone } from '../core/locations';
import { restockOrder } from '../core/stock';
import { orderComponents } from '../core/bundles';
import { addonsOfOrder } from './addons';
import { appOfShop } from './paymentApp';
import { orderTax, stampedTerms, taxLinesOf, taxTermsFor } from '../core/orderTax';
import { IMAGE_REF_RE, keySlugSql, splitKey } from '../core/catalog';
import { money, now } from './util';
import { onOrderPaid } from './subscriptions';
import { issueGiftCards } from './giftcards';
import { digitalBlock, onPaidDigital, revokeAccess } from './digital';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import { pickupFor } from './pickup';
import { dropFilesOfOrder } from './parcels/files';
import { emailReceipt, handOver } from './posPaid';
// The cycle (orderEdits imports this file) is safe: only called inside a request.
import { applyChangeInvoice, changeByInvoice, pendingChange } from './orderEdits';
import { applyBalanceInvoice, balanceInvoice, balanceMoving, onDepositPaid } from './balances';
import { awaitsBalance, fullValue, onTerms } from '../core/deposits';

const META_COLS = `m.source, m.shipping_cents, m.invoice_total_cents, m.btcpay_invoice_id, m.checkout_link, m.invoice_status,
  m.invoice_additional, m.invoice_hold, m.invoice_checked_at, COALESCE(m.invoice_attempts, 0) AS invoice_attempts, m.invoice_next_at, m.stock_release_at, m.invoice_invalidate_id,
  COALESCE(m.flag, '') AS flag, COALESCE(m.flag_note, '') AS flag_note, m.paid_at,
  COALESCE(m.issue, '') AS issue, COALESCE(m.issue_invoice, '') AS issue_invoice, m.issue_at, m.issue_resolved_at, COALESCE(m.issue_resolution, '') AS issue_resolution, COALESCE(m.issue_payout_link, '') AS issue_payout_link,
  COALESCE(m.tracking_carrier, '') AS tracking_carrier, COALESCE(m.tracking_number, '') AS tracking_number,
  COALESCE(m.tracking_status, '') AS tracking_status, COALESCE(m.tracking_code, '') AS tracking_code, m.tracking_checked_at,
  m.shipped_at, m.delivered_at, m.pii_erased_at, m.shipping_erased_at, (SELECT e.value_cents FROM order_edits e WHERE e.order_id = o.id AND e.status = 'applied' ORDER BY e.rowid DESC LIMIT 1) AS edited_value_cents, m.customer_id, COALESCE(m.preorder_note, '') AS preorder_note, (SELECT COALESCE(SUM(b.backorder_qty), 0) FROM order_lines b WHERE b.order_id = o.id) AS backorder_units, COALESCE(m.delivery, '') AS delivery, COALESCE(m.payment_txids, '') AS payment_txids`;

export const ORDER_SELECT = `SELECT o.id, o.status, o.company_id, o.currency, o.total_cents, o.market_id, o.buyer_currency, o.buyer_rate, o.buyer_shown, o.duty_cents, o.duty_terms, o.subtotal_cents, o.discount_cents, o.discount_title, o.discount_lines, o.free_shipping, o.shipping_rate, o.shipping_quote_cents, o.vat_rate_bps, o.vat_cents, o.vat_mode, o.vat_country, o.vat_std_bps, o.vat_reverse, o.vat_relief_cents, o.vat_bands, o.vat_check, COALESCE(o.shipping_kind, 'ship') AS shipping_kind, o.shipping_rate_id, o.local_delivery, COALESCE(o.tip_cents, 0) AS tip_cents, o.tip_max_pct, o.tender_cents, o.deposit_cents, o.balance_open, o.terms_days, o.owed_less_cents, o.po_number, ob.deposit_paid_at, ob.requested_at AS balance_requested_at, ob.due_at AS balance_due_at, ob.paid_at AS balance_paid_at, ob.invoice_id AS balance_invoice_id, o.buyer_name, o.buyer_email, o.buyer_country,
  o.buyer_address, o.buyer_city, o.buyer_postal_code, o.buyer_phone, o.buyer_note, o.buyer_pii, o.buyer_email_idx, o.ack_optional, o.invoice_sent_at, o.lang, o.channel,
  o.created_at, o.updated_at, CAST(strftime('%s', o.created_at) AS INTEGER) * 1000 AS created_ms, (SELECT COUNT(*) FROM order_shipments sh WHERE sh.order_id = o.id) AS parcels, (SELECT group_concat(tag, ',') FROM (SELECT tag FROM order_tags WHERE order_id = o.id ORDER BY tag)) AS tag_list, ${META_COLS}
  FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id LEFT JOIN order_balances ob ON ob.order_id = o.id`;

/** One order with buyer fields opened (lib/pii.ts). */
export async function getOrder(db: D1Database, id: string): Promise<OrderView | null> {
  return openOrder(await db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).bind(id).first<OrderView>());
}

export async function getLines(db: D1Database, id: string): Promise<OrderLine[]> {
  const { results } = await db
    .prepare(`SELECT l.slug, l.quantity, l.unit_price_cents, l.line_cents, l.variant_title, l.chosen_amount, l.chosen_unit, l.chosen_min, l.chosen_max, l.gift_card, l.break_cents, l.addon_cents, l.vat_rate_bps, l.vat_cents, l.backorder_qty, l.backorder_owed, l.backorder_date, (SELECT lang FROM orders WHERE id = l.order_id) AS olang, (SELECT value FROM cms_settings WHERE key = 'machine_translation_approval') AS strict, p.name AS pname, p.images AS pimages, p.weight_g AS pweight, p.kind AS pkind, v.image AS vimage, v.sku AS vsku
              FROM order_lines l
              LEFT JOIN products p ON p.slug = ${keySlugSql('l.slug')}
              LEFT JOIN product_variants v ON instr(l.slug, ':') > 0 AND v.product_slug = p.slug AND v.id = substr(l.slug, instr(l.slug, ':') + 1)
              WHERE l.order_id = ? ORDER BY l.slug`)
    .bind(id)
    .all<Omit<OrderLine, 'name' | 'image' | 'weightG' | 'digital' | 'giftCard'> & { gift_card: number; olang: string | null; strict: string | null; pname: string | null; pimages: string | null; pweight: number | null; pkind: string | null; vimage: string | null; vsku: string | null }>();
  const [components, addons] = await Promise.all([orderComponents(db, id), addonsOfOrder(db, id)]);
  // A bundle without a weight of its own weighs what its items weigh.
  const itemWeights = new Map(components.size
    ? (await db.prepare(
        `SELECT c.line_slug AS slug, SUM(c.quantity * p.weight_g) AS g FROM order_line_components c
           JOIN products p ON p.slug = ${keySlugSql('c.slug')} WHERE c.order_id = ?1 GROUP BY c.line_slug`,
      ).bind(id).all<{ slug: string; g: number | null }>()).results.map((x) => [x.slug, x.g])
    : []);
  const lines = results.map(({ pname, pimages, pweight, pkind, vimage, vsku, gift_card, olang: _l, strict: _s, ...l }): OrderLine => {
    let image: string | null = vimage && IMAGE_REF_RE.test(vimage) ? vimage : null;
    if (!image) try { const first = JSON.parse(pimages ?? '[]')[0]; image = typeof first === 'string' && IMAGE_REF_RE.test(first) ? first : null; } catch { /* none */ }
    const base = pname ?? splitKey(l.slug).slug;
    const digital = pkind === 'digital';
    const contents = components.get(l.slug), extras = addons.get(l.slug);
    return { ...l, ...(contents ? { components: contents } : {}), ...(extras ? { addons: extras } : {}), weightG: digital ? null : pweight ?? itemWeights.get(l.slug) ?? null, digital, giftCard: gift_card === 1, sku: vsku ?? '', name: l.variant_title ? `${base} — ${l.variant_title}` : base, image };
  });
  // The names in the language the order was placed in, for the emails the buyer gets (lib/mail.ts).
  const lang = results[0]?.olang;
  if (isLang(lang)) (await namesIn(db, lines, lang, results[0].strict === '1')).forEach((n, i) => { lines[i].inLang = { lang, ...n }; });
  return lines;
}

/**
 * What the buyer pays: items + quoted shipping (once quoted), by Bitcoin and from a balance together.
 * The invoice (cms_order_meta.invoice_total_cents) is only for what the balance does not cover.
 */
export const invoiceTotal = (o: OrderView) => (o.invoice_total_cents != null ? o.invoice_total_cents + (o.tender_cents ?? 0)
  // Paid in two: the first payment, until the rest is added to it (lib/balances.ts).
  : o.deposit_cents != null && o.balance_open ? o.deposit_cents : onTerms(o) ? fullValue(o) : o.total_cents + (o.shipping_cents ?? 0));
/**
 * What the order is worth. Differs from invoiceTotal (what was paid) only after a paid order's items were changed to
 * cost less (lib/orderEdits.ts): the difference is owed to the buyer. And on an order paid in two, until the rest is paid.
 */
export const orderValue = (o: OrderView) => o.edited_value_cents ?? (o.deposit_cents != null && o.balance_open ? fullValue(o) : invoiceTotal(o));
/** The part of it paid (or still to pay) in Bitcoin. */
export const bitcoinDue = (o: OrderView) => Math.max(0, invoiceTotal(o) - (o.tender_cents ?? 0));

export async function updateMeta(db: D1Database, id: string, patch: Record<string, unknown>, source: 'web' | 'admin' = 'web') {
  const keys = Object.keys(patch);
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO cms_order_meta(order_id, source, updated_at) VALUES (?, ?, ?)').bind(id, source, now()),
    db.prepare(`UPDATE cms_order_meta SET ${[...keys.map((k) => `${k} = ?`), 'updated_at = ?'].join(', ')} WHERE order_id = ?`)
      .bind(...keys.map((k) => patch[k] as any), now(), id),
  ]);
}

export async function addEvent(db: D1Database, orderId: string, kind: string, message: string, author = '') {
  await db.prepare('INSERT INTO cms_order_events(order_id, at, kind, author, message) VALUES (?,?,?,?,?)')
    .bind(orderId, now(), kind, author, message).run();
}

// ── Status presentation ──────────────────────────────────────────────────
export type Badge = [label: string, cls: string];

/** Staff may create or replace an invoice: still reserved, or unpaid and expired / due to release. */
export function canSendInvoice(o: Pick<OrderView, 'status' | 'flag' | 'stock_release_at'>): boolean {
  return o.status === 'reserved' || (o.status === 'awaiting_payment' && (o.flag === 'invoice_expired' || o.stock_release_at != null));
}

/** The payment app is holding the invoice for the owner's decision, and has not decided yet. */
export const awaitingApproval = (o: Partial<Pick<OrderView, 'invoice_hold' | 'invoice_status'>>) => o.invoice_hold === 'pending' && o.invoice_status === 'New';

export function paymentBadge(o: Pick<OrderView, 'status' | 'flag'> & Partial<Pick<OrderView, 'invoice_hold' | 'invoice_status' | 'balance_open' | 'terms_days' | 'balance_due_at'>>): Badge {
  if (o.flag === 'needs_attention') return ['Needs attention', 'b-bad'];
  if (onTerms(o as OrderView)) return o.balance_due_at && o.balance_due_at < now() ? ['Overdue', 'b-bad'] : ['Payment due', 'b-warn'];
  if (o.status === 'awaiting_payment' && awaitingApproval(o)) return ['Awaiting approval', 'b-warn'];
  switch (o.status) {
    case 'reserved': return ['Order request', 'b-warn'];
    case 'awaiting_payment':
      if (o.flag === 'processing') return ['Confirming', 'b-info'];
      if (o.flag === 'invoice_expired') return ['Invoice expired', 'b-bad'];
      return ['Invoice sent', 'b-warn'];
    case 'paid':
      if (o.balance_open) return ['Deposit paid', 'b-warn'];
      return ['Paid', 'b-ok'];
    case 'shipped': return ['Paid', 'b-ok'];
    case 'cancelled': return ['Cancelled', ''];
    case 'expired': return ['Expired', ''];
  }
}

/**
 * Pickup orders reuse the fulfilment states: paid = to prepare, shipped without a delivery = ready for pickup,
 * delivered = picked up. No new status, so retention, reports and webhooks treat them like any other order.
 */
export function fulfillmentBadge(o: Pick<OrderView, 'status' | 'delivered_at'> & { balance_open?: number; terms_days?: number | null; parcels?: number; shipping_kind?: string | null; channel?: string | null; local_delivery?: string | null }): Badge | null {
  if (o.channel === 'pos' && o.status === 'shipped') return ['Handed over', 'b-ok'];
  if (awaitsBalance(o as OrderView)) return ['Balance due', 'b-warn'];
  if (o.shipping_kind === 'pickup') {
    if (o.status === 'paid') return ['Preparing for pickup', 'b-warn'];
    if (o.status === 'shipped') return o.delivered_at ? ['Picked up', 'b-ok'] : ['Ready for pickup', 'b-info'];
    return null;
  }
  if (o.local_delivery != null && o.status === 'shipped') return o.delivered_at ? ['Delivered', 'b-ok'] : ['Out for delivery', 'b-info'];
  if (o.status === 'paid') return o.parcels ? ['Partly shipped', 'b-info'] : ['Unfulfilled', 'b-warn'];
  if (o.status === 'shipped') return o.delivered_at ? ['Delivered', 'b-ok'] : ['Shipped', 'b-info'];
  return null;
}

// ── Guest order links ────────────────────────────────────────────────────
export async function orderToken(env: Env, orderId: string): Promise<string> {
  if (!env.ORDER_LINK_SECRET) throw new Error('ORDER_LINK_SECRET not set');
  return (await hmacSha256Hex(env.ORDER_LINK_SECRET, `order:${orderId}`)).slice(0, 32);
}
export async function checkOrderToken(env: Env, orderId: string, t: string | undefined) {
  return !!t && timingSafeEqual(await orderToken(env, orderId), t);
}
export async function orderLink(env: Env, orderId: string) {
  return `${env.PUBLIC_URL.replace(/\/$/, '')}/account/order/${orderId}?t=${await orderToken(env, orderId)}`;
}

export const itemDesc = (lines: OrderLine[]) => lines.map((l) => `${l.quantity}× ${l.name}`).join(', ');

// Creating the invoice lives in lib/autoInvoice.ts (idempotent checkout + staff send).
// Re-exported here so existing callers keep one import. The cycle is safe:
// autoInvoice only calls these functions from inside a request, never at load.
export { issueStaffInvoice as sendInvoice } from './autoInvoice';

export async function emailInvoice(env: Env, s: Settings, o: OrderView) {
  if (!o.checkout_link || awaitingApproval(o)) return; // a held invoice cannot be paid yet
  if (!o.buyer_email) return; // a counter sale without an email
  const lines = await getLines(env.DB, o.id);
  const r = await sendMail(env, { to: o.buyer_email, ...invoiceEmail(s, o, lines, o.checkout_link, await orderLink(env, o.id)) });
  await addEvent(env.DB, o.id, 'email', r.ok ? 'Invoice emailed to the buyer' : `Invoice email failed: ${r.error}`);
}

// ── Invoices this shop created (migrations/0015_order_invoices.sql) ──────
export type IssuedInvoice = { invoice_id: string; order_id: string; amount_cents: number; currency: string; connection: string | null };

/** The BTCPay connection an invoice belongs to: server origin and store id (migrations/0041). */
export function connectionOf(env: { BTCPAY_URL?: string; BTCPAY_STORE_ID?: string }): string {
  let origin = '';
  try { origin = new URL(env.BTCPAY_URL ?? '').origin; } catch { /* not connected */ }
  return `${origin}|${env.BTCPAY_STORE_ID ?? ''}`;
}

/** True when the invoice was created on a connection other than the current one (NULL: created before 0041, the old rule applies). */
export const fromOtherConnection = (env: { BTCPAY_URL?: string; BTCPAY_STORE_ID?: string }, rec: Pick<IssuedInvoice, 'connection'> | null) =>
  !!rec?.connection && rec.connection !== connectionOf(env);

export async function recordInvoice(db: D1Database, orderId: string, invoiceId: string, amountCents: number, currency: string, connection: string) {
  await db.prepare('INSERT OR IGNORE INTO order_invoices(invoice_id, order_id, amount_cents, currency, created_at, connection) VALUES (?,?,?,?,?,?)')
    .bind(invoiceId, orderId, amountCents, currency, now(), connection).run();
}

export const issuedInvoice = (db: D1Database, invoiceId: string) =>
  db.prepare('SELECT invoice_id, order_id, amount_cents, currency, connection FROM order_invoices WHERE invoice_id = ?').bind(invoiceId).first<IssuedInvoice>();

const OTHER_CONNECTION_NOTE = 'This order\'s invoice was created on a previous payment app connection (server or store changed in Settings → Payments). Its payment status can no longer be read here: check it in that payment app, then mark the order paid or cancel it.';

/** BTCPay's amount is a decimal string ("164.50"); it must be exactly what the shop asked for. */
export function invoiceAmountMatches(rec: Pick<IssuedInvoice, 'amount_cents' | 'currency'>, inv: Pick<Invoice, 'amount' | 'currency'>): boolean {
  if (String(inv.currency).toUpperCase() !== rec.currency.toUpperCase()) return false;
  if (!/^\d+(\.\d{1,8})?$/.test(String(inv.amount))) return false;
  return Math.round(Number(inv.amount) * 100) === rec.amount_cents;
}

// ── Payment state machine (BTCPay → site statuses) ───────────────────────
async function setFlag(env: Env, o: OrderView, flag: Flag, note: string, eventMsg?: string) {
  if (o.flag === flag && o.flag_note === note) return;
  await updateMeta(env.DB, o.id, { flag, flag_note: note });
  if (eventMsg) await addEvent(env.DB, o.id, 'payment', eventMsg);
  if (flag === 'needs_attention') await notifyOwner(env, { title: `⚠️ ${o.id} needs attention`, body: note });
}

export const ISSUE_LABELS: Record<Exclude<Issue, ''>, string> = {
  underpaid: 'Underpaid',
  overpaid: 'Overpaid',
  late: 'Paid after the order closed',
  double: 'Paid twice',
  unknown_invoice: 'Payment on an unknown invoice',
  invalid: 'Invoice became Invalid after payment',
  old_connection: 'Invoice from a previous payment app connection',
};

/**
 * Records why this order's payment needs a person (Orders → Payment issues).
 * The same issue on the same invoice is recorded once, even when resolved,
 * so a redelivered webhook never reopens it; a different one replaces it.
 */
export async function raiseIssue(env: Env, o: OrderView, issue: Exclude<Issue, ''>, invoiceId = ''): Promise<void> {
  const inv = invoiceId.slice(0, 100);
  if (o.issue === issue && (o.issue_invoice ?? '') === inv) return;
  await updateMeta(env.DB, o.id, { issue, issue_invoice: inv, issue_at: now(), issue_resolved_at: null, issue_resolution: '', issue_payout_link: '' });
  await addEvent(env.DB, o.id, 'payment', `Payment issue: ${ISSUE_LABELS[issue]}. See Orders → Payment issues.`);
  await emitWebhook(env, 'payment_issue.opened', o.id, { extra: { issue: { kind: issue } } });
}

/**
 * Idempotent; safe from the webhook, the cron and page views at once. The
 * paid transition is a conditional UPDATE, so only one caller emails.
 */
/**
 * Expired with nothing paid, or Invalid: either flag the order (hold) or
 * schedule the stock to go back. A second delivery does not move the clock.
 * Grace 0 restores on this call. Partial payments are not released.
 */
async function onInvoiceUnpayable(env: Env, o: OrderView, kind: 'expired' | 'invalid', release: ExpiryRelease): Promise<void> {
  const invalid = kind === 'invalid';
  if (!release.release) {
    if (invalid) await setFlag(env, o, 'needs_attention', 'The payment app marked the invoice Invalid.', 'Invoice Invalid');
    else await setFlag(env, o, 'invoice_expired', '', 'Invoice expired unpaid — send a new invoice or expire the order (restores stock)');
    return;
  }
  if (release.graceMs <= 0) {
    if (invalid) await setFlag(env, o, 'needs_attention', 'The payment app marked the invoice Invalid.', 'Invoice Invalid');
    else await setFlag(env, o, 'invoice_expired', '', 'Invoice expired unpaid');
    await updateMeta(env.DB, o.id, { stock_release_at: null });
    await closeOrder(env, o, 'expired', false, 'BTCPay');
    return;
  }
  if (invalid) {
    await setFlag(env, o, 'needs_attention',
      'The payment app marked the invoice Invalid. Reserved stock returns after the grace period unless you send a new invoice.',
      'Invoice Invalid');
  } else {
    await setFlag(env, o, 'invoice_expired', '',
      'Invoice expired unpaid — stock returns after the grace period unless a payment arrives or you send a new invoice');
  }
  // Keep the first deadline so a duplicate webhook cannot extend the grace.
  if (o.stock_release_at == null) await updateMeta(env.DB, o.id, { stock_release_at: now() + release.graceMs });
}

// ── Invoices held for the owner's decision (Bitpify Payments’ manual approval) ──────────────────────────────
/**
 * The most an approved amount may rise above what the shop asked for, and still be accepted without a person looking.
 * It may never fall below the value of the goods (`total_cents`, after discounts and without shipping). Outside that,
 * the order is flagged for staff: the decision was made in another app, so the shop does not take it blindly.
 */
export const APPROVED_AMOUNT_MAX_FACTOR = 3;

/** "12.50" → 1250. Only a plain decimal with at most two places is a whole number of cents; anything else is not adopted. */
function wholeCents(amount: unknown): number | null {
  const v = String(amount);
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(v)) return null;
  const cents = Math.round(Number(v) * 100);
  return cents > 0 ? cents : null;
}

/**
 * The payment app reports the invoice approved. Two things follow, each exactly once and each safe to repeat:
 *
 * 1. The amount. The owner may have changed it in the app (shipping added after the order). The shop adopts the new
 *    amount only when everything agrees that this is the invoice it asked for: the shop's own record of it, for this
 *    order, on this connection; the amount the app says was requested equals the amount the shop asked; same currency;
 *    a whole number of cents; and inside the bounds above. The update is conditional on the old amount, so two
 *    deliveries cannot both adopt. If any check fails nothing is adopted: the amount check in applyInvoice then keeps
 *    treating a payment on it as money that is not the shop's, and the order is flagged.
 * 2. The buyer. The first time the hold is seen as decided, the time to pay starts now and the invoice is emailed.
 *
 * The approval itself is trusted because only the app's owner can make it: Bitpify Payments answers 403 to an API key that
 * tries (dashboard only, with a passkey or recovery code). Core reads it back from the app, never from a webhook body.
 */
async function onInvoiceApproved(env: Env, s: Settings, o: OrderView, rec: IssuedInvoice, inv: Invoice): Promise<OrderView> {
  if (o.status !== 'reserved' && o.status !== 'awaiting_payment') return o;
  const name = appOfShop(s, env).short;
  if (!invoiceAmountMatches(rec, inv)) {
    const approved = wholeCents(inv.amount);
    const tender = o.tender_cents ?? 0;
    const asked = inv.approval?.requestedAmount;
    const fine = approved !== null
      && String(inv.currency).toUpperCase() === rec.currency.toUpperCase()
      && typeof asked === 'string' && invoiceAmountMatches(rec, { amount: asked, currency: inv.currency })
      // A deposit is a share of the goods: another amount for it can't be told apart from shipping, so a person looks.
      && o.deposit_cents == null
      && approved >= o.total_cents - tender && approved <= rec.amount_cents * APPROVED_AMOUNT_MAX_FACTOR;
    if (!fine) {
      const what = `${String(inv.amount).slice(0, 24)} ${String(inv.currency).slice(0, 8)}`;
      await setFlag(env, o, 'needs_attention',
        `${name} approved invoice ${inv.id.slice(0, 100)} at ${what}, which is not what this shop asked for (${money(rec.amount_cents)}) or is outside what it accepts without a person looking. It was not adopted. Check it in ${name}, then send a new invoice.`,
        `${name} approved an invoice at an amount this shop did not accept`);
      return (await getOrder(env.DB, o.id))!;
    }
    // Shipping is what is left of the approved amount after the goods (and, when VAT is added on top, the VAT of that
    // shipping, found in two passes because the VAT depends on it). VAT is restamped for the new shipping.
    // The mode the order was priced with, not today's setting: an order priced without VAT stays without.
    const mode = (o.vat_mode ?? 'off') as 'off' | 'inclusive' | 'exclusive';
    const lines = await getLines(env.DB, o.id);
    // The rates it was priced with too, and reverse charge if it was sold under it.
    const terms = stampedTerms(o, lines) ?? await taxTermsFor(env.DB, { mode, country: o.buyer_country, slugs: lines.map((l) => l.slug) });
    const vatFor = (ship: number) => orderTax(terms, taxLinesOf(lines), o.discount_cents ?? 0, ship);
    let shipping = Math.max(0, approved + tender - o.total_cents);
    let vat = vatFor(shipping);
    if (mode === 'exclusive') {
      for (let i = 0; i < 2; i++) {
        shipping = Math.max(0, approved + tender - o.total_cents - vat.vatCents);
        vat = vatFor(shipping);
      }
    }
    // One batch: the recorded amount (only if it still is what the shop recorded), the order's totals and its VAT move together.
    const [res] = await env.DB.batch([
      env.DB.prepare('UPDATE order_invoices SET amount_cents = ?1 WHERE invoice_id = ?2 AND order_id = ?3 AND amount_cents = ?4')
        .bind(approved, inv.id, o.id, rec.amount_cents),
      env.DB.prepare(`UPDATE cms_order_meta SET invoice_total_cents = ?1, shipping_cents = ?2, updated_at = ?3
        WHERE order_id = ?4 AND EXISTS (SELECT 1 FROM order_invoices WHERE invoice_id = ?5 AND amount_cents = ?1)`)
        .bind(approved, shipping, now(), o.id, inv.id),
      env.DB.prepare(`UPDATE orders SET vat_rate_bps = ?2, vat_cents = ?3, vat_mode = ?4, vat_bands = CASE WHEN vat_country IS NULL THEN NULL ELSE ?7 END
        WHERE id = ?1 AND EXISTS (SELECT 1 FROM order_invoices WHERE invoice_id = ?5 AND amount_cents = ?6)`)
        .bind(o.id, vat.rateBps, vat.vatCents, mode === 'off' ? null : mode, inv.id, approved, JSON.stringify(vat.bands)),
    ]);
    // The second and third statements run for a loser too, but write the same values. A concurrent delivery that lost the race stops here: the one that won finishes the approval, so the buyer is
    // never emailed before the new amount is on the order.
    if (res!.meta.changes !== 1) return (await getOrder(env.DB, o.id))!;
    await addEvent(env.DB, o.id, 'payment', `Approved in ${name} at ${money(approved)}; the shop asked for ${money(rec.amount_cents)}. Shipping on the invoice is now ${money(shipping)}.`);
    await notifyOwner(env, { title: `${o.id} approved in ${name} at a different amount`, body: `${o.id}: asked ${money(rec.amount_cents)}, approved ${money(approved)}.` });
  }
  const moved = await env.DB.prepare("UPDATE cms_order_meta SET invoice_hold = 'approved', updated_at = ?1 WHERE order_id = ?2 AND invoice_hold = 'pending'").bind(now(), o.id).run();
  if (moved.meta.changes === 1) {
    await env.DB.prepare('UPDATE orders SET invoice_sent_at = ?1, updated_at = ?1 WHERE id = ?2').bind(new Date().toISOString(), o.id).run();
    await addEvent(env.DB, o.id, 'payment', `Approved in ${name}: the buyer can pay now`);
    // At the counter the till shows the code: nobody is waiting for an email.
    if (o.channel !== 'pos') await emailInvoice(env, s, (await getOrder(env.DB, o.id))!);
  }
  return (await getOrder(env.DB, o.id))!;
}

/** The owner declined the held invoice in the payment app: the order is cancelled, its stock goes back, and the buyer is told once. */
async function onInvoiceDeclined(env: Env, s: Settings, o: OrderView): Promise<void> {
  const name = appOfShop(s, env).short;
  await updateMeta(env.DB, o.id, { invoice_hold: null });
  if (!(await closeOrder(env, o, 'cancelled', false, name))) return;
  await addEvent(env.DB, o.id, 'system', `Declined in ${name}`, name);
  await sendDeclinedEmail(env, s, o, '');
}

export async function applyInvoice(env: Env, s: Settings, o: OrderView, inv: Invoice, release: ExpiryRelease = expiryReleasePolicy()): Promise<OrderView> {
  // Only invoices this shop created for this order, for the amount it asked,
  // can move it. Anything else that names the order (BTCPay metadata is free
  // text: pay buttons, other plugins and the BTCPay UI can all set it) is
  // flagged when money arrives on it, and never counts as payment.
  // The rest of an order paid in two has its own invoices, and its own path (lib/balances.ts).
  const balance = await balanceInvoice(env.DB, inv.id);
  if (balance) {
    await applyBalanceInvoice(env, s, balance, inv);
    return (await getOrder(env.DB, balance.order_id))!;
  }
  // The invoice for the difference of a changed paid order has its own path: it never moves the order's status.
  const change = await changeByInvoice(env.DB, inv.id);
  if (change) {
    await applyChangeInvoice(env, s, change, inv);
    return (await getOrder(env.DB, change.order_id))!;
  }
  let rec = await issuedInvoice(env.DB, inv.id);
  // A status only counts from the connection that created the invoice: another server cannot confirm it by echoing its id and amount.
  if (fromOtherConnection(env, rec)) {
    if (o.status === 'awaiting_payment') {
      await setFlag(env, o, 'needs_attention', OTHER_CONNECTION_NOTE, 'Invoice belongs to a previous payment app connection');
      await raiseIssue(env, o, 'old_connection', inv.id);
    }
    return (await getOrder(env.DB, o.id))!;
  }
  // The owner decided a held invoice in the payment app (current invoice of this order only).
  if (rec && rec.order_id === o.id && inv.id === o.btcpay_invoice_id && inv.approval?.status === 'approved') {
    o = await onInvoiceApproved(env, s, o, rec, inv);
    rec = (await issuedInvoice(env.DB, inv.id)) ?? rec;
  }
  if (!rec || rec.order_id !== o.id || !invoiceAmountMatches(rec, inv)) {
    if (inv.status === 'Settled' || inv.status === 'Processing') {
      const what = `${String(inv.amount).slice(0, 24)} ${String(inv.currency).slice(0, 8)}`;
      await setFlag(env, o, 'needs_attention',
        `Money arrived on invoice ${inv.id.slice(0, 100)} (${what}), which this shop did not create for this order${rec && rec.order_id === o.id ? ' with that amount' : ''}. It does not count as payment: check it in your payment app.`,
        `Payment on an invoice this shop did not issue: ${inv.id.slice(0, 100)}`);
      await raiseIssue(env, o, 'unknown_invoice', inv.id);
    }
    return (await getOrder(env.DB, o.id))!;
  }
  if (inv.id !== o.btcpay_invoice_id) {
    // An older invoice of this order (replaced by a new one) received money.
    if (inv.status !== 'Settled' && inv.status !== 'Processing') return o;
    if (o.status === 'paid' || o.status === 'shipped') {
      await setFlag(env, o, 'needs_attention', `Old invoice ${inv.id} was also paid (${inv.status}) — possible double payment, refund the extra payment.`, `Payment on old invoice ${inv.id}`);
      await raiseIssue(env, o, 'double', inv.id);
      return (await getOrder(env.DB, o.id))!;
    }
    await updateMeta(env.DB, o.id, { btcpay_invoice_id: inv.id, checkout_link: inv.checkoutLink });
    await addEvent(env.DB, o.id, 'payment', `Payment arrived on earlier invoice ${inv.id} — switched to it`);
    o = (await getOrder(env.DB, o.id))!;
  }
  await updateMeta(env.DB, o.id, { invoice_status: inv.status, invoice_additional: inv.additionalStatus, invoice_checked_at: now() });

  if (o.status === 'paid' || o.status === 'shipped') {
    if (inv.status === 'Invalid' && o.invoice_status !== 'Invalid') {
      await setFlag(env, o, 'needs_attention', 'The payment app marked the invoice Invalid after it was paid.', 'Invoice became Invalid after payment');
      await raiseIssue(env, o, 'invalid', inv.id);
    }
    return (await getOrder(env.DB, o.id))!;
  }

  if (o.status === 'cancelled' || o.status === 'expired') {
    if (inv.status === 'Settled' || inv.status === 'Processing') {
      await setFlag(env, o, 'needs_attention',
        `Payment received (${inv.status}) after the order was ${o.status} and its stock released. Re-check stock, then ship or refund.`,
        `Late payment on a ${o.status} order`);
      await raiseIssue(env, o, 'late', inv.id);
    }
    return (await getOrder(env.DB, o.id))!;
  }

  switch (inv.status) {
    case 'Settled':
      // Processing is not paid: BTCPay has seen the transaction and is waiting
      // for the configured confirmations. Settled is the paid transition.
    {
      const paid = await markPaid(env, s, o, inv.additionalStatus === 'PaidOver' ? 'overpaid — see policy' : inv.additionalStatus === 'PaidLate' ? 'paid after expiry' : '');
      if (inv.additionalStatus !== 'PaidOver') return paid;
      // Paid in full and more: the order goes ahead, and the extra waits for a decision.
      await raiseIssue(env, paid, 'overpaid', inv.id);
      return (await getOrder(env.DB, o.id))!;
    }
    case 'Processing':
      await updateMeta(env.DB, o.id, { stock_release_at: null });
      await setFlag(env, o, 'processing', '', 'Payment seen — waiting for confirmations');
      break;
    case 'Expired':
      if (inv.additionalStatus === 'PaidPartial') {
        // Money is in limbo. Keep the stock; staff decide in BTCPay.
        await updateMeta(env.DB, o.id, { stock_release_at: null });
        await setFlag(env, o, 'needs_attention', 'Invoice expired after a partial payment (underpayment).', 'Invoice expired — underpaid');
        await raiseIssue(env, o, 'underpaid', inv.id);
      } else {
        await onInvoiceUnpayable(env, o, 'expired', release);
      }
      break;
    case 'Invalid':
      if (inv.approval?.status === 'declined') await onInvoiceDeclined(env, s, o);
      else await onInvoiceUnpayable(env, o, 'invalid', release);
      break;
    case 'New':
      if (o.stock_release_at != null) await updateMeta(env.DB, o.id, { stock_release_at: null });
      if (o.flag === 'processing') await setFlag(env, o, '', '');
      break;
  }
  return (await getOrder(env.DB, o.id))!;
}

/** awaiting_payment (or reserved, for manual sales) → paid, exactly once. */
export async function markPaid(env: Env, s: Settings, o: OrderView, note = '', author = ''): Promise<OrderView> {
  const iso = new Date().toISOString();
  const res = await env.DB.prepare(
    // Paid now after all: whatever terms were asked for no longer matter.
    "UPDATE orders SET status = 'paid', terms_days = NULL, updated_at = ? WHERE id = ? AND status IN ('awaiting_payment','reserved')",
  ).bind(iso, o.id).run();
  if (!res.meta.changes) return (await getOrder(env.DB, o.id))!;
  // Only the deposit: the order is a sale, and its goods are released, when the rest is paid (lib/balances.ts).
  const part = !!o.balance_open;
  await updateMeta(env.DB, o.id, { ...(part ? {} : { paid_at: now() }), flag: '', flag_note: '', stock_release_at: null });
  if (part) await env.DB.prepare('UPDATE order_balances SET deposit_paid_at = ?2 WHERE order_id = ?1').bind(o.id, now()).run();
  // An order a balance covers in full has no invoice: nothing was confirmed by a payment app.
  const covered = !author && !o.btcpay_invoice_id && (o.tender_cents ?? 0) > 0;
  await addEvent(env.DB, o.id, 'payment', `${part ? 'Deposit: ' : ''}${author ? `Marked as paid by ${author}` : covered ? 'Paid in full from the balance; no Bitcoin invoice' : 'Payment confirmed by the payment app'}${note ? ` (${note})` : ''}`, author);
  // Best effort: the order is paid either way. Manual sales have no BTCPay invoice, so there is nothing to ask.
  if (!author && o.btcpay_invoice_id) {
    const txids = await getPaymentTxids(env, o.btcpay_invoice_id).catch((e) => { console.error('payment txids', o.id, e instanceof Error ? e.name : 'Error'); return [] as string[]; });
    if (txids.length) await updateMeta(env.DB, o.id, { payment_txids: txids.join(',') });
  }
  if (part) return onDepositPaid(env, s, (await getOrder(env.DB, o.id))!);
  await onOrderPaid(env, o.id).catch((e) => console.error('subscription start', o.id, e instanceof Error ? e.name : 'Error'));
  const lines = await getLines(env.DB, o.id);
  // Digital products: downloads open, keys are assigned, and an order with nothing to ship is delivered now.
  const digital = await onPaidDigital(env, s, o, lines);
  // Gift cards are made only now, and their codes emailed. A failure here is finished by the every-minute job.
  if (lines.some((l) => l.giftCard)) await issueGiftCards(env, s, o.id).catch((e) => console.error('gift cards', o.id, e instanceof Error ? e.name : 'Error'));
  const paid = (await getOrder(env.DB, o.id))!;
  const block = digital.has ? await digitalBlock(env, o.id, 'email').catch(() => null) : null;
  // A pickup order is paid now: its pickup address, instructions and code go in this email (and never in an earlier one).
  const pickup = await pickupFor(env.DB, paid).catch(() => null);
  if (paid.channel === 'pos') await emailReceipt(env, s, paid, lines);
  else {
    const r = await sendMail(env, { to: paid.buyer_email, ...orderPaidEmail(s, paid, lines, await orderLink(env, paid.id), block, digital.digitalOnly, pickup) });
    await addEvent(env.DB, o.id, 'email', r.ok ? 'Payment confirmation emailed to the buyer' : `Confirmation email failed: ${r.error}`);
  }
  await notifyOwner(env, { title: `🟠 ${paid.id} paid`, body: `${money(invoiceTotal(paid))}\n${itemDesc(lines)}` });
  await emitWebhook(env, 'order.paid', paid.id);
  // A counter sale: the goods change hands now.
  return paid.channel === 'pos' ? handOver(env, paid) : paid;
}

/** Re-asks BTCPay; never trusts webhook bodies. */
export async function refreshFromBtcpay(env: Env, s: Settings, o: OrderView, minAgeMs = 20_000): Promise<OrderView> {
  if (!o.btcpay_invoice_id || o.status !== 'awaiting_payment') return o;
  if (o.invoice_checked_at && now() - o.invoice_checked_at < minAgeMs) return o;
  // Never ask a new server about an invoice the old one created: flag it once instead.
  if (fromOtherConnection(env, await issuedInvoice(env.DB, o.btcpay_invoice_id))) {
    if (o.flag !== 'needs_attention') await setFlag(env, o, 'needs_attention', OTHER_CONNECTION_NOTE, 'Invoice belongs to a previous payment app connection');
    await raiseIssue(env, o, 'old_connection', o.btcpay_invoice_id);
    await updateMeta(env.DB, o.id, { invoice_checked_at: now() });
    return (await getOrder(env.DB, o.id))!;
  }
  try {
    const inv = await getInvoice(env, o.btcpay_invoice_id);
    // Stamped on every poll, not only when the invoice passes applyInvoice's checks, so an order that stays stuck
    // (a refused approval, a foreign invoice) is re-checked every few minutes like any other and cannot sort first forever.
    await updateMeta(env.DB, o.id, { invoice_checked_at: now() });
    return inv ? await applyInvoice(env, s, o, inv) : o;
  } catch (e) {
    console.error('BTCPay refresh failed', o.id, e);
    return o;
  }
}

// ── Cancel / expire ──────────────────────────────────────────────────────
/**
 * Unpaid orders go through restoreOrder (status + stock in one
 * batch). Paid orders can be cancelled too (refund happens in BTCPay); their
 * stock is only put back if staff tick "restock".
 */
export async function closeOrder(env: Env, o: OrderView, to: 'cancelled' | 'expired', restockPaid: boolean, author: string) {
  if (o.status === 'reserved' || o.status === 'awaiting_payment') {
    const r = await restoreOrder(env.DB, o.id, to);
    if (r.restored) { await addEvent(env.DB, o.id, 'system', `Order ${to} by ${author} — stock restored`, author); await emitWebhook(env, `order.${to}`, o.id); }
    await updateMeta(env.DB, o.id, { flag: '', flag_note: '', stock_release_at: null });
    return r.restored;
  }
  if (o.status === 'paid' && to === 'cancelled') {
    // Its open invoice for the rest was voided first (lib/balances.ts stopBalance); one with money on it stops this.
    if (o.balance_open && await balanceMoving(env.DB, o.id)) return false;
    // A change waiting for payment holds stock and money of its own: it is cancelled first.
    if (await pendingChange(env.DB, o.id)) return false;
    const iso = new Date().toISOString();
    const stmts = [...(restockPaid ? [forOrder(env.DB, o.id)] : []), env.DB.prepare("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'paid'").bind(iso, o.id)];
    if (restockPaid) {
      stmts.push(restockOrder(env.DB, o.id, iso, true), orderDone(env.DB), htmlCacheBump(env.DB), fillStatement(env.DB));
    }
    await env.DB.batch(stmts);
    const revoked = await revokeAccess(env.DB, o.id);
    await addEvent(env.DB, o.id, 'system', `Paid order cancelled by ${author}${restockPaid ? ' — stock restored' : ''}${revoked ? ' — downloads closed' : ''}. ${onTerms(o) ? 'Nothing was paid yet, so there is nothing to refund.' : o.tender_cents ? 'Part of it was paid from a balance: refund it from the order page.' : 'Refund it yourself: in BTCPay (Invoice → Issue refund), or from your own wallet if you use Bitpify Payments.'}`, author);
    await emitWebhook(env, 'order.cancelled', o.id);
    return true;
  }
  return false;
}

/**
 * Staff decline an order request that has no invoice yet: the order is cancelled, its stock goes back
 * on sale, and the buyer gets one email (with the typed note, if any). Nothing was charged, so there
 * is nothing to refund. Returns false, and changes nothing, once the order has moved on (an invoice
 * exists, or it was closed or paid meanwhile), so a double click or a stale page cannot send a second email.
 */
export async function declineOrder(env: Env, s: Settings, o: OrderView, reason: string, author: string): Promise<boolean> {
  if (o.status !== 'reserved' || o.btcpay_invoice_id) return false;
  const note = reason.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!(await closeOrder(env, o, 'cancelled', false, author))) return false;
  await addEvent(env.DB, o.id, 'system', `Order declined by ${author}${note ? `: ${note}` : ''}`, author);
  await sendDeclinedEmail(env, s, o, note);
  return true;
}

/** The one "order declined" email to the buyer, recorded on the order's timeline. Nothing is sent to an erased address. */
export async function sendDeclinedEmail(env: Env, s: Settings, o: OrderView, note: string): Promise<void> {
  if (!o.buyer_email || o.buyer_email === ERASED || o.buyer_email === '[sealed]') return;
  const r = await sendMail(env, { to: o.buyer_email, ...orderDeclinedEmail(s, o, await getLines(env.DB, o.id), note) });
  await addEvent(env.DB, o.id, 'email', r.ok ? 'Order-declined email sent to the buyer' : `Order-declined email failed: ${r.error}`);
}

export const ERASED = '[erased]';

/**
 * Privacy: remove the buyer's name, address, phone, note, locker id, pickup code AND email from an
 * order (SECURITY.md: 30 days after delivery, or when an order ends unpaid).
 * Kept: order id, dates, pieces, amounts and country, as an anonymous sales
 * record. A verified account with that email keeps the order in its history
 * through cms_order_meta.customer_id. Emails inside the order's event log are
 * scrubbed, and staff notes go once no order or account uses the email.
 */
export async function erasePii(db: D1Database, orderId: string, author: string, reason = '') {
  const o = await getOrder(db, orderId); // opened: real email in memory only
  if (!o) return;
  const email = o.buyer_email && o.buyer_email !== ERASED && o.buyer_email !== '[sealed]' ? o.buyer_email : null;
  const key = o.buyer_email_idx ?? (email ? await eidx(email) : null);
  const t = now();
  const stmts: D1PreparedStatement[] = [
    db.prepare("INSERT OR IGNORE INTO cms_order_meta(order_id, source, updated_at) VALUES (?, 'web', ?)").bind(orderId, t),
  ];
  if (key) {
    stmts.push(
      // Keep the order in a verified owner's history (accounts are keyed by the index).
      db.prepare(
        `UPDATE cms_order_meta SET customer_id = (SELECT id FROM cms_customers WHERE email = ?1 AND email_verified_at IS NOT NULL)
          WHERE order_id = ?2 AND customer_id IS NULL`,
      ).bind(key, orderId),
    );
  }
  if (email) stmts.push(db.prepare("UPDATE cms_order_events SET message = replace(message, ?1, '[erased]') WHERE order_id = ?2").bind(email, orderId));
  stmts.push(db.prepare("UPDATE return_requests SET note = '' WHERE order_id = ?1").bind(orderId), dropFilesOfOrder(db, orderId), ...(await eraseAddonTexts(db, orderId)));
  stmts.push(
    db.prepare(
      `UPDATE orders SET buyer_name = '[erased]', buyer_email = '[erased]', buyer_address = NULL, buyer_city = NULL,
         buyer_postal_code = NULL, buyer_phone = NULL, buyer_note = NULL, buyer_pii = NULL, buyer_email_idx = NULL, pickup_code_idx = NULL, po_number = NULL, updated_at = ? WHERE id = ?`,
    ).bind(new Date(t).toISOString(), orderId),
  );
  if (key) {
    // Staff notes about the buyer go once no order or account uses the email.
    stmts.push(
      db.prepare(
        `DELETE FROM cms_customer_notes WHERE email = ?1
           AND NOT EXISTS (SELECT 1 FROM orders WHERE buyer_email_idx = ?1)
           AND NOT EXISTS (SELECT 1 FROM cms_customers WHERE email = ?1)`,
      ).bind(key),
    );
  }
  await db.batch(stmts);
  await updateMeta(db, orderId, { pii_erased_at: t, payment_txids: '' });
  await addEvent(db, orderId, 'system', `Shipping details and email erased${reason ? ` (${reason})` : ''} by ${author}`, author);
}

/** What the buyer typed in add-ons goes with their details: on the order's lines, and in the changes made to them. */
async function eraseAddonTexts(db: D1Database, orderId: string): Promise<D1PreparedStatement[]> {
  const { results } = await db.prepare("SELECT id, lines FROM order_edits WHERE order_id = ?1 AND lines LIKE '%\"pii\":\"%'").bind(orderId).all<{ id: string; lines: string }>();
  return [
    db.prepare('UPDATE order_line_addons SET pii = NULL WHERE order_id = ?1 AND pii IS NOT NULL').bind(orderId),
    ...(results ?? []).map((e) => db.prepare('UPDATE order_edits SET lines = ?2 WHERE id = ?1')
      .bind(e.id, JSON.stringify(JSON.parse(e.lines), (k, v) => (k === 'pii' ? null : v)))),
  ];
}

/**
 * First step for an order that closed unpaid: the address, phone, note, locker id and pickup code go now; the name and
 * email stay (still sealed) so the shop can write to the buyer, until retention runs erasePii (RETENTION.contactAfterCloseDays).
 * Does nothing once the order is fully erased or its shipping details are already gone, nor on an order that is not
 * closed (paid or reopened since the job picked it).
 */
export async function eraseShippingDetails(db: D1Database, orderId: string, author: string, reason = '', keepDays = 0) {
  const o = await getOrder(db, orderId);
  if (!o || o.pii_erased_at || o.shipping_erased_at || (o.status !== 'cancelled' && o.status !== 'expired')) return;
  const t = now();
  const email = o.buyer_email && o.buyer_email !== ERASED && o.buyer_email !== '[sealed]' ? o.buyer_email : null;
  // Nobody to write to (a counter sale without an email): there is no contact to keep, so all of it goes now.
  if (o.buyer_pii && !email) return erasePii(db, orderId, author, reason);
  const stmts: D1PreparedStatement[] = [];
  if (o.buyer_pii && email) {
    const { pii } = await sealOrderPii(o.id, { name: o.buyer_name, email, address: null, city: null, postalCode: null, phone: null, note: null });
    stmts.push(db.prepare(
      `UPDATE orders SET buyer_pii = ?1, buyer_address = NULL, buyer_city = NULL, buyer_postal_code = NULL, buyer_phone = NULL,
         buyer_note = NULL, pickup_code_idx = NULL, updated_at = ?2 WHERE id = ?3`,
    ).bind(pii, new Date(t).toISOString(), orderId));
  } else {
    // Not sealed (an old row) or no email to keep: clear the plain columns the same way.
    stmts.push(db.prepare(
      `UPDATE orders SET buyer_address = NULL, buyer_city = NULL, buyer_postal_code = NULL, buyer_phone = NULL,
         buyer_note = NULL, pickup_code_idx = NULL, updated_at = ?1 WHERE id = ?2`,
    ).bind(new Date(t).toISOString(), orderId));
  }
  stmts.push(db.prepare("UPDATE return_requests SET note = '' WHERE order_id = ?1").bind(orderId), dropFilesOfOrder(db, orderId), ...(await eraseAddonTexts(db, orderId)));
  await db.batch(stmts);
  await updateMeta(db, orderId, { shipping_erased_at: t });
  const kept = keepDays > 0 ? `; name and email kept ${keepDays} days so you can contact the buyer` : '';
  await addEvent(db, orderId, 'system', `Shipping details erased${reason ? ` (${reason})` : ''}${kept}, by ${author}`, author);
}

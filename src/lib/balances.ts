// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The rest of an order that was paid with a deposit (core/deposits.ts, migrations/0082), and the whole of one on payment
 * terms (core/terms.ts, lib/terms.ts), which ships before it is paid.
 *
 * - The deposit is the order's own invoice (lib/autoInvoice.ts). Once it is paid the order is 'paid' with balance_open,
 *   and nothing ships (a trigger holds that too).
 * - Staff ask for the rest when the goods are ready. The buyer opens the invoice themselves, from the order page, so its
 *   BTC amount is worked out when they are about to pay. They may also pay before anyone asks.
 * - An invoice for the rest never moves the order's status. When it settles, its amount is added to what was paid, the
 *   order becomes a sale, and it can ship. Once, whatever arrives twice.
 * - Nothing is cancelled by itself when the date passes: money was paid, so a person decides.
 */
import { awaitsBalance, BALANCE_DAYS, balanceCents, onTerms, owes } from '../core/deposits';
import { CURRENCY } from '../core/catalog';
import { notifyOwner } from '../core/notify';
import { CMS_URL } from '../core/store';
import type { Env, OrderView, Settings } from '../types';
import { btcpayReady } from './autoInvoice';
import { createInvoice, getInvoice, getPaymentTxids, isBtcpayCheckoutUrl, markInvoiceInvalid, type Invoice } from './btcpay';
import { getCompany } from './companies';
import { randomToken } from './crypto';
import { balanceDueEmail, depositPaidEmail, orderPaidEmail, sendMail, termsEmail } from './mail';
import { addEvent, connectionOf, ERASED, getLines, getOrder, invoiceAmountMatches, itemDesc, orderLink, raiseIssue, updateMeta } from './orders';
import { pickupFor } from './pickup';
import { invoiceExpiryMinutes, speedPolicy } from './site';
import { fmtDate, money } from './util';
import { emitWebhook } from './webhooks';

export type BalanceInvoice = {
  invoice_id: string; order_id: string; amount_cents: number; currency: string; connection: string; checkout_link: string;
  status: string; additional: string; hold: string | null; checked_at: number | null; created_at: number;
};

const CLAIM_MS = 30_000;
const DAY = 86400_000;
/** How long before the date the buyer is reminded. */
const REMIND_BEFORE_MS = 3 * DAY;

export const balanceInvoice = (db: D1Database, invoiceId: string) =>
  db.prepare('SELECT * FROM order_balance_invoices WHERE invoice_id = ?1').bind(invoiceId).first<BalanceInvoice>();
/** Newest first. */
export const balanceInvoices = async (db: D1Database, orderId: string) =>
  (await db.prepare('SELECT * FROM order_balance_invoices WHERE order_id = ?1 ORDER BY created_at DESC, rowid DESC').bind(orderId).all<BalanceInvoice>()).results ?? [];
const isLive = (x: Pick<BalanceInvoice, 'status'>) => x.status === 'New' || x.status === 'Processing';
/** An invoice for the rest that can still be paid, or has a payment on its way. */
export const balanceMoving = async (db: D1Database, orderId: string) => (await balanceInvoices(db, orderId)).some(isLive);

const reachable = (o: OrderView) => !!o.buyer_email && o.buyer_email !== ERASED && o.buyer_email !== '[sealed]';

/** To the buyer; on payment terms also to the address the company takes its invoices at. True: at least one went out. */
export async function mailBuyer(env: Env, o: OrderView, what: string, mail: Parameters<typeof sendMail>[1] extends infer M ? Omit<M & object, 'to'> : never): Promise<boolean> {
  const buyer = reachable(o) ? o.buyer_email : '';
  const invoices = o.terms_days != null && o.company_id ? (await getCompany(env.DB, o.company_id))?.billingEmail ?? '' : '';
  let sent = false;
  for (const [to, whom] of [[buyer, 'the buyer'], [invoices.toLowerCase() === buyer.toLowerCase() ? '' : invoices, 'the company’s address for invoices']]) {
    if (!to) continue;
    const r = await sendMail(env, { to, ...mail } as Parameters<typeof sendMail>[1]);
    await addEvent(env.DB, o.id, 'email', r.ok ? `${what} emailed to ${whom}` : `${what} email to ${whom} failed: ${r.error}`);
    sent ||= r.ok;
  }
  return sent;
}

/** How the timeline names it. */
const part = (o: OrderView) => (o.deposit_cents == null ? 'The payment' : 'The rest');
const forPart = (o: OrderView) => (o.deposit_cents == null ? 'for this order' : 'for the rest of this order');

/** The deposit is paid (lib/orders.ts markPaid): the buyer is told what is left, and programs that nothing ships yet. */
export async function onDepositPaid(env: Env, s: Settings, o: OrderView): Promise<OrderView> {
  const lines = await getLines(env.DB, o.id);
  await mailBuyer(env, o, 'Deposit confirmation', depositPaidEmail(s, o, lines, await orderLink(env, o.id)));
  await notifyOwner(env, { title: `🟠 ${o.id} deposit paid`, body: `${money(o.deposit_cents ?? 0)}, ${money(balanceCents(o))} left\n${itemDesc(lines)}` });
  await emitWebhook(env, 'order.deposit_paid', o.id);
  return o;
}

/** Staff ask for the rest: an email with the order page, where the buyer opens the invoice. Asking again moves the date. */
export async function askForBalance(env: Env, s: Settings, o: OrderView, opts: { days: number; author: string; at?: number }): Promise<{ ok: true; emailed: boolean } | { ok: false; error: string }> {
  if (!awaitsBalance(o)) return { ok: false, error: 'This order has nothing left to pay.' };
  if (!Number.isInteger(opts.days) || opts.days < BALANCE_DAYS.min || opts.days > BALANCE_DAYS.max) return { ok: false, error: `Give the buyer from ${BALANCE_DAYS.min} to ${BALANCE_DAYS.max} days.` };
  if (!btcpayReady(env)) return { ok: false, error: 'No payment app is connected, so the buyer could not pay. Connect one in Settings → Payments.' };
  const at = opts.at ?? Date.now(), due = at + opts.days * DAY;
  await env.DB.prepare('UPDATE order_balances SET requested_at = ?2, due_at = ?3, reminded = 0 WHERE order_id = ?1 AND paid_at IS NULL').bind(o.id, at, due).run();
  await addEvent(env.DB, o.id, 'payment', `${opts.author} asked for the rest of ${money(balanceCents(o))}, by ${fmtDate(due, false)}`, opts.author);
  const fresh = (await getOrder(env.DB, o.id))!;
  return { ok: true, emailed: await mailBuyer(env, fresh, 'Request for the rest', balanceDueEmail(s, fresh, await getLines(env.DB, o.id), await orderLink(env, o.id), 'ask')) };
}

export type PayBalance = { ok: true; url: string } | { ok: false; why: 'nothing' | 'held' | 'processing' | 'busy' | 'app' };

/**
 * The buyer pays the rest: the invoice that is still open, or a new one. One at a time: a second click waits for the
 * first. An invoice that ran out stays recorded, so a late payment on it is still theirs.
 */
export async function payBalance(env: Env, s: Settings, order: OrderView, fetchImpl?: typeof fetch): Promise<PayBalance> {
  let o = order;
  if (!owes(o)) return { ok: false, why: 'nothing' };
  if (!btcpayReady(env)) return { ok: false, why: 'app' };
  const db = env.DB;
  for (const x of await balanceInvoices(db, o.id)) {
    if (!isLive(x) || x.connection !== connectionOf(env)) continue;
    let inv: Invoice | null;
    try { inv = await getInvoice(env, x.invoice_id, fetchImpl); } catch { return { ok: false, why: 'app' }; }
    if (!inv) continue;
    await applyBalanceInvoice(env, s, x, inv, fetchImpl);
    if (inv.status === 'Processing') return { ok: false, why: 'processing' };
    if (inv.status === 'New') return x.hold === 'pending' && inv.approval?.status !== 'approved' ? { ok: false, why: 'held' } : { ok: true, url: x.checkout_link };
  }
  o = (await getOrder(db, o.id))!;
  if (!owes(o)) return { ok: false, why: 'nothing' };
  const cents = balanceCents(o);

  const token = randomToken(16), at = Date.now();
  const claim = await db.prepare('UPDATE order_balances SET claim = ?2, claim_at = ?3 WHERE order_id = ?1 AND paid_at IS NULL AND (claim IS NULL OR claim_at < ?4)').bind(o.id, token, at, at - CLAIM_MS).run();
  if (!claim.meta.changes) return { ok: false, why: 'busy' };
  const free = () => db.prepare('UPDATE order_balances SET claim = NULL, claim_at = NULL WHERE order_id = ?1 AND claim = ?2').bind(o.id, token).run();
  let inv: Invoice;
  try {
    inv = await createInvoice(env, {
      amountCents: cents, currency: CURRENCY, orderId: o.id, itemDesc: `${onTerms(o) ? 'Order' : 'Rest of order'} ${o.id}${o.po_number ? ` (${o.po_number})` : ''}: ${itemDesc(await getLines(db, o.id))}`,
      redirectURL: await orderLink(env, o.id), expirationMinutes: invoiceExpiryMinutes(), speedPolicy: speedPolicy(),
    }, fetchImpl);
  } catch (e) {
    await free();
    console.error('balance invoice', o.id, e instanceof Error ? e.name : 'Error');
    return { ok: false, why: 'app' };
  }
  const held = inv.approval?.status === 'pending';
  // Saved only while the order still waits for exactly this amount and this request still holds the claim; otherwise the
  // invoice must not stay payable. Nobody has seen its address yet.
  const saved = isBtcpayCheckoutUrl(env.BTCPAY_URL, inv.checkoutLink) ? await db.prepare(
    `INSERT INTO order_balance_invoices (invoice_id, order_id, amount_cents, currency, connection, checkout_link, status, additional, hold, checked_at, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10
      WHERE EXISTS (SELECT 1 FROM orders o JOIN order_balances b ON b.order_id = o.id WHERE o.id = ?2 AND o.status IN ('paid', 'shipped') AND o.balance_open = 1 AND b.claim = ?11 AND o.owed_less_cents = ?12)`,
  ).bind(inv.id, o.id, cents, CURRENCY, connectionOf(env), inv.checkoutLink, inv.status, inv.additionalStatus || 'None', held ? 'pending' : null, at, token, o.owed_less_cents ?? 0).run() : null;
  await free();
  if (!saved?.meta.changes) {
    await markInvoiceInvalid(env, inv.id, fetchImpl).catch(() => undefined);
    return { ok: false, why: saved ? 'nothing' : 'app' };
  }
  await addEvent(db, o.id, 'payment', `The buyer opened invoice ${inv.id} ${forPart(o)}, ${money(cents)}${held ? '. It is held in the payment app until you approve it there' : ''}`);
  return held ? { ok: false, why: 'held' } : { ok: true, url: inv.checkoutLink };
}

/** Money on an invoice for the rest that can't count: a person decides (Orders → Payment issues). */
async function stray(env: Env, o: OrderView, issue: 'late' | 'double' | 'underpaid' | 'unknown_invoice' | 'invalid' | 'old_connection', invoiceId: string, note: string): Promise<void> {
  if (o.issue === issue && o.issue_invoice === invoiceId.slice(0, 100)) return;
  await updateMeta(env.DB, o.id, { flag: 'needs_attention', flag_note: note });
  await addEvent(env.DB, o.id, 'payment', note);
  await raiseIssue(env, o, issue, invoiceId);
  await notifyOwner(env, { title: `⚠️ ${o.id} needs attention`, body: `${note}\n${CMS_URL}/admin/orders/${o.id}` });
}

/** The rest is paid: the order is a sale now, once. False: it already was, or the order was cancelled. */
export async function settle(env: Env, orderId: string, cents: number, invoiceId: string | null, at: number): Promise<boolean> {
  const [, first] = await env.DB.batch([
    // The payment row is there since the deposit; without it the money below would have nowhere to go.
    env.DB.prepare("INSERT OR IGNORE INTO cms_order_meta (order_id, source, updated_at) VALUES (?1, 'web', ?2)").bind(orderId, at),
    env.DB.prepare("UPDATE orders SET balance_open = 0, updated_at = ?2 WHERE id = ?1 AND status IN ('paid', 'shipped') AND balance_open = 1").bind(orderId, new Date(at).toISOString()),
    // Each statement only runs when the one before it changed a row.
    env.DB.prepare(
      // What staff took off the amount owed is part of the sale, and a refund of it below: the two cancel out.
      `UPDATE cms_order_meta SET invoice_total_cents = COALESCE(invoice_total_cents, (SELECT deposit_cents - tender_cents FROM orders WHERE id = ?1), 0) + ?2 + (SELECT owed_less_cents FROM orders WHERE id = ?1), paid_at = ?3, updated_at = ?3
        WHERE order_id = ?1 AND changes() = 1`,
    ).bind(orderId, cents, at),
    env.DB.prepare('UPDATE order_balances SET paid_at = ?2, invoice_id = ?3 WHERE order_id = ?1 AND changes() = 1').bind(orderId, at, invoiceId),
    env.DB.prepare(
      `INSERT INTO order_refunds (order_id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at, method)
       SELECT id, owed_less_cents, currency, 'taken-off', '', 'Taken off what was owed', '', ?2, 'owed' FROM orders WHERE id = ?1 AND owed_less_cents > 0 AND changes() = 1`,
    ).bind(orderId, at),
  ]);
  return first.meta.changes === 1;
}

async function afterPaid(env: Env, s: Settings, orderId: string, note: string, author = ''): Promise<void> {
  await addEvent(env.DB, orderId, 'payment', note, author);
  const o = (await getOrder(env.DB, orderId))!;
  const lines = await getLines(env.DB, o.id);
  await mailBuyer(env, o, 'Payment confirmation', orderPaidEmail(s, o, lines, await orderLink(env, o.id), null, false, await pickupFor(env.DB, o).catch(() => null)));
  await notifyOwner(env, { title: `🟠 ${o.id} paid in full`, body: `${o.terms_days == null ? 'Ready to ship: ' : ''}${itemDesc(lines)}\n${CMS_URL}/admin/orders/${o.id}` });
  await emitWebhook(env, 'order.paid', o.id);
}

/** Paid outside the payment app, on the owner's word. Its open invoice is voided first, so the buyer can't pay twice. */
export async function markBalancePaid(env: Env, s: Settings, o: OrderView, author: string, fetchImpl?: typeof fetch): Promise<{ ok: true } | { ok: false; error: string }> {
  const stop = await stopBalance(env, s, o, fetchImpl);
  if (!stop.ok) return stop;
  const fresh = (await getOrder(env.DB, o.id))!;
  if (!(await settle(env, o.id, balanceCents(fresh), null, Date.now()))) return { ok: false, error: 'This order has nothing left to pay.' };
  await afterPaid(env, s, o.id, `${part(fresh)} of ${money(balanceCents(fresh))} marked as paid by ${author} (outside the payment app)`, author);
  return { ok: true };
}

/** Voids the open invoices for the rest. Refused while a payment is on its way, or when the app can't be asked. */
export async function stopBalance(env: Env, s: Settings, o: OrderView, fetchImpl?: typeof fetch): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const x of (await balanceInvoices(env.DB, o.id)).filter(isLive)) {
    // Another payment app: it can't be asked from here, and its invoice runs out by itself. A payment on it is flagged.
    if (x.connection !== connectionOf(env)) { await env.DB.prepare("UPDATE order_balance_invoices SET status = 'Expired' WHERE invoice_id = ?1").bind(x.invoice_id).run(); continue; }
    let inv: Invoice | null;
    try {
      inv = await getInvoice(env, x.invoice_id, fetchImpl);
      if (inv?.status === 'New') { await markInvoiceInvalid(env, x.invoice_id, fetchImpl).catch(() => undefined); inv = await getInvoice(env, x.invoice_id, fetchImpl); }
    } catch {
      return { ok: false, error: 'The payment app did not answer, so it isn’t known whether the buyer is paying. Try again in a moment.' };
    }
    if (inv) await applyBalanceInvoice(env, s, x, inv, fetchImpl);
    if (inv?.status === 'Settled') return { ok: false, error: 'The buyer has just paid. Look at the order again.' };
    if (inv?.status === 'Processing') return { ok: false, error: 'The buyer’s payment is on its way. Wait until it is confirmed.' };
    if (inv?.status === 'New') return { ok: false, error: 'The payment app did not void the open invoice. Try again.' };
    if (!inv) await env.DB.prepare("UPDATE order_balance_invoices SET status = 'Invalid' WHERE invoice_id = ?1").bind(x.invoice_id).run();
  }
  return { ok: true };
}

/** The state of one of these invoices, always read back from the payment app (webhook, cron or page view). Idempotent. */
export async function applyBalanceInvoice(env: Env, s: Settings, x: BalanceInvoice, inv: Invoice, fetchImpl?: typeof fetch): Promise<void> {
  const db = env.DB;
  const o = (await getOrder(db, x.order_id))!;
  const paying = inv.status === 'Settled' || inv.status === 'Processing';
  const short = inv.id.slice(0, 100);
  // Another server can't confirm an invoice by echoing its id and amount.
  if (x.connection !== connectionOf(env)) {
    if (paying) await stray(env, o, 'old_connection', x.invoice_id, `Invoice ${short} ${forPart(o)} was made on a previous payment app connection. Check it there.`);
    return;
  }
  if (!invoiceAmountMatches(x, inv)) {
    // The owner approved another amount in the app: it was never asked for here, so it does not count as this payment.
    if (paying || inv.approval?.status === 'approved') await stray(env, o, 'unknown_invoice', x.invoice_id, `Invoice ${short} ${forPart(o)} is for ${String(inv.amount).slice(0, 24)} ${String(inv.currency).slice(0, 8)}, not ${money(x.amount_cents)}. It does not count as payment: check it in your payment app.`);
    return;
  }
  await db.prepare('UPDATE order_balance_invoices SET status = ?2, additional = ?3, checked_at = ?4 WHERE invoice_id = ?1').bind(x.invoice_id, inv.status, inv.additionalStatus || 'None', Date.now()).run();
  if (x.hold === 'pending' && inv.approval?.status === 'approved') {
    const moved = await db.prepare("UPDATE order_balance_invoices SET hold = 'approved' WHERE invoice_id = ?1 AND hold = 'pending'").bind(x.invoice_id).run();
    if (moved.meta.changes === 1 && awaitsBalance(o)) await mailBuyer(env, o, 'Invoice for the rest', balanceDueEmail(s, o, await getLines(db, o.id), x.checkout_link, 'approved'));
    if (moved.meta.changes === 1 && onTerms(o)) await mailBuyer(env, o, 'Invoice', termsEmail(s, o, await getLines(db, o.id), x.checkout_link, 'approved'));
  }

  switch (inv.status) {
    case 'Settled': {
      const at = Date.now();
      if (await settle(env, o.id, x.amount_cents, x.invoice_id, at)) {
        const txids = await getPaymentTxids(env, x.invoice_id, fetchImpl).catch(() => [] as string[]);
        if (txids.length) await updateMeta(db, o.id, { payment_txids: [o.payment_txids, ...txids].filter(Boolean).join(',') });
        await afterPaid(env, s, o.id, `${part(o)} of ${money(x.amount_cents)} ${o.deposit_cents == null ? 'arrived' : 'is paid'} (invoice ${short})`);
        if (inv.additionalStatus === 'PaidOver') await raiseIssue(env, (await getOrder(db, o.id))!, 'overpaid', x.invoice_id);
        return;
      }
      const by = await db.prepare('SELECT invoice_id, paid_at FROM order_balances WHERE order_id = ?1').bind(o.id).first<{ invoice_id: string | null; paid_at: number | null }>();
      if (by?.invoice_id === x.invoice_id) return;
      const now = (await getOrder(db, o.id))!;
      await stray(env, now, by?.paid_at ? 'double' : 'late', x.invoice_id, by?.paid_at
        ? `Invoice ${short} was also paid. The order was already paid in full: refund the extra payment.`
        : `${part(o)}${o.deposit_cents == null ? '' : ' of this order'} arrived (invoice ${short}) after the order was ${now.status}. Refund it, or make a new order.`);
      return;
    }
    case 'Processing':
      if (x.status !== 'Processing') await addEvent(db, o.id, 'payment', `${o.deposit_cents == null ? 'Payment' : 'Payment of the rest'} seen — waiting for confirmations`);
      return;
    case 'Expired':
    case 'Invalid':
      if (inv.additionalStatus === 'PaidPartial') await stray(env, o, 'underpaid', x.invoice_id, `Invoice ${short} ${forPart(o)} ran out after a partial payment. It does not count as paid: check it in your payment app.`);
      else if (inv.status === 'Invalid' && x.status === 'Settled') await stray(env, o, 'invalid', x.invoice_id, `Invoice ${short} ${forPart(o)} became Invalid after it was paid.`);
      else if (inv.approval?.status === 'declined' && x.hold === 'pending') {
        await db.prepare("UPDATE order_balance_invoices SET hold = NULL WHERE invoice_id = ?1").bind(x.invoice_id).run();
        await addEvent(db, o.id, 'payment', `Invoice ${short} ${forPart(o)} was declined in the payment app. The buyer can open another one.`);
      }
  }
}

/** Asks about the open invoices of an order, at most every `minAgeMs`. */
export async function refreshBalance(env: Env, s: Settings, orderId: string, minAgeMs = 20_000, fetchImpl?: typeof fetch): Promise<void> {
  for (const x of (await balanceInvoices(env.DB, orderId)).filter(isLive)) {
    if (x.checked_at && Date.now() - x.checked_at < minAgeMs) continue;
    // Stamped whatever comes back, so one that always fails does not stay at the head of the job's queue.
    await env.DB.prepare('UPDATE order_balance_invoices SET checked_at = ?2 WHERE invoice_id = ?1').bind(x.invoice_id, Date.now()).run();
    if (x.connection !== connectionOf(env)) continue;
    try {
      const inv = await getInvoice(env, x.invoice_id, fetchImpl);
      if (inv) await applyBalanceInvoice(env, s, x, inv, fetchImpl);
    } catch (e) {
      console.error('balance refresh', orderId, e instanceof Error ? e.name : 'Error');
    }
  }
}

/** Every minute: missed webhooks, one reminder before the date, and one note to the owner when it has passed. */
export async function runBalances(env: Env, s: Settings, t = Date.now(), fetchImpl?: typeof fetch): Promise<{ checked: number; reminded: number; late: number }> {
  const db = env.DB;
  const { results: open } = await db.prepare(
    `SELECT DISTINCT order_id FROM (SELECT order_id FROM order_balance_invoices WHERE status IN ('New', 'Processing') AND (checked_at IS NULL OR checked_at < ?1) ORDER BY checked_at LIMIT 25)`,
  ).bind(t - 4 * 60_000).all<{ order_id: string }>();
  for (const r of open ?? []) await refreshBalance(env, s, r.order_id, 0, fetchImpl);

  const out = { checked: open?.length ?? 0, reminded: 0, late: 0 };
  const { results: due } = await db.prepare(
    `SELECT b.order_id, b.due_at, b.requested_at, b.reminded FROM order_balances b JOIN orders o ON o.id = b.order_id
      WHERE b.requested_at IS NOT NULL AND b.paid_at IS NULL AND o.status = 'paid' AND o.balance_open = 1 AND o.terms_days IS NULL
        AND ((b.reminded = 0 AND b.due_at <= ?1) OR (b.reminded < 2 AND b.due_at <= ?2)) ORDER BY b.due_at LIMIT 20`,
  ).bind(t + REMIND_BEFORE_MS, t).all<{ order_id: string; due_at: number; requested_at: number; reminded: number }>();
  for (const r of due ?? []) {
    const late = r.due_at <= t;
    // Asked with a short date: no reminder within a day of the request itself.
    if (!late && t - r.requested_at < DAY) continue;
    // Being paid right now: nothing to say yet, and nothing is used up. If it fails, the next run says it.
    if (await balanceProcessing(db, r.order_id)) continue;
    const claim = await db.prepare('UPDATE order_balances SET reminded = ?2 WHERE order_id = ?1 AND reminded = ?3 AND due_at = ?4').bind(r.order_id, late ? 2 : 1, r.reminded, r.due_at).run();
    if (claim.meta.changes !== 1) continue;
    const o = (await getOrder(db, r.order_id))!;
    if (late) {
      out.late++;
      await addEvent(db, o.id, 'payment', `The rest of ${money(balanceCents(o))} was due ${fmtDate(r.due_at, false)} and is not paid. Ask again, or cancel the order.`);
      await notifyOwner(env, { title: `${o.id}: the rest is not paid`, body: `${money(balanceCents(o))} was due ${fmtDate(r.due_at, false)}. Ask again, or cancel the order.\n${CMS_URL}/admin/orders/${o.id}` });
    } else if (await mailBuyer(env, o, 'Reminder to pay the rest', balanceDueEmail(s, o, await getLines(db, o.id), await orderLink(env, o.id), 'reminder'))) out.reminded++;
  }
  return out;
}

export const balanceProcessing = async (db: D1Database, orderId: string) => (await balanceInvoices(db, orderId)).some((x) => x.status === 'Processing');

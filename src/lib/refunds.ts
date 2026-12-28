// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { checkRefund, refundable, refundAmountString } from '../core/refunds';
import { onTerms, owes } from '../core/deposits';
import { exchangedSql } from '../core/exchange';
import { CURRENCY } from '../core/catalog';
import type { Env, OrderView, Settings } from '../types';
import { createRefund, RefundRefused } from './btcpay';
import { appOfShop, noRefundMessage } from './paymentApp';
import { cardRefundEmail, creditRefundEmail, refundEmail, sendMail } from './mail';
import { addEvent, bitcoinDue, ERASED, invoiceTotal } from './orders';
import { creditAccount, giftAccount } from '../core/ledger';
import { creditAccountForOrder, creditOn } from './credit';
import { money, moneyOn } from './util';
import { emitWebhook } from './webhooks';
import { revokeAccess } from './digital';
import { pendingChange } from './orderEdits';

export type RefundRow = { id: number; amount_cents: number; currency: string; pull_payment_id: string; view_link: string; note: string; created_by: string; created_at: number; method?: string };

const CHANGE_WAITS = 'A change to this order is waiting for payment. Cancel it, or wait until it is paid, then refund.';

export async function listRefunds(db: D1Database, orderId: string): Promise<RefundRow[]> {
  return (await db.prepare('SELECT id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at, method FROM order_refunds WHERE order_id = ?1 ORDER BY id').bind(orderId).all<RefundRow>()).results ?? [];
}

/** How long a refund claim may wait for BTCPay's answer before it counts as interrupted. */
export const INTERRUPTED_REFUND_MS = 10 * 60 * 1000;

/**
 * A claim with no pull payment recorded after INTERRUPTED_REFUND_MS: the request died between the claim and BTCPay's
 * answer (or before its answer was saved). It still counts against what can be refunded, because BTCPay may have created
 * the refund; it is never cleared on its own. The owner checks BTCPay and releases it by hand (releaseInterruptedRefund).
 */
export const isInterruptedRefund = (r: Pick<RefundRow, 'pull_payment_id' | 'created_at'>, now = Date.now()) =>
  !r.pull_payment_id && now - r.created_at >= INTERRUPTED_REFUND_MS;

/** Deletes an interrupted claim (only one with no pull payment, past the wait). True when one was deleted. */
export async function releaseInterruptedRefund(db: D1Database, orderId: string, refundId: number, now = Date.now()): Promise<boolean> {
  const r = await db.prepare(`DELETE FROM order_refunds WHERE id = ?1 AND order_id = ?2 AND pull_payment_id = '' AND created_at <= ?3`)
    .bind(refundId, orderId, now - INTERRUPTED_REFUND_MS).run();
  return (r.meta?.changes ?? 0) > 0;
}

export const refundedCents = (rows: Pick<RefundRow, 'amount_cents'>[]) => rows.reduce((a, r) => a + r.amount_cents, 0);

/** What exchanges have used of this order's payment (core/exchange.ts): it can't be refunded as well. */
export async function exchangedCents(db: D1Database, orderId: string): Promise<number> {
  return (await db.prepare(`SELECT ${exchangedSql} AS n`).bind(orderId).first<{ n: number }>())?.n ?? 0;
}

/** An order that was paid through a BTCPay invoice this shop knows can be refunded from here. */
/** The deposit of a pre-order is given back after the order is cancelled, so the rest can't be paid on a refunded order. */
const cancelledDeposit = (o: Pick<OrderView, 'status' | 'deposit_paid_at'>) => o.status === 'cancelled' && !!o.deposit_paid_at;
/** An order on payment terms has no invoice of its own: it was paid with one of lib/balances.ts. */
const refundInvoice = (o: Pick<OrderView, 'btcpay_invoice_id' | 'balance_invoice_id'>) => o.btcpay_invoice_id || o.balance_invoice_id;
export const canRefund = (o: Pick<OrderView, 'status' | 'btcpay_invoice_id' | 'balance_invoice_id' | 'deposit_paid_at'>) => !!refundInvoice(o) && (o.status === 'paid' || o.status === 'shipped' || cancelledDeposit(o));

/** A refund to a balance needs no payment app: any paid order, also one cancelled after it was paid. */
export const canRefundToBalance = (o: Pick<OrderView, 'status' | 'paid_at' | 'deposit_paid_at'>) => o.status === 'paid' || o.status === 'shipped' || (o.status === 'cancelled' && !!o.paid_at) || cancelledDeposit(o);

const NOT_PAID = 'This order is on payment terms and not paid yet, so there is nothing to refund. Take the amount off what is owed instead.';
const CANCEL_FIRST = 'Only the deposit of this order is paid. To give it back, cancel the order first, then refund it here.';

/**
 * What is still refundable each way. All refunds together never exceed what was paid; bitcoin refunds never exceed
 * the part paid in bitcoin, so a balance is never turned into bitcoin.
 */
export function refundLeft(o: OrderView, rows: Pick<RefundRow, 'amount_cents' | 'method'>[], g: GiftContext = NO_GIFT, exchanged = 0): { total: number; bitcoin: number; credit: number; card: number } {
  const total = refundable(invoiceTotal(o), refundedCents(rows) + exchanged);
  const toCard = refundedCents(rows.filter((r) => r.method === 'gift'));
  // What a gift card paid only ever goes back to that card, and the value of cards this order bought (and that can
  // still be spent) is not refundable until they are voided.
  const other = Math.max(0, Math.min(total, invoiceTotal(o) - g.paidByCard - g.lockedCents - exchanged - (refundedCents(rows) - toCard)));
  const inBitcoin = refundedCents(rows.filter((r) => (r.method ?? 'bitcoin') === 'bitcoin'));
  // An exchange counts against the bitcoin part first, so it can never free up balance money to go out as bitcoin.
  return { total, bitcoin: Math.min(other, refundable(bitcoinDue(o), inBitcoin + exchanged)), credit: other, card: Math.min(total, Math.max(0, g.paidByCard - toCard)) };
}

/** paidByCard: what gift cards paid towards the order. lockedCents: cards the order bought that are not voided. */
export type GiftContext = { paidByCard: number; lockedCents: number; card: { id: string; last4: string; voided: boolean } | null };
const NO_GIFT: GiftContext = { paidByCard: 0, lockedCents: 0, card: null };

/**
 * The value of the gift cards an order (?1) bought that is still out: what was sold (or issued, on a cancelled
 * order), less what voiding removed. In the claim itself, so a refund and a void can't slip past each other.
 */
const LOCKED_SQL = `(MAX(0,
  MAX(COALESCE((SELECT SUM(value_cents) FROM gift_cards WHERE order_id = ?1), 0),
      COALESCE((SELECT SUM(l.line_cents) FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.order_id = ?1 AND l.gift_card = 1 AND o.status IN ('paid', 'shipped')), 0))
  + COALESCE((SELECT SUM(e.amount_cents) FROM ledger_entries e JOIN gift_cards g ON e.account = 'gift:' || g.id WHERE g.order_id = ?1 AND e.kind = 'close'), 0)))`;
const PAID_BY_CARD_SQL = `COALESCE((SELECT -SUM(amount_cents) FROM ledger_entries WHERE order_id = ?1 AND kind IN ('hold', 'excess') AND account LIKE 'gift:%'), 0)`;

export async function giftContext(db: D1Database, orderId: string): Promise<GiftContext> {
  const r = await db.prepare(
    `SELECT ${PAID_BY_CARD_SQL} AS paid, ${LOCKED_SQL} AS locked,
       (SELECT g.id FROM ledger_entries e JOIN gift_cards g ON e.account = 'gift:' || g.id WHERE e.order_id = ?1 AND e.kind = 'hold') AS id`,
  ).bind(orderId).first<{ paid: number; locked: number; id: string | null }>();
  const card = r?.id ? await db.prepare('SELECT id, last4, voided_at FROM gift_cards WHERE id = ?1').bind(r.id).first<{ id: string; last4: string; voided_at: number | null }>() : null;
  return { paidByCard: r?.paid ?? 0, lockedCents: r?.locked ?? 0, card: card ? { id: card.id, last4: card.last4, voided: !!card.voided_at } : null };
}

/** Puts money a gift card paid back onto that card, never more than it paid. */
export async function issueCardRefund(
  env: Env, s: Settings, o: OrderView,
  opts: { cents: number | null; note: string; by: string; emailBuyer: boolean },
): Promise<{ ok: true; cents: number; emailed: boolean } | { ok: false; error: string }> {
  if (!canRefundToBalance(o)) return { ok: false, error: 'Only an order that was paid can be refunded.' };
  if (await pendingChange(env.DB, o.id)) return { ok: false, error: CHANGE_WAITS };
  if (owes(o)) return { ok: false, error: onTerms(o) ? NOT_PAID : CANCEL_FIRST };
  const g = await giftContext(env.DB, o.id);
  if (!g.card) return { ok: false, error: 'No gift card paid towards this order.' };
  if (g.card.voided) return { ok: false, error: 'That gift card was voided, so nothing can go back onto it.' };
  const left = refundLeft(o, await listRefunds(env.DB, o.id), g, await exchangedCents(env.DB, o.id));
  const check = checkRefund(opts.cents, left.card, 0);
  if (!check.ok) return check;
  const at = Date.now();
  const [claim] = await env.DB.batch<{ id: number }>([
    env.DB.prepare(
      `INSERT INTO order_refunds (order_id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at, method)
       SELECT ?1, ?2, ?3, 'gift-card', '', ?4, ?5, ?6, 'gift'
       WHERE (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1) + ${exchangedSql} + ?2 <= ?7
         AND (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1 AND method = 'gift') + ?2 <= ${PAID_BY_CARD_SQL}
       RETURNING id`,
    ).bind(o.id, check.cents, CURRENCY, opts.note.slice(0, 300), opts.by, at, invoiceTotal(o)),
    env.DB.prepare(
      `INSERT INTO ledger_entries (account, currency, amount_cents, kind, order_id, note, created_by, created_at)
       SELECT ?1, ?2, ?3, 'refund', ?4, ?5, ?6, ?7 WHERE changes() = 1`,
    ).bind(giftAccount(g.card.id), CURRENCY, check.cents, o.id, opts.note.slice(0, 300), opts.by, at),
  ]);
  if (!claim?.results?.length) return { ok: false, error: 'That is more than is left to refund: another refund was recorded meanwhile. Reload the order and check what is left.' };
  await afterBalanceRefund(env, o, check.cents, 'gift_card', `to the gift card ending ${g.card.last4}`, opts);
  let emailed = false;
  if (opts.emailBuyer && o.buyer_email && o.buyer_email !== ERASED) {
    const m = await sendMail(env, { to: o.buyer_email, ...cardRefundEmail(s, o, moneyOn(o, check.cents), g.card.last4) });
    await addEvent(env.DB, o.id, 'email', m.ok ? 'Gift card refund email sent to the buyer' : `Refund email failed: ${m.error}`);
    emailed = m.ok;
  }
  return { ok: true, cents: check.cents, emailed };
}

async function afterBalanceRefund(env: Env, o: OrderView, cents: number, method: string, where: string, opts: { note: string; by: string }) {
  const after = refundedCents(await listRefunds(env.DB, o.id)) + await exchangedCents(env.DB, o.id);
  await addEvent(env.DB, o.id, 'refund', `Refund of ${money(cents)} added ${where} (${money(refundable(invoiceTotal(o), after))} left to refund)${opts.note ? ` · ${opts.note}` : ''}`, opts.by);
  await emitWebhook(env, 'order.refunded', o.id, { extra: { refund: { amount_cents: cents, currency: CURRENCY, method } } });
  if (await revokeAccess(env.DB, o.id)) await addEvent(env.DB, o.id, 'digital', 'Downloads closed by the refund', opts.by);
}

/** Why an amount within what is left of the order can still not go this way. */
function blocked(left: { total: number; bitcoin: number }, g: GiftContext, cents: number | null): { ok: false; error: string } | null {
  if (cents === null || cents <= 0 || cents > left.total) return null;
  if (g.lockedCents > 0) return { ok: false, error: `${money(g.lockedCents)} of this order is gift card value that was spent or can still be spent. Void the cards (on this page) to free what is left on them, then refund.` };
  if (cents > left.bitcoin) return { ok: false, error: `Only ${money(left.bitcoin)} of this order can be refunded this way: the rest was paid from a balance, and goes back there.` };
  return null;
}

/**
 * Refunds an order to the customer's store credit. The refund row and the ledger entry are written in one batch,
 * and the row only while every refund of the order together stays within what was paid.
 */
export async function issueCreditRefund(
  env: Env, s: Settings, o: OrderView,
  opts: { cents: number | null; note: string; by: string; emailBuyer: boolean },
): Promise<{ ok: true; cents: number; emailed: boolean } | { ok: false; error: string }> {
  // Money that came from a balance can go back to it even after the feature is turned off.
  if (!creditOn(s) && !o.tender_cents) return { ok: false, error: 'Store credit is off (Settings → Store credit).' };
  if (!canRefundToBalance(o)) return { ok: false, error: 'Only an order that was paid can be refunded.' };
  if (await pendingChange(env.DB, o.id)) return { ok: false, error: CHANGE_WAITS };
  if (owes(o)) return { ok: false, error: onTerms(o) ? NOT_PAID : CANCEL_FIRST };
  const customerId = await creditAccountForOrder(env.DB, o.id);
  if (!customerId) return { ok: false, error: 'This buyer has no account with a verified email, so there is nowhere to put the credit.' };
  const total = invoiceTotal(o);
  const g = await giftContext(env.DB, o.id);
  const left = refundLeft(o, await listRefunds(env.DB, o.id), g, await exchangedCents(env.DB, o.id));
  const check = checkRefund(opts.cents, left.credit, 0);
  if (!check.ok) return blocked(left, g, opts.cents) ?? check;
  const at = Date.now();
  const [claim] = await env.DB.batch<{ id: number }>([
    env.DB.prepare(
      `INSERT INTO order_refunds (order_id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at, method)
       SELECT ?1, ?2, ?3, 'store-credit', '', ?4, ?5, ?6, 'credit'
       WHERE (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1) + ${exchangedSql} + ?2 <= ?7
         AND (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1 AND method <> 'gift') + ${exchangedSql} + ?2 <= ?7 - ${PAID_BY_CARD_SQL} - ${LOCKED_SQL}
       RETURNING id`,
    ).bind(o.id, check.cents, CURRENCY, opts.note.slice(0, 300), opts.by, at, total),
    env.DB.prepare(
      `INSERT INTO ledger_entries (account, currency, amount_cents, kind, order_id, note, created_by, created_at)
       SELECT ?1, ?2, ?3, 'refund', ?4, ?5, ?6, ?7 WHERE changes() = 1`,
    ).bind(creditAccount(customerId), CURRENCY, check.cents, o.id, opts.note.slice(0, 300), opts.by, at),
  ]);
  if (!claim?.results?.length) return { ok: false, error: 'That is more than is left to refund: another refund was recorded meanwhile. Reload the order and check what is left.' };
  await afterBalanceRefund(env, o, check.cents, 'store_credit', 'to the customer’s store credit', opts);
  let emailed = false;
  if (opts.emailBuyer && o.buyer_email && o.buyer_email !== ERASED) {
    const m = await sendMail(env, { to: o.buyer_email, ...creditRefundEmail(s, o, moneyOn(o, check.cents), `${env.PUBLIC_URL.replace(/\/$/, '')}/account/credit`) });
    await addEvent(env.DB, o.id, 'email', m.ok ? 'Store credit email sent to the buyer' : `Refund email failed: ${m.error}`);
    emailed = m.ok;
  }
  return { ok: true, cents: check.cents, emailed };
}

/**
 * Creates the refund in BTCPay, records it, and (when asked) emails the buyer the claim link. Nothing is
 * recorded when BTCPay refuses, so staff can fix the cause (API key permission, payout method) and retry.
 */
export async function issueRefund(
  env: Env, s: Settings, o: OrderView,
  opts: { cents: number | null; note: string; by: string; emailBuyer: boolean; fetchImpl?: typeof fetch },
): Promise<{ ok: true; cents: number; emailed: boolean } | { ok: false; error: string }> {
  const app = appOfShop(s, env);
  if (!app.refunds) return { ok: false, error: noRefundMessage(app) };
  if (!canRefund(o)) return { ok: false, error: 'Only a paid order with a BTCPay invoice can be refunded here.' };
  if (await pendingChange(env.DB, o.id)) return { ok: false, error: CHANGE_WAITS };
  if (owes(o)) return { ok: false, error: onTerms(o) ? NOT_PAID : CANCEL_FIRST };
  const total = invoiceTotal(o);
  const paidInBitcoin = bitcoinDue(o);
  const g = await giftContext(env.DB, o.id);
  const left = refundLeft(o, await listRefunds(env.DB, o.id), g, await exchangedCents(env.DB, o.id));
  const check = checkRefund(opts.cents, left.bitcoin, 0);
  if (!check.ok) return blocked(left, g, opts.cents) ?? check;
  // Claim the amount before asking BTCPay, in one statement that re-adds every refund already recorded: two refunds
  // sent at once can never together exceed what the order was invoiced (and paid), less what exchanges used. The claim is dropped if BTCPay refuses.
  const claim = await env.DB.prepare(
    `INSERT INTO order_refunds (order_id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at)
     SELECT ?1, ?2, ?3, '', '', ?4, ?5, ?6
     WHERE (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1) + ${exchangedSql} + ?2 <= ?7
       AND (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1 AND method = 'bitcoin') + ${exchangedSql} + ?2 <= ?8
       AND (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1 AND method <> 'gift') + ${exchangedSql} + ?2 <= ?7 - ${PAID_BY_CARD_SQL} - ${LOCKED_SQL}
     RETURNING id`,
  ).bind(o.id, check.cents, CURRENCY, opts.note.slice(0, 300), opts.by, Date.now(), total, paidInBitcoin).first<{ id: number }>();
  if (!claim) return { ok: false, error: 'That is more than is left to refund: another refund was recorded meanwhile. Reload the order and check what is left.' };
  let pp: { id: string; viewLink: string };
  try {
    pp = await createRefund(env, refundInvoice(o)!, {
      amount: refundAmountString(check.cents), currency: CURRENCY, name: `Refund ${o.id}`, description: opts.note || `Refund for order ${o.id}`,
    }, opts.fetchImpl);
  } catch (e) {
    const msg = String((e as Error)?.message || e).slice(0, 240);
    // Only a definite refusal (BTCPay answered 4xx) drops the claim. A timeout, a dropped connection or a 5xx may come
    // after BTCPay created the pull payment, so the amount stays counted: the order page shows the claim as interrupted
    // after INTERRUPTED_REFUND_MS, and the owner releases it once BTCPay shows no refund for it.
    if (!(e instanceof RefundRefused)) {
      await addEvent(env.DB, o.id, 'refund', `Refund of ${money(check.cents)}: no clear answer from BTCPay (${msg}); the amount stays counted until checked`, opts.by);
      return { ok: false, error: `No clear answer from BTCPay (${msg}). The ${money(check.cents)} stays counted, because BTCPay may have created the refund. Look for "Refund ${o.id}" under Pull payments in BTCPay. If there is none, release the amount from this order page after 10 minutes.` };
    }
    await env.DB.prepare('DELETE FROM order_refunds WHERE id = ?1').bind(claim.id).run();
    return { ok: false, error: /\b40[13]\b/.test(msg) ? `BTCPay refused: its API key may lack the permission to create pull payments (${msg})` : msg };
  }
  await env.DB.prepare('UPDATE order_refunds SET pull_payment_id = ?2, view_link = ?3 WHERE id = ?1').bind(claim.id, pp.id, pp.viewLink).run();
  const after = refundedCents(await listRefunds(env.DB, o.id));
  await addEvent(env.DB, o.id, 'refund', `Refund of ${money(check.cents)} created in BTCPay (${money(refundable(total, after + await exchangedCents(env.DB, o.id)))} left to refund)${opts.note ? ` · ${opts.note}` : ''}`, opts.by);
  await emitWebhook(env, 'order.refunded', o.id, { extra: { refund: { amount_cents: check.cents, currency: CURRENCY } } });
  // A refund closes the order's downloads (staff can reset access on the order page). Keys stay assigned.
  if (await revokeAccess(env.DB, o.id)) await addEvent(env.DB, o.id, 'digital', 'Downloads closed by the refund', opts.by);
  let emailed = false;
  if (opts.emailBuyer && o.buyer_email) {
    const m = await sendMail(env, { to: o.buyer_email, ...refundEmail(s, o, moneyOn(o, check.cents), pp.viewLink) });
    await addEvent(env.DB, o.id, 'email', m.ok ? 'Refund claim link emailed to the buyer' : `Refund email failed: ${m.error}`);
    emailed = m.ok;
  }
  return { ok: true, cents: check.cents, emailed };
}

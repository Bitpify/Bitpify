// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Payment issues (Orders → Payment issues): what staff can do about each one.
 *
 * - underpaid (invoice expired after a partial payment, order still unpaid):
 *   accept it and mark the order paid, or refund what was paid and cancel.
 * - overpaid (order paid, more than the invoice arrived): refund only the extra.
 * - double / late (money on an old invoice, or after the order closed): refund that payment.
 * - every issue: mark it resolved with a note, for anything handled in BTCPay.
 *
 * Refunds are BTCPay pull payments made with a variant BTCPay works out itself
 * (OverpaidAmount, RateThen), so the amount is BTCPay's, not a guess here. The
 * claim link is kept on the issue and can be emailed to the buyer. Every action
 * resolves the issue at most once (a conditional UPDATE), and is on the order's timeline.
 */
import type { Env, Issue, OrderView, Settings } from '../types';
import { createRefund, type RefundVariant } from './btcpay';
import { appOfShop, noRefundMessage } from './paymentApp';
import { refundEmail, sendMail } from './mail';
import { addEvent, closeOrder, getOrder, ISSUE_LABELS, markPaid, getLines } from './orders';
import { now } from './util';

export type IssueAction = 'accept' | 'refund' | 'resolve';

/** The actions an open issue offers, given the order's state now. */
export function issueActions(o: Pick<OrderView, 'issue' | 'issue_resolved_at' | 'status' | 'btcpay_invoice_id' | 'issue_invoice'>): IssueAction[] {
  if (!o.issue || o.issue_resolved_at) return [];
  const out: IssueAction[] = [];
  if (o.issue === 'underpaid' && o.status === 'awaiting_payment') out.push('accept');
  if (refundPlan(o)) out.push('refund');
  out.push('resolve');
  return out;
}

/** Which invoice a refund draws on, with which variant, and how it reads. Null when the issue has no refund. */
export function refundPlan(o: Pick<OrderView, 'issue' | 'status' | 'btcpay_invoice_id' | 'issue_invoice'>): { invoice: string; variant: RefundVariant; what: string } | null {
  const inv = o.issue_invoice || o.btcpay_invoice_id || '';
  if (!inv) return null;
  switch (o.issue) {
    case 'underpaid': return o.status === 'awaiting_payment' ? { invoice: inv, variant: 'RateThen', what: 'the partial payment' } : null;
    case 'overpaid': return { invoice: inv, variant: 'OverpaidAmount', what: 'the overpaid amount' };
    case 'double': return { invoice: inv, variant: 'RateThen', what: 'the second payment' };
    case 'late': return { invoice: inv, variant: 'RateThen', what: 'the late payment' };
    default: return null;
  }
}

export const issueLabel = (i: Issue) => (i ? ISSUE_LABELS[i] : '');

/** Marks the issue resolved, once. False when someone else resolved it first. */
async function settle(env: Env, o: OrderView, resolution: string, by: string, payoutLink = ''): Promise<boolean> {
  const res = await env.DB.prepare(
    "UPDATE cms_order_meta SET issue_resolved_at = ?1, issue_resolution = ?2, issue_payout_link = CASE WHEN ?3 = '' THEN issue_payout_link ELSE ?3 END, updated_at = ?1 WHERE order_id = ?4 AND issue = ?5 AND issue_resolved_at IS NULL",
  ).bind(now(), resolution.slice(0, 300), payoutLink.slice(0, 500), o.id, o.issue).run();
  if (!res.meta.changes) return false;
  await addEvent(env.DB, o.id, 'payment', `Payment issue resolved: ${resolution}`, by);
  return true;
}

type Result = { ok: true; message: string } | { ok: false; error: string };

export async function resolveIssue(env: Env, o: OrderView, note: string, by: string): Promise<Result> {
  const n = note.trim();
  if (!n) return { ok: false, error: 'Say what you did, so the next person knows.' };
  if (!issueActions(o).includes('resolve')) return { ok: false, error: 'This issue is already resolved.' };
  return (await settle(env, o, `Resolved by hand: ${n}`, by)) ? { ok: true, message: 'Marked as resolved.' } : { ok: false, error: 'This issue was resolved meanwhile.' };
}

/** Underpaid: keep the partial payment and let the order go ahead as paid. */
export async function acceptUnderpayment(env: Env, s: Settings, o: OrderView, note: string, by: string): Promise<Result> {
  if (!issueActions(o).includes('accept')) return { ok: false, error: 'Only an unpaid order with an underpayment can be accepted.' };
  const reason = note.trim() ? `accepted underpayment: ${note.trim().slice(0, 200)}` : 'accepted underpayment';
  // A gift card is only made for an order paid in full: its value is money the shop then owes.
  if ((await getLines(env.DB, o.id)).some((l) => l.giftCard)) return { ok: false, error: 'This order buys a gift card, so it can’t be accepted short. Refund the partial payment, or wait for the rest.' };
  // Resolve first: if two people press it, only one marks the order paid.
  if (!(await settle(env, o, `Underpayment accepted${note.trim() ? ` (${note.trim().slice(0, 200)})` : ''}`, by))) return { ok: false, error: 'This issue was resolved meanwhile.' };
  await markPaid(env, s, (await getOrder(env.DB, o.id))!, reason, by);
  return { ok: true, message: 'Underpayment accepted; the order is marked paid.' };
}

/**
 * Refunds what the issue is about through BTCPay. For an underpayment the
 * order is cancelled too (its reserved stock goes back). Nothing is resolved
 * when BTCPay refuses, so staff can fix the cause and try again.
 */
export async function refundIssue(env: Env, s: Settings, o: OrderView, opts: { note: string; by: string; emailBuyer: boolean; fetchImpl?: typeof fetch }): Promise<Result> {
  const app = appOfShop(s, env);
  if (!app.refunds) return { ok: false, error: noRefundMessage(app) };
  const plan = refundPlan(o);
  if (!plan || !issueActions(o).includes('refund')) return { ok: false, error: 'This issue has nothing to refund from here.' };
  let pp: { id: string; viewLink: string };
  try {
    pp = await createRefund(env, plan.invoice, { name: `Refund ${o.id}`, description: opts.note || `Refund of ${plan.what} for order ${o.id}`, variant: plan.variant }, opts.fetchImpl);
  } catch (e) {
    const msg = String((e as Error)?.message || e).slice(0, 240);
    return { ok: false, error: /\b40[13]\b/.test(msg) ? `BTCPay refused: its API key may lack the permission to create pull payments (${msg})` : msg };
  }
  if (!(await settle(env, o, `Refunded ${plan.what} in BTCPay${opts.note ? ` · ${opts.note.slice(0, 200)}` : ''}`, opts.by, pp.viewLink))) {
    return { ok: false, error: `This issue was resolved meanwhile, but BTCPay already made refund ${pp.id}: cancel it there if it is not wanted.` };
  }
  await addEvent(env.DB, o.id, 'refund', `Refund of ${plan.what} created in BTCPay (invoice ${plan.invoice}); BTCPay works out the amount.`, opts.by);
  if (o.issue === 'underpaid') {
    const fresh = await getOrder(env.DB, o.id);
    if (fresh && fresh.status === 'awaiting_payment') await closeOrder(env, fresh, 'cancelled', false, opts.by);
  }
  let emailed = false;
  if (opts.emailBuyer && o.buyer_email) {
    const m = await sendMail(env, { to: o.buyer_email, ...refundEmail(s, o, plan.what, pp.viewLink) });
    await addEvent(env.DB, o.id, 'email', m.ok ? 'Refund claim link emailed to the buyer' : `Refund email failed: ${m.error}`);
    emailed = m.ok;
  }
  return { ok: true, message: `Refund of ${plan.what} created in BTCPay${emailed ? ' and the buyer was emailed the claim link' : ''}${o.issue === 'underpaid' ? '; the order is cancelled and its stock is back' : ''}. Approve the payout in BTCPay once the buyer enters an address.` };
}

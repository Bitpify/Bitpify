// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { checkRefund, refundable, refundAmountString } from '../core/refunds';
import { exchangedSql } from '../core/exchange';
import { CURRENCY } from '../core/catalog';
import type { Env, OrderView, Settings } from '../types';
import { createRefund, RefundRefused } from './btcpay';
import { appOfShop, noRefundMessage } from './paymentApp';
import { refundEmail, sendMail } from './mail';
import { addEvent, invoiceTotal } from './orders';
import { money } from './util';
import { emitWebhook } from './webhooks';
import { revokeAccess } from './digital';

export type RefundRow = { id: number; amount_cents: number; currency: string; pull_payment_id: string; view_link: string; note: string; created_by: string; created_at: number };

export async function listRefunds(db: D1Database, orderId: string): Promise<RefundRow[]> {
  return (await db.prepare('SELECT id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at FROM order_refunds WHERE order_id = ?1 ORDER BY id').bind(orderId).all<RefundRow>()).results ?? [];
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
export const canRefund = (o: Pick<OrderView, 'status' | 'btcpay_invoice_id'>) => !!o.btcpay_invoice_id && (o.status === 'paid' || o.status === 'shipped');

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
  const total = invoiceTotal(o);
  const prior = refundedCents(await listRefunds(env.DB, o.id));
  const exchanged = await exchangedCents(env.DB, o.id);
  const check = checkRefund(opts.cents, total, prior + exchanged);
  if (!check.ok) return check;
  // Claim the amount before asking BTCPay, in one statement that re-adds every refund already recorded: two refunds
  // sent at once can never together exceed what the order was invoiced (and paid), less what exchanges used. The claim is dropped if BTCPay refuses.
  const claim = await env.DB.prepare(
    `INSERT INTO order_refunds (order_id, amount_cents, currency, pull_payment_id, view_link, note, created_by, created_at)
     SELECT ?1, ?2, ?3, '', '', ?4, ?5, ?6
     WHERE (SELECT COALESCE(SUM(amount_cents), 0) FROM order_refunds WHERE order_id = ?1) + ${exchangedSql} + ?2 <= ?7
     RETURNING id`,
  ).bind(o.id, check.cents, CURRENCY, opts.note.slice(0, 300), opts.by, Date.now(), total).first<{ id: number }>();
  if (!claim) return { ok: false, error: 'That is more than is left to refund: another refund was recorded meanwhile. Reload the order and check what is left.' };
  let pp: { id: string; viewLink: string };
  try {
    pp = await createRefund(env, o.btcpay_invoice_id!, {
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
  await addEvent(env.DB, o.id, 'refund', `Refund of ${money(check.cents)} created in BTCPay (${money(refundable(total, after + exchanged))} left to refund)${opts.note ? ` · ${opts.note}` : ''}`, opts.by);
  await emitWebhook(env, 'order.refunded', o.id, { extra: { refund: { amount_cents: check.cents, currency: CURRENCY } } });
  // A refund closes the order's downloads (staff can reset access on the order page). Keys stay assigned.
  if (await revokeAccess(env.DB, o.id)) await addEvent(env.DB, o.id, 'digital', 'Downloads closed by the refund', opts.by);
  let emailed = false;
  if (opts.emailBuyer) {
    const m = await sendMail(env, { to: o.buyer_email, ...refundEmail(s, o, money(check.cents), pp.viewLink) });
    await addEvent(env.DB, o.id, 'email', m.ok ? 'Refund claim link emailed to the buyer' : `Refund email failed: ${m.error}`);
    emailed = m.ok;
  }
  return { ok: true, cents: check.cents, emailed };
}

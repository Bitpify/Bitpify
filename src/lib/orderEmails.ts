// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { invoiceExpiryMs, invoiceReminderMs } from '../core/paymentPolicy';
import type { Env, OrderView, Settings } from '../types';
import { invoiceReminderEmail, orderReceivedEmail, sendMail } from './mail';
import { addEvent, getLines, ORDER_SELECT, orderLink, updateMeta } from './orders';
import { openOrders } from './pii';

/** An order still waiting for an invoice after this long gets the "we received it" note (the auto-invoice retries take up to ~80 minutes). */
export const RECEIVED_AFTER_MS = 10 * 60_000;
/** Orders older than this never get it (they were handled by hand long ago). */
const RECEIVED_WINDOW_MS = 3 * 86400_000;
const BATCH = 20;

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * "We received your order", once per order. The claim comes first, so two runs (or the checkout and the
 * every-minute job) can never both send it. A failed send is marked too and shows on the order's timeline.
 * Returns whether this call sent (or tried to send) it.
 */
export async function sendReceivedEmail(env: Env, s: Settings, o: OrderView, nowMs: number): Promise<boolean> {
  // A web order may not have a meta row yet.
  await env.DB.prepare("INSERT OR IGNORE INTO cms_order_meta(order_id, source, updated_at) VALUES (?1, 'web', ?2)").bind(o.id, nowMs).run();
  const claim = await env.DB.prepare('UPDATE cms_order_meta SET received_email_at = ?1 WHERE order_id = ?2 AND received_email_at IS NULL').bind(nowMs, o.id).run();
  if (!claim.meta.changes) return false;
  const r = await sendMail(env, { to: o.buyer_email, ...orderReceivedEmail(s, o, await getLines(env.DB, o.id), await orderLink(env, o.id)) });
  await addEvent(env.DB, o.id, 'email', r.ok ? 'Order-received email sent to the buyer' : `Order-received email failed: ${r.error}`);
  return true;
}

/**
 * Two one-time buyer emails, run from the every-minute job (a few minutes apart is fine):
 * - "We received your order", for an order that checkout could not invoice and that is still `reserved`
 *   (when staff approve orders by hand, checkout sends it at once instead: see core/placeOrder.ts);
 * - one reminder, `payment.invoiceReminderHours` after the invoice, while it is still unpaid and open.
 * Each is marked sent even when the mail provider fails (the failure is on the order's timeline), so nothing repeats every minute.
 */
export async function sendOrderEmails(env: Env, s: Settings, nowMs: number): Promise<{ received: number; reminded: number }> {
  let received = 0;
  let reminded = 0;

  const { results: waiting } = await env.DB.prepare(
    `${ORDER_SELECT} WHERE o.status = 'reserved' AND m.received_email_at IS NULL AND COALESCE(m.source, 'web') = 'web' AND COALESCE(o.channel, '') <> 'pos'
       AND o.created_at <= ?1 AND o.created_at > ?2 ORDER BY o.created_at LIMIT ?3`,
  ).bind(iso(nowMs - RECEIVED_AFTER_MS), iso(nowMs - RECEIVED_WINDOW_MS), BATCH).all<OrderView>();
  for (const o of await openOrders(waiting ?? [])) {
    if (await sendReceivedEmail(env, s, o, nowMs)) received++;
  }

  const wait = invoiceReminderMs();
  if (wait > 0) {
    const { results: open } = await env.DB.prepare(
      `${ORDER_SELECT} WHERE o.status = 'awaiting_payment' AND m.flag = '' AND m.reminder_sent_at IS NULL AND COALESCE(o.channel, '') <> 'pos' AND m.checkout_link IS NOT NULL AND COALESCE(m.invoice_hold, '') <> 'pending'
         AND o.invoice_sent_at <= ?1 AND o.invoice_sent_at > ?2 ORDER BY o.invoice_sent_at LIMIT ?3`,
    ).bind(iso(nowMs - wait), iso(nowMs - invoiceExpiryMs()), BATCH).all<OrderView>();
    for (const o of await openOrders(open ?? [])) {
      const claim = await env.DB.prepare('UPDATE cms_order_meta SET reminder_sent_at = ?1 WHERE order_id = ?2 AND reminder_sent_at IS NULL').bind(nowMs, o.id).run();
      if (!claim.meta.changes || !o.checkout_link) continue;
      const left = (Date.parse(o.invoice_sent_at ?? '') + invoiceExpiryMs() - nowMs) / 3600_000;
      const r = await sendMail(env, { to: o.buyer_email, ...invoiceReminderEmail(s, o, await getLines(env.DB, o.id), o.checkout_link, await orderLink(env, o.id), left) });
      await addEvent(env.DB, o.id, 'email', r.ok ? 'Payment reminder sent to the buyer' : `Payment reminder failed: ${r.error}`);
      reminded++;
    }
  }
  return { received, reminded };
}

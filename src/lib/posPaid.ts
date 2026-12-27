// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What follows the payment of a counter sale. lib/orders.ts decides that it is paid and calls this; the selling side is
 * lib/pos.ts.
 *
 * - Paid: the receipt is emailed if the customer gave an address, and the order is handed over: the "shipped" status
 *   with delivery at the same moment, no parcel and no shipping email.
 * - Closed (cancelled or expired) and money arrives after all: Orders → Payment issues, "Paid after the order closed".
 *   A voided invoice stays Invalid in the payment app even when a payment reaches it, so its payments are read too.
 */
import { hasPayment } from '../core/pos';
import { notifyOwner } from '../core/notify';
import type { Env, OrderLine, OrderView, Settings } from '../types';
import { getInvoice, getInvoicePaymentMethods, markInvoiceInvalid, type Invoice } from './btcpay';
import { posReceiptEmail, sendMail } from './mail';
// The cycle (orders imports this file) is safe: only called inside a request.
import { addEvent, applyInvoice, fromOtherConnection, getOrder, issuedInvoice, ORDER_SELECT, orderLink, raiseIssue, updateMeta } from './orders';
import { emitWebhook } from './webhooks';

/** Never throws: the order is paid either way. */
export async function emailReceipt(env: Env, s: Settings, o: OrderView, lines: OrderLine[]): Promise<void> {
  if (!o.buyer_email.includes('@')) return;
  const r = await sendMail(env, { to: o.buyer_email, ...posReceiptEmail(s, o, lines, await orderLink(env, o.id)) });
  await addEvent(env.DB, o.id, 'email', r.ok ? 'Receipt emailed to the customer' : `Receipt email failed: ${r.error}`);
}

/** paid → handed over, once: the status and its dates move in one batch, so a repeat changes nothing. */
export async function handOver(env: Env, o: OrderView): Promise<OrderView> {
  const t = Date.now();
  const [moved] = await env.DB.batch([
    env.DB.prepare("UPDATE orders SET status = 'shipped', updated_at = ?2 WHERE id = ?1 AND status = 'paid' AND channel = 'pos'").bind(o.id, new Date(t).toISOString()),
    env.DB.prepare('UPDATE cms_order_meta SET shipped_at = ?2, delivered_at = ?2, updated_at = ?2 WHERE changes() = 1 AND order_id = ?1').bind(o.id, t),
  ]);
  if (moved!.meta.changes === 1) {
    await addEvent(env.DB, o.id, 'fulfillment', 'Paid at the counter: handed over');
    await emitWebhook(env, 'order.shipped', o.id);
  }
  return (await getOrder(env.DB, o.id))!;
}

/** Money on the invoice of a closed counter sale goes to Payment issues. `inv`: its state, just read from the app. */
export async function lateOnClosedSale(env: Env, o: OrderView, inv: Invoice, fetchImpl?: typeof fetch): Promise<void> {
  if (o.channel !== 'pos' || (o.status !== 'cancelled' && o.status !== 'expired') || o.issue) return;
  // Settled and Processing are seen by applyInvoice; these two hide a payment.
  if (inv.id !== o.btcpay_invoice_id || (inv.status !== 'Invalid' && inv.status !== 'Expired')) return;
  if (!hasPayment(await getInvoicePaymentMethods(env, inv.id, fetchImpl))) return;
  const note = `A payment arrived on the invoice of this counter sale after it was ${o.status}, and its stock is released. Check it in the payment app, then refund it or make a new sale.`;
  await updateMeta(env.DB, o.id, { flag: 'needs_attention', flag_note: note });
  await raiseIssue(env, o, 'late', inv.id);
  await notifyOwner(env, { title: `⚠️ ${o.id} needs attention`, body: note });
}

/** One closed sale: its invoice is voided if it is still open, and money on it is reported. */
export async function checkClosedSale(env: Env, s: Settings, o: OrderView, fetchImpl?: typeof fetch): Promise<void> {
  if (!o.btcpay_invoice_id || fromOtherConnection(env, await issuedInvoice(env.DB, o.btcpay_invoice_id))) return;
  let inv = await getInvoice(env, o.btcpay_invoice_id, fetchImpl);
  if (inv?.status === 'New') {
    await markInvoiceInvalid(env, inv.id, fetchImpl).catch(() => undefined);
    inv = await getInvoice(env, inv.id, fetchImpl);
  }
  if (!inv) return;
  await lateOnClosedSale(env, await applyInvoice(env, s, o, inv), inv, fetchImpl);
}

const WATCH_MS = 24 * 3600_000;
const EVERY_MS = 10 * 60_000;
/** No counter sale stays open longer than this (the longest invoice window is 7 days). */
export const SALE_WINDOW_MS = 14 * 86400_000;

/**
 * The every-minute job: finishes a handover that was interrupted, and looks for money on sales closed in the last day
 * (each at most every 10 minutes). Webhooks usually do both first.
 */
export async function runPos(env: Env, s: Settings, t = Date.now(), fetchImpl?: typeof fetch): Promise<{ handedOver: number; checked: number }> {
  const db = env.DB;
  const { results: paid } = await db.prepare(
    `${ORDER_SELECT} WHERE o.id IN (SELECT order_id FROM pos_sales WHERE created_at > ?1) AND o.status = 'paid' AND m.paid_at < ?2 LIMIT 20`,
  ).bind(t - SALE_WINDOW_MS, t - 60_000).all<OrderView>();
  for (const o of paid) await handOver(env, o);

  const { results: closed } = await db.prepare(
    `${ORDER_SELECT} WHERE o.id IN (SELECT order_id FROM pos_sales WHERE created_at > ?1 AND (closed_checked_at IS NULL OR closed_checked_at < ?2))
       AND o.status IN ('cancelled', 'expired') AND o.updated_at > ?3 AND COALESCE(m.btcpay_invoice_id, '') <> '' AND COALESCE(m.issue, '') = '' LIMIT 10`,
  ).bind(t - SALE_WINDOW_MS, t - EVERY_MS, new Date(t - WATCH_MS).toISOString()).all<OrderView>();
  for (const o of closed) {
    await db.prepare('UPDATE pos_sales SET closed_checked_at = ?2 WHERE order_id = ?1').bind(o.id, t).run();
    try { await checkClosedSale(env, s, o, fetchImpl); } catch (e) { console.error('closed counter sale', o.id, e instanceof Error ? e.name : 'Error'); }
  }
  return { handedOver: paid.length, checked: closed.length };
}

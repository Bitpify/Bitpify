// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Env, Settings } from '../types';
import { getInvoice, verifyWebhook } from './btcpay';
import { changeByInvoice } from './orderEdits';
import { applyBalanceInvoice, balanceInvoice } from './balances';
import { applyInvoice, getOrder, issuedInvoice } from './orders';
import { lateOnClosedSale } from './posPaid';
import { isOrderId } from './site';
import { now } from './util';

/**
 * BTCPay webhook. The body only says WHICH invoice changed; the state always
 * comes from a fresh GET to BTCPay, so a forged status or a delivery that
 * arrives out of order cannot mark an order paid. Applying the invoice is
 * idempotent, so a duplicate delivery is safe. Signature failures are rejected
 * before any read of the order.
 */
export async function handleBtcpayWebhook(input: {
  env: Env;
  settings: Settings;
  raw: ArrayBuffer;
  signature: string | undefined;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const { env, settings, raw, signature, fetchImpl } = input;
  if (raw.byteLength > 64 * 1024) return new Response('too large', { status: 413 });
  if (!(await verifyWebhook(env, raw, signature))) return new Response('bad signature', { status: 401 });
  let ev: { storeId?: unknown; invoiceId?: unknown; deliveryId?: unknown; type?: unknown; metadata?: { orderId?: unknown } };
  try { ev = JSON.parse(new TextDecoder().decode(raw)); } catch { return new Response('bad json', { status: 400 }); }
  // No store id, or a different store: ignore. A missing id must not fall through.
  if (typeof ev.storeId !== 'string' || ev.storeId !== env.BTCPAY_STORE_ID) return new Response('ignored');
  if (typeof ev.invoiceId !== 'string' || !ev.invoiceId) return new Response('ignored');
  if (ev.deliveryId) {
    await env.DB.prepare('INSERT OR IGNORE INTO cms_webhook_deliveries(delivery_id, received_at, type, invoice_id) VALUES (?,?,?,?)')
      .bind(String(ev.deliveryId).slice(0, 100), now(), String(ev.type || '').slice(0, 50), ev.invoiceId.slice(0, 100)).run();
  }
  let inv;
  try {
    inv = await getInvoice(env, ev.invoiceId, fetchImpl);
  } catch (e) {
    console.error('BTCPay unreachable', e instanceof Error ? e.name : 'Error');
    return new Response('upstream error', { status: 502 }); // BTCPay redelivers
  }
  if (!inv) return new Response('unknown invoice');
  // The order comes from the shop's own record of the invoices it created.
  // The metadata orderId is only a fallback so applyInvoice can flag money
  // that arrived on an invoice the shop did not issue; it never marks paid.
  const issued = await issuedInvoice(env.DB, inv.id);
  const change = issued ? null : await changeByInvoice(env.DB, inv.id);
  // The rest of a pre-order paid with a deposit has invoices of its own.
  const rest = issued || change ? null : await balanceInvoice(env.DB, inv.id);
  if (rest) {
    await applyBalanceInvoice(env, settings, rest, inv, fetchImpl);
    return new Response('ok');
  }
  const orderId = issued?.order_id ?? change?.order_id ?? (typeof inv.metadata?.orderId === 'string' && isOrderId(inv.metadata.orderId) ? inv.metadata.orderId : null);
  const o = orderId ? await getOrder(env.DB, orderId) : null;
  if (!o) return new Response('no order');
  const after = await applyInvoice(env, settings, o, inv);
  // A voided invoice never says it was paid: look at its payments (counter sales only). Missed here, the job finds it.
  await lateOnClosedSale(env, after, inv, fetchImpl).catch((e) => console.error('closed counter sale', after.id, e instanceof Error ? e.name : 'Error'));
  return new Response('ok');
}

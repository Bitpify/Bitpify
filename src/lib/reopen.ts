// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * An order that expired unpaid can come back: staff reopen it and send a new invoice from the order page.
 *
 * Reopening puts the order in the state it had when its invoice ran out (awaiting_payment, flagged invoice_expired,
 * stock reserved), so the usual "send a new invoice" does the rest, including voiding the previous invoice first and
 * refusing when that one was paid. If no invoice follows, the every-minute job closes the order again.
 * Prices and discounts stay as the buyer accepted them, also when a discount has ended or reached its limit since.
 */
import { expiryReleasePolicy } from '../core/paymentPolicy';
import { reopenExpiredOrder, StockError } from '../core/stock';
import type { Env, OrderLine, OrderView } from '../types';
import { btcpayReady } from './autoInvoice';
import { exchangeLinks } from './exchanges';
import { addEvent, ERASED, fromOtherConnection, getLines, getOrder, issuedInvoice } from './orders';
import { sealOrderPii } from './pii';
import { now } from './util';

/** With a grace of 0 the order must still stay open long enough to create the invoice, or to try again. */
const MIN_OPEN_MS = 10 * 60_000;

const NEW_ORDER = 'Create a new order for the buyer instead (Orders → Create order).';

export type ReopenAddress = { address: string; city: string; postalCode: string; phone: string; locker: string };

/** The shipping details were erased after the order closed, and the parcel needs them again. */
export const needsAddress = (o: OrderView, lines: Pick<OrderLine, 'digital'>[]): boolean =>
  !!o.shipping_erased_at && o.shipping_kind !== 'pickup' && lines.some((l) => !l.digital);

/** Why this expired order can't be reopened (staff text), or null. */
export async function reopenBlocked(env: Env, o: OrderView, lines: Pick<OrderLine, 'digital'>[]): Promise<string | null> {
  if (o.status !== 'expired') return 'Only an expired order can be reopened.';
  if (o.channel === 'pos') return 'A counter sale can’t be reopened: ring it up again at the till.';
  if (o.pii_erased_at || !o.buyer_email || o.buyer_email === ERASED || o.buyer_email === '[sealed]') {
    return `This order can’t be reopened: the buyer’s details were erased. ${NEW_ORDER}`;
  }
  if (o.flag === 'needs_attention' || (o.issue && !o.issue_resolved_at) || o.invoice_status === 'Settled' || o.invoice_status === 'Processing') {
    return 'This order can’t be reopened: a payment arrived for it. See Orders → Payment issues.';
  }
  if (o.vat_reverse && o.shipping_erased_at) {
    return `This order can’t be reopened: it was sold without VAT (reverse charge), and the buyer’s VAT number was erased. ${NEW_ORDER}`;
  }
  if (o.tender_cents) return `This order can’t be reopened: the part paid from a balance went back to that balance. ${NEW_ORDER}`;
  if (o.shipping_kind === 'pickup' && o.shipping_erased_at && lines.some((l) => !l.digital)) {
    return `This order can’t be reopened: its pickup code was erased. ${NEW_ORDER}`;
  }
  const sub = await env.DB.prepare(
    'SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM subscription_orders WHERE order_id = ?1) OR EXISTS (SELECT 1 FROM subscriptions WHERE origin_order_id = ?1)',
  ).bind(o.id).first();
  if (sub) return 'This order can’t be reopened: it belongs to a subscription, which was paused or cancelled when the order closed.';
  if ((await exchangeLinks(env.DB, o.id)).replaces) return 'This order can’t be reopened: it was an exchange. Start the exchange again from the original order.';
  if (!btcpayReady(env)) return 'To reopen this order with a new invoice, connect a payment app in Settings → Payments.';
  if (o.btcpay_invoice_id && fromOtherConnection(env, await issuedInvoice(env.DB, o.btcpay_invoice_id))) {
    return `This order can’t be reopened: its invoice was created on a previous payment app connection. ${NEW_ORDER}`;
  }
  return null;
}

export async function reopenOrder(
  env: Env, o: OrderView, input: { author: string; address: ReopenAddress },
): Promise<{ ok: true; order: OrderView } | { ok: false; error: string }> {
  const lines = await getLines(env.DB, o.id);
  const blocked = await reopenBlocked(env, o, lines);
  if (blocked) return { ok: false, error: blocked };

  let pii: string | null = null;
  if (needsAddress(o, lines)) {
    const a = input.address;
    const locker = o.shipping_kind === 'locker';
    if (locker ? !a.locker : !a.address) return { ok: false, error: locker ? 'Enter the locker or parcel shop id.' : 'Enter the shipping address.' };
    ({ pii } = await sealOrderPii(o.id, {
      name: o.buyer_name, email: o.buyer_email, note: null, phone: a.phone || null,
      address: locker ? null : a.address, city: locker ? null : a.city || null, postalCode: locker ? null : a.postalCode || null,
      ...(locker ? { locker: a.locker } : {}),
    }));
  }

  const policy = expiryReleasePolicy();
  try {
    await reopenExpiredOrder(env.DB, o.id, { releaseAt: policy.release ? now() + Math.max(policy.graceMs, MIN_OPEN_MS) : null, pii });
  } catch (e) {
    if (!(e instanceof StockError)) throw e;
    return { ok: false, error: e.code === 'unavailable' ? `Not enough stock to reopen this order${e.slug ? ` (${e.slug})` : ''}. Nothing changed.` : e.message };
  }
  await addEvent(env.DB, o.id, 'system', `Order reopened by ${input.author} — stock reserved again${pii ? ', shipping details typed in again' : ''}`, input.author);
  return { ok: true, order: (await getOrder(env.DB, o.id))! };
}

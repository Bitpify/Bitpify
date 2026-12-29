// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What happens to a paid order: parcels, ready for pickup, out for delivery, delivered, cancelled. The admin (routes/admin/orders.tsx)
 * and the admin API (routes/adminApi.ts) both come through here, so a program can do nothing that staff would be refused.
 */
import { awaitsBalance, BALANCE_FIRST, owes } from '../core/deposits';
import { isLocal } from '../core/localDelivery';
import { addShipment, planParcel, shippedQuantities } from '../core/shipments';
import type { Env, OrderLine, OrderView, Settings } from '../types';
import { stopBalance } from './balances';
import { carrierName } from './carrierChoice';
import { orderShippedEmail, outForDeliveryEmail, pickupReadyEmail, sendMail } from './mail';
import { pendingChange } from './orderEdits';
import { addEvent, closeOrder, getLines, getOrder, orderLink, updateMeta } from './orders';
import { labelOpen } from './parcels/labels';
import { pickupFor } from './pickup';
import { hasLiveTracking, refreshTracking } from './tracking';
import { now } from './util';
import { emitWebhook } from './webhooks';

type Ctx = { waitUntil(p: Promise<unknown>): void } | null;
type How = { notify: boolean; by: string; ctx?: Ctx };
export type Refused = { ok: false; error: string };
const no = (error: string): Refused => ({ ok: false, error });

export const CHANGE_WAITS = 'A change to this order is waiting for payment. Cancel it first, or wait until it is paid.';
const LABEL_OPEN = 'A label for this order is unfinished. Finish or close it first.';

/** The lines a parcel can hold: the physical ones, or every line when none is physical. */
export const physicalLines = (lines: OrderLine[]) => (lines.some((l) => !l.digital) ? lines.filter((l) => !l.digital) : lines);

/** Why a paid order can't leave yet. */
async function held(env: Env, o: OrderView): Promise<string | null> {
  if (awaitsBalance(o)) return BALANCE_FIRST;
  if (await pendingChange(env.DB, o.id)) return CHANGE_WAITS;
  return (await labelOpen(env.DB, o.id)) ? LABEL_OPEN : null;
}

/** `items` maps a line's key to the quantity in this parcel; null puts in everything that is left. `once`: see addShipment. */
export async function shipParcel(env: Env, s: Settings, o: OrderView, p: How & { carrier: string; tracking: string; items: Record<string, number> | null; once?: boolean }): Promise<{ ok: true; id: number; completes: boolean; count: number } | Refused> {
  const db = env.DB;
  if (!p.tracking) return no('Enter a tracking number.');
  if (o.status !== 'paid') return no('Only paid orders can be shipped.');
  if (o.shipping_kind === 'pickup') return no('A pickup order is not shipped: use Ready for pickup.');
  const why = await held(env, o);
  if (why) return no(why);
  const lines = physicalLines(await getLines(db, o.id));
  const plan = planParcel(lines, await shippedQuantities(db, o.id), p.items);
  if (!plan.ok) return plan;
  const saved = await addShipment(db, { orderId: o.id, carrier: p.carrier, tracking: p.tracking, at: now(), by: p.by, parcel: plan.parcel, slugs: lines.map((l) => l.slug), once: p.once });
  if (!saved) return no(p.once ? 'This tracking number is on the order already, or the order changed meanwhile. Read it again.' : 'The order changed meanwhile. Look at it again.');
  const count = plan.parcel.reduce((a, x) => a + x.quantity, 0);
  const what = saved.completes && !p.items ? '' : ` (${count} item${count === 1 ? '' : 's'})`;
  await addEvent(db, o.id, 'fulfillment', `${saved.completes ? 'Shipped' : 'Part shipped'} with ${carrierName(s, p.carrier)} · ${p.tracking}${what}`, p.by);
  // The order's own tracking fields follow the last parcel.
  if (saved.completes) await updateMeta(db, o.id, { tracking_carrier: p.carrier, tracking_number: p.tracking, tracking_status: '', tracking_code: '', tracking_checked_at: null, shipped_at: now(), delivered_at: null });
  const after = (await getOrder(db, o.id))!;
  if (p.notify && !after.pii_erased_at) {
    const m = await sendMail(env, { to: after.buyer_email, ...orderShippedEmail(s, { ...after, tracking_carrier: p.carrier, tracking_number: p.tracking }, await orderLink(env, o.id), saved.completes ? undefined : 'part') });
    await addEvent(db, o.id, 'email', m.ok ? 'Shipping email sent to the buyer' : `Shipping email failed: ${m.error}`);
  }
  if (saved.completes) {
    await emitWebhook(env, 'order.shipped', o.id, { ctx: p.ctx });
    if (hasLiveTracking(p.carrier)) p.ctx?.waitUntil(refreshTracking(env, [after]));
  }
  return { ok: true, id: saved.id, completes: saved.completes, count };
}

/** The "shipped" state without tracking: ready to collect, or on its way with the shop's own delivery. */
async function hand(env: Env, o: OrderView, p: How, refused: string, event: string, mail: (after: OrderView) => Promise<[Parameters<typeof sendMail>[1] | null, string]>): Promise<{ ok: true } | Refused> {
  const db = env.DB, why = await held(env, o);
  if (why) return no(why);
  const res = await db.prepare("UPDATE orders SET status = 'shipped', updated_at = ? WHERE id = ? AND status = 'paid'").bind(new Date().toISOString(), o.id).run();
  if (!res.meta.changes) return no(refused);
  await updateMeta(db, o.id, { shipped_at: now(), delivered_at: null });
  await addEvent(db, o.id, 'fulfillment', event, p.by);
  const after = (await getOrder(db, o.id))!;
  if (p.notify && !after.pii_erased_at) {
    const [message, name] = await mail(after);
    if (message) {
      const m = await sendMail(env, message);
      await addEvent(db, o.id, 'email', m.ok ? `${name} email sent to the buyer` : `${name} email failed: ${m.error}`);
    }
  }
  await emitWebhook(env, 'order.shipped', o.id, { ctx: p.ctx });
  return { ok: true };
}

/** A paid pickup order is ready to collect (lib/orders.ts fulfillmentBadge). */
export async function readyForPickup(env: Env, s: Settings, o: OrderView, p: How): Promise<{ ok: true } | Refused> {
  const refused = 'Only a paid pickup order can be made ready for pickup.';
  if (o.shipping_kind !== 'pickup' || o.status !== 'paid') return no(refused);
  return hand(env, o, p, refused, 'Ready for pickup', async (after) => {
    const at = await pickupFor(env.DB, after);
    return [at && { to: after.buyer_email, ...pickupReadyEmail(s, after, at, await orderLink(env, o.id)) }, 'Ready-for-pickup'];
  });
}

export async function outForDelivery(env: Env, s: Settings, o: OrderView, p: How): Promise<{ ok: true } | Refused> {
  const refused = 'Only a paid order with local delivery can go out for delivery.';
  if (!isLocal(o) || o.status !== 'paid') return no(refused);
  return hand(env, o, p, refused, 'Out for delivery', async (after) => [{ to: after.buyer_email, ...outForDeliveryEmail(s, after, await orderLink(env, o.id)) }, 'Out-for-delivery']);
}

export async function markDelivered(env: Env, o: OrderView, by: string): Promise<{ ok: true } | Refused> {
  if (o.status !== 'shipped') return no('Only an order that is on its way, or ready for pickup, can be delivered.');
  if (o.delivered_at) return { ok: true };
  // The first time counts, also when two say it at once; and not once the order moved on.
  await env.DB.prepare('INSERT OR IGNORE INTO cms_order_meta (order_id, source, updated_at) VALUES (?1, ?2, ?3)').bind(o.id, 'web', now()).run();
  const res = await env.DB.prepare("UPDATE cms_order_meta SET delivered_at = ?2, updated_at = ?2 WHERE order_id = ?1 AND delivered_at IS NULL AND EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND status = 'shipped')").bind(o.id, now()).run();
  if (!res.meta.changes) return (await getOrder(env.DB, o.id))?.delivered_at ? { ok: true } : no('The order changed meanwhile. Look at it again.');
  await addEvent(env.DB, o.id, 'fulfillment', o.shipping_kind === 'pickup' ? 'Picked up' : 'Marked as delivered', by);
  return { ok: true };
}

/** Cancels, or marks an unpaid order as expired. Nothing is refunded: that stays with the owner. */
export async function cancelOrder(env: Env, s: Settings, o: OrderView, p: { to: 'cancelled' | 'expired'; restock: boolean; by: string }): Promise<{ ok: true } | Refused> {
  if (o.status === 'paid' && await pendingChange(env.DB, o.id)) return no(CHANGE_WAITS);
  if (owes(o)) {
    // Its open invoice must not stay payable.
    const stopped = await stopBalance(env, s, o);
    if (!stopped.ok) return stopped;
  }
  return (await closeOrder(env, o, p.to, p.restock, p.by)) ? { ok: true } : no('Nothing changed — the order moved on meanwhile.');
}

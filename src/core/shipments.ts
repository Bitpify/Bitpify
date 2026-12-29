// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Partial fulfilment. An order's lines can ship in several parcels; this file
 * is the arithmetic (pure, tested on its own) and the few queries around it.
 */
export type ShipLine = { slug: string; quantity: number };
export type Parcel = { slug: string; quantity: number };

/** What is still to ship per line: ordered minus already shipped. */
export function remaining(lines: ShipLine[], shipped: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) out[l.slug] = Math.max(0, l.quantity - (shipped[l.slug] ?? 0));
  return out;
}

export type Plan = { ok: true; parcel: Parcel[]; completes: boolean } | { ok: false; error: string };

/**
 * `want` maps a line's slug to the quantity put in this parcel, or is null to
 * ship everything that is left. The parcel must hold at least one item and
 * never more than what is left on a line.
 */
export function planParcel(lines: ShipLine[], shipped: Record<string, number>, want: Record<string, number> | null): Plan {
  const left = remaining(lines, shipped);
  const parcel: Parcel[] = [];
  for (const l of lines) {
    const q = want ? (want[l.slug] ?? 0) : left[l.slug];
    if (!Number.isInteger(q) || q < 0) return { ok: false, error: 'Quantities are whole numbers, 0 or more.' };
    if (q > left[l.slug]) return { ok: false, error: `Only ${left[l.slug]} left to ship on ${l.slug}.` };
    if (q > 0) parcel.push({ slug: l.slug, quantity: q });
  }
  if (!parcel.length) return { ok: false, error: 'Put at least one item in the parcel.' };
  const completes = lines.every((l) => left[l.slug] - (parcel.find((p) => p.slug === l.slug)?.quantity ?? 0) === 0);
  return { ok: true, parcel, completes };
}

export type ShipmentRow = { id: number; carrier: string; tracking_number: string; shipped_at: number; items: Parcel[] };

export async function shippedQuantities(db: D1Database, orderId: string): Promise<Record<string, number>> {
  const { results } = await db.prepare(
    'SELECT i.slug, SUM(i.quantity) AS n FROM order_shipment_items i JOIN order_shipments s ON s.id = i.shipment_id WHERE s.order_id = ?1 GROUP BY i.slug',
  ).bind(orderId).all<{ slug: string; n: number }>();
  return Object.fromEntries((results ?? []).map((r) => [r.slug, r.n]));
}

export async function listShipments(db: D1Database, orderId: string): Promise<ShipmentRow[]> {
  const [{ results: ships }, { results: items }] = await db.batch<any>([
    db.prepare('SELECT id, carrier, tracking_number, shipped_at FROM order_shipments WHERE order_id = ?1 ORDER BY id').bind(orderId),
    db.prepare('SELECT i.shipment_id, i.slug, i.quantity FROM order_shipment_items i JOIN order_shipments s ON s.id = i.shipment_id WHERE s.order_id = ?1').bind(orderId),
  ]);
  return (ships ?? []).map((s: any) => ({ ...s, items: (items ?? []).filter((i: any) => i.shipment_id === s.id).map((i: any) => ({ slug: i.slug, quantity: i.quantity })) }));
}

/**
 * Records a parcel of a paid order, in one batch, and marks the order shipped when nothing is left. Two at once can't put more
 * in parcels than was ordered: the later one is refused, and null comes back. `slugs` are the lines that ship at all; with
 * `once`, a tracking number the order has already is refused too, so a program can safely send the same parcel again.
 */
export async function addShipment(db: D1Database, o: { orderId: string; carrier: string; tracking: string; at: number; by: string; parcel: Parcel[]; slugs?: string[]; once?: boolean }): Promise<{ id: number; completes: boolean } | null> {
  const mine = '(SELECT MAX(id) FROM order_shipments WHERE order_id = ?1)', stop = (when: string) => `INSERT INTO api_write_guard (sentinel) SELECT 1 WHERE ${when}`;
  const shipped = '(SELECT COALESCE(SUM(i.quantity), 0) FROM order_shipment_items i JOIN order_shipments s ON s.id = i.shipment_id WHERE s.order_id = l.order_id AND i.slug = l.slug)';
  try {
    const res = await db.batch<any>([
      db.prepare(`INSERT INTO order_shipments (order_id, carrier, tracking_number, shipped_at, created_by) SELECT ?1, ?2, ?3, ?4, ?5
        WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND status = 'paid')${o.once ? ' AND NOT EXISTS (SELECT 1 FROM order_shipments WHERE order_id = ?1 AND tracking_number = ?3)' : ''} RETURNING id`)
        .bind(o.orderId, o.carrier, o.tracking, o.at, o.by),
      db.prepare(stop('changes() <> 1')),
      ...o.parcel.map((p) => db.prepare(`INSERT INTO order_shipment_items (shipment_id, slug, quantity) VALUES (${mine}, ?2, ?3)`).bind(o.orderId, p.slug, p.quantity)),
      db.prepare(stop(`EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = ?1 AND l.slug IN (SELECT value FROM json_each(?2)) AND ${shipped} > l.quantity)`)).bind(o.orderId, JSON.stringify(o.parcel.map((p) => p.slug))),
      db.prepare(`UPDATE orders SET status = 'shipped', updated_at = ?2 WHERE id = ?1 AND status = 'paid'
        AND NOT EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = ?1 AND l.slug IN (SELECT value FROM json_each(?3)) AND ${shipped} < l.quantity)`)
        .bind(o.orderId, new Date(o.at).toISOString(), JSON.stringify(o.slugs ?? o.parcel.map((p) => p.slug))),
    ]);
    return { id: Number(res[0]!.results[0].id), completes: res[res.length - 1]!.meta.changes === 1 };
  } catch (e) {
    if (String(e instanceof Error ? e.message : e).includes('sentinel = 0')) return null;
    throw e;
  }
}

export async function clearShipments(db: D1Database, orderId: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM order_shipment_items WHERE shipment_id IN (SELECT id FROM order_shipments WHERE order_id = ?1)').bind(orderId),
    db.prepare('DELETE FROM order_shipments WHERE order_id = ?1').bind(orderId),
  ]);
}

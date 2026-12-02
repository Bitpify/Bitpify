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

/** Records a parcel in one batch. Returns its id. */
export async function addShipment(db: D1Database, o: { orderId: string; carrier: string; tracking: string; at: number; by: string; parcel: Parcel[] }): Promise<number> {
  const res = await db.prepare('INSERT INTO order_shipments (order_id, carrier, tracking_number, shipped_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(o.orderId, o.carrier, o.tracking, o.at, o.by).run();
  const id = Number(res.meta.last_row_id);
  await db.batch(o.parcel.map((p) => db.prepare('INSERT INTO order_shipment_items (shipment_id, slug, quantity) VALUES (?1, ?2, ?3)').bind(id, p.slug, p.quantity)));
  return id;
}

export async function clearShipments(db: D1Database, orderId: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM order_shipment_items WHERE shipment_id IN (SELECT id FROM order_shipments WHERE order_id = ?1)').bind(orderId),
    db.prepare('DELETE FROM order_shipments WHERE order_id = ?1').bind(orderId),
  ]);
}

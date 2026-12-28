// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Places that hold stock (migrations/0073). A shop that has set up none works as it always did: `stock.qty` is its one
 * count. With locations, `stock_levels` holds the split, and `stock.qty` stays what the online store can sell: the sum
 * at active locations that sell online. Database triggers keep the two in step whichever one is written, so everything
 * that reads or writes `stock.qty` works unchanged.
 *
 * An order takes its units only from locations that can ship to the buyer, from one that holds all of it when there is
 * one, else from the first locations first. What it took from where is in `order_stock`; units given back return there.
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { countryCode } from './countries.ts';

export type StockLocation = {
  id: number;
  name: string;
  /** ISO code of the country it is in, or null. */
  country: string | null;
  active: boolean;
  /** Whether its stock can be sold in the online store. Point of sale sells from any active location. */
  online: boolean;
  /** ISO codes of the countries it ships to. Empty: everywhere. */
  shipsTo: string[];
};

type Row = { id: number; name: string; country: string | null; ships_to: string; active: number; online: number };

/** Every location, in the order the shop uses them. Empty: the shop keeps one count per item. */
export async function loadLocations(db: D1Database): Promise<StockLocation[]> {
  const { results } = await db.prepare('SELECT id, name, country, ships_to, active, online FROM stock_locations ORDER BY position, id').all<Row>();
  return (results ?? []).map((r) => ({
    id: r.id, name: r.name, country: r.country, active: r.active === 1, online: r.online === 1, shipsTo: r.ships_to ? r.ships_to.split(',') : [],
  }));
}

/** SQL: whether the shop has locations. */
const HAS_LOCATIONS = 'EXISTS (SELECT 1 FROM stock_locations)';

/** SQL: units of an item an order (already written) can take now. `order` and `slug` are SQL expressions. */
export const availableSql = (order: string, slug: string) => `(CASE WHEN ${HAS_LOCATIONS}
    THEN COALESCE((SELECT SUM(src.qty) FROM order_sources src WHERE src.order_id = ${order} AND src.slug = ${slug}), 0)
    ELSE COALESCE((SELECT src.qty FROM stock src WHERE src.slug = ${slug}), 0) END)`;

/** SQL: some location can ship to the order's buyer (or the shop has no locations). */
export const reachesSql = (order: string) => `(NOT ${HAS_LOCATIONS} OR EXISTS (SELECT 1 FROM order_locations src WHERE src.order_id = ${order} AND src.reaches))`;

/**
 * Says whose units the next statements of this batch move, so what they take is recorded for the order and what they
 * give back returns to where it came from. Always followed, in the same batch, by `orderDone`. Changes changes(): it
 * goes before a statement whose changes() is read, never between the two. Does nothing in a shop without locations.
 *
 * `whole`: the order's lines are written and about to be taken, so a location that holds all of them comes first (a
 * digital item ships from nowhere and doesn't count). Otherwise the location that already holds most of the order does.
 */
export function forOrder(db: D1Database, orderId: string, whole = false): D1PreparedStatement {
  const prefer = whole
    ? `(SELECT x.location_id FROM order_locations x WHERE x.order_id = ?1 AND x.reaches AND NOT EXISTS (
         SELECT 1 FROM (SELECT v.slug, SUM(v.units) - COALESCE((SELECT l.backorder_owed FROM order_lines l WHERE l.order_id = ?1 AND l.slug = v.slug), 0) AS units
                          FROM order_line_stock v JOIN products p ON p.slug = substr(v.slug, 1, instr(v.slug || ':', ':') - 1)
                         WHERE v.order_id = ?1 AND p.kind <> 'digital' GROUP BY v.slug) need
          WHERE need.units > COALESCE((SELECT qty FROM stock_levels h WHERE h.slug = need.slug AND h.location_id = x.location_id), 0))
        ORDER BY x.position, x.location_id LIMIT 1)`
    : '(SELECT location_id FROM order_stock WHERE order_id = ?1 GROUP BY location_id ORDER BY SUM(qty) DESC, location_id LIMIT 1)';
  return db.prepare(`INSERT OR REPLACE INTO stock_order (id, order_id, prefer) SELECT 1, ?1, ${prefer} WHERE ${HAS_LOCATIONS}`).bind(orderId);
}

export const orderDone = (db: D1Database): D1PreparedStatement => db.prepare('DELETE FROM stock_order');

/**
 * Takes units from one location for an order sold there (orders.stock_location_id), whether or not it sells online.
 * Aborts with out_of_stock like any short stock, also when the location was closed.
 */
export function takeAt(db: D1Database, orderId: string, slug: string, units: number, locationId: number): D1PreparedStatement[] {
  return [
    db.prepare('INSERT INTO stock_write_guard (sentinel, slug) SELECT 1, ?2 WHERE NOT EXISTS (SELECT 1 FROM stock_locations WHERE id = ?1 AND active = 1)').bind(locationId, slug),
    db.prepare('INSERT INTO stock_moves (order_id, slug, location_id, units) SELECT ?1, ?2, ?3, ?4 WHERE ?4 < 0').bind(orderId, slug, locationId, -units),
  ];
}

/** The one location an order is sold from, or null. */
export async function orderLocation(db: D1Database, orderId: string): Promise<number | null> {
  return (await db.prepare('SELECT stock_location_id AS id FROM orders WHERE id = ?1').bind(orderId).first<{ id: number | null }>())?.id ?? null;
}

/**
 * What a buyer in this country can be sold now, by stock key, or null in a shop without locations. For explaining a
 * refusal: the reservation itself is decided in the database (order_sources).
 */
export async function stockForCountry(db: D1Database, country: string, pickup = false): Promise<Record<string, number> | null> {
  if (!(await db.prepare('SELECT 1 AS x FROM stock_locations LIMIT 1').first())) return null;
  const { results } = await db.prepare(
    `SELECT v.slug, SUM(v.qty) AS qty FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id
      WHERE l.active = 1 AND l.online = 1 AND (?2 = 1 OR l.ships_to = '' OR instr(',' || l.ships_to || ',', ',' || ?1 || ',') > 0
        OR EXISTS (SELECT 1 FROM products p WHERE p.slug = substr(v.slug, 1, instr(v.slug || ':', ':') - 1) AND p.kind = 'digital'))
      GROUP BY v.slug`,
  ).bind(countryCode(country) ?? '?', pickup ? 1 : 0).all<{ slug: string; qty: number }>();
  return Object.fromEntries((results ?? []).map((r) => [r.slug, r.qty]));
}

/**
 * For explaining why an order couldn't take its units: by stock key, all that active online locations hold (`all`) and
 * what of it can ship to the buyer (`near`). What the order holds itself counts, as an edit gives that back first.
 */
export async function stockAroundOrder(db: D1Database, orderId: string): Promise<Map<string, { all: number; near: number }>> {
  const { results } = await db.prepare(
    `SELECT v.slug, SUM(v.qty) AS total, SUM(CASE WHEN x.reaches OR EXISTS (SELECT 1 FROM products p
              WHERE p.slug = substr(v.slug, 1, instr(v.slug || ':', ':') - 1) AND p.kind = 'digital') THEN v.qty ELSE 0 END) AS near
       FROM (SELECT slug, location_id, qty FROM stock_levels UNION ALL SELECT slug, location_id, qty FROM order_stock WHERE order_id = ?1) v
       JOIN order_locations x ON x.order_id = ?1 AND x.location_id = v.location_id
      GROUP BY v.slug`,
  ).bind(orderId).all<{ slug: string; total: number; near: number }>();
  return new Map((results ?? []).map((r) => [r.slug, { all: r.total, near: r.near }]));
}

/** Staff's view of what is left of an item for an order. `near` is null in a shop without locations. */
export function leftText(all: number, near: number | null): string {
  if (near === null || all <= near) return `${near ?? all} more in stock`;
  return `${near} more for this buyer, ${all - near} elsewhere`;
}

export type OrderStockAt = { slug: string; locationId: number; name: string; qty: number };

/** Where the units an order holds were taken from. Empty for one placed before the first location. */
export async function orderStockAt(db: D1Database, orderId: string): Promise<OrderStockAt[]> {
  const { results } = await db.prepare(
    `SELECT t.slug, t.location_id AS locationId, l.name, SUM(t.qty) AS qty FROM order_stock t JOIN stock_locations l ON l.id = t.location_id
      WHERE t.order_id = ?1 GROUP BY t.slug, t.location_id ORDER BY t.slug, l.position, l.id`,
  ).bind(orderId).all<OrderStockAt>();
  return results ?? [];
}

/** "Kyiv × 2, Warsaw × 1" for an order line, or null. The items of a bundle are named; an item on two lines is counted for the whole order. */
export function lineStockText(line: { slug: string; components?: readonly { slug: string; name: string }[] }, at: readonly OrderStockAt[]): string | null {
  const from = (slug: string) => at.filter((x) => x.slug === slug).map((x) => `${x.name} × ${x.qty}`).join(', ');
  if (!line.components?.length) return from(line.slug) || null;
  return line.components.map((c) => ({ name: c.name, from: from(c.slug) })).filter((c) => c.from).map((c) => `${c.name}: ${c.from}`).join('; ') || null;
}

/** Units per location, by stock key. A location that never held an item has no entry (0). */
export async function readLevels(db: D1Database): Promise<Record<string, Record<number, number>>> {
  const { results } = await db.prepare('SELECT slug, location_id, qty FROM stock_levels').all<{ slug: string; location_id: number; qty: number }>();
  const out: Record<string, Record<number, number>> = {};
  for (const r of results ?? []) (out[r.slug] ??= {})[r.location_id] = r.qty;
  return out;
}

/** Empties an item everywhere, for one that stops being sold as itself. */
export const clearLevels = (db: D1Database, slug: string): D1PreparedStatement =>
  db.prepare('UPDATE stock_levels SET qty = 0 WHERE slug = ?1 AND qty > 0').bind(slug);

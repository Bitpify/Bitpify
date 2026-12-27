// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Backorders (migrations/0069). An item with a ship date (stock.backorder_date) keeps selling once its stock is used
 * up, until that date has passed. Stock never goes below 0: a line records the units it could not take from stock
 * (order_lines.backorder_qty, and backorder_owed for those still not taken), and new stock is set aside for the lines
 * that wait (lib/backorders.ts). Only shipped items: a digital product or gift card never backorders.
 */
import { countedReturnSql } from './exchange.ts';
import { availableSql } from './locations.ts';

/** Which products can be backordered: shipped ones with stock of their own. Never a digital product, gift card or bundle. */
export const canBackorder = (p: { kind?: string; bundle?: unknown }) => p.kind === 'physical' && !p.bundle;

/** Today (UTC) as the ship date is written. A date before this is over: the item sells from stock only again. */
export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/** A real calendar date written YYYY-MM-DD. */
export function isShipDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** The ship date for people, in an Intl locale. */
export const formatShipDate = (date: string, locale: string) =>
  isShipDate(date) ? new Date(`${date}T00:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : date;

/** SQL: units of the order line `l` already in a parcel. */
export const shippedSql = (l: string) => `COALESCE((SELECT SUM(si.quantity) FROM order_shipment_items si JOIN order_shipments sh ON sh.id = si.shipment_id
    WHERE sh.order_id = ${l}.order_id AND si.slug = ${l}.slug), 0)`;

/**
 * SQL: units that still wait for stock, from a line's quantity, owed units, shipped units and returned units. What
 * left in a parcel is not waiting. A return takes shipped units first; what it returns beyond those was never sent,
 * and cancels waiting units before units held from stock.
 */
export const waitingOf = (quantity: string, owed: string, shipped: string, returned: string) =>
  `MAX(0, MIN(${owed}, ${quantity} - ${shipped}) - MAX(0, ${returned} - ${shipped}))`;

/** SQL: units of the order line `l` that still wait for stock. */
export const waitingSql = (l: string) => waitingOf(`${l}.quantity`, `${l}.backorder_owed`, shippedSql(l), returnedSql(l));

/** SQL: units of the order line `l` recorded as returned. */
export const returnedSql = (l: string) => `COALESCE((SELECT SUM(json_extract(j.value, '$.quantity')) FROM order_returns r, json_each(r.lines) j
    WHERE r.order_id = ${l}.order_id AND json_extract(j.value, '$.slug') = ${l}.slug AND ${countedReturnSql('r')}), 0)`;

/** Every ship date set on a key, past ones included (admin and CSV). Bundles, digital products and gift cards have none: they are never backordered. */
export async function readBackorderDates(db: D1Database): Promise<Record<string, string>> {
  const { results } = await db.prepare(`SELECT slug, backorder_date AS d FROM stock WHERE backorder_date IS NOT NULL
    AND slug NOT IN (SELECT bundle_slug FROM bundle_items)
    AND EXISTS (SELECT 1 FROM products p WHERE p.slug = substr(stock.slug, 1, instr(stock.slug || ':', ':') - 1) AND p.kind = 'physical')`).all<{ slug: string; d: string }>();
  return Object.fromEntries((results ?? []).map((r) => [r.slug, r.d]));
}

/**
 * Sets free stock aside for the lines that wait for it: paid orders first, then unpaid ones, oldest first. One
 * statement, so it goes last in every batch that puts stock back or adds it: no checkout can take those units first.
 * backorder_fills (migrations/0069) moves the units and notes it on the order. Returns one row per line filled.
 *
 * `free` is what the line's order may take: with several locations (migrations/0073), only units that can reach its
 * buyer. `ahead` counts every unit the lines before it could take, wherever they are, so a fill is never too large; what
 * that leaves over is filled by the next run.
 */
export const fillStatement = (db: D1Database, at = Date.now()) => db.prepare(
  `INSERT INTO backorder_fills (order_id, slug, quantity, created_at)
   SELECT order_id, slug, MIN(waiting, free - ahead), ?1 FROM (
     SELECT w.order_id, w.slug, w.waiting, w.free,
            SUM(MIN(w.waiting, w.free)) OVER (PARTITION BY w.slug ORDER BY w.paid DESC, w.created_at, w.order_id ROWS UNBOUNDED PRECEDING) - MIN(w.waiting, w.free) AS ahead
       FROM (SELECT l.order_id, l.slug, o.status = 'paid' AS paid, o.created_at, ${waitingSql('l')} AS waiting, ${availableSql('l.order_id', 'l.slug')} AS free
               FROM order_lines l JOIN orders o ON o.id = l.order_id
              WHERE l.backorder_owed > 0 AND o.status IN ('reserved', 'awaiting_payment', 'paid')) w
      WHERE w.waiting > 0 AND w.free > 0)
    WHERE free > ahead
   RETURNING slug, quantity`,
).bind(at);

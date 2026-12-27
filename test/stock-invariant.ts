// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";

type Db = { prepare(sql: string): { all<T>(): Promise<{ results: T[] }> } };

/**
 * What must hold in a shop with stock locations after any operation (migrations/0073):
 * - stock.qty is the sum of the levels at active locations that sell online, for every item;
 * - no order is left named in stock_order;
 * - what each order is recorded to hold is exactly what its lines took: nothing once it was cancelled or expired, and
 *   never more than its lines when units were returned;
 * - no unit was lost or made: `total` counts every unit at a location plus every unit an order holds.
 * For shops whose orders were all placed after the first location.
 */
export async function checkStock(db: Db, label = ""): Promise<{ total: number }> {
  const all = async <T>(sql: string) => (await db.prepare(sql).all<T>()).results;
  assert.deepEqual(await all(
    `SELECT s.slug, s.qty, COALESCE((SELECT SUM(v.qty) FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = s.slug AND l.active = 1 AND l.online = 1), 0) AS levels
       FROM stock s WHERE s.qty <> levels`), [], `${label}: stock.qty is the sum of the online levels`);
  assert.deepEqual(await all("SELECT * FROM stock_order"), [], `${label}: no order left named`);
  assert.deepEqual(await all(
    `SELECT o.id, o.status, u.slug, u.units, COALESCE((SELECT SUM(t.qty) FROM order_stock t WHERE t.order_id = o.id AND t.slug = u.slug), 0) AS held,
            EXISTS (SELECT 1 FROM order_returns r WHERE r.order_id = o.id AND r.restocked = 1) AS returned
       FROM orders o JOIN (
         SELECT order_id, slug, SUM(n) AS units FROM (
           SELECT v.order_id, v.slug, v.units - COALESCE((SELECT l.backorder_owed FROM order_lines l WHERE l.order_id = v.order_id AND l.slug = v.line_slug AND v.slug = v.line_slug), 0) AS n FROM order_line_stock v
           UNION ALL SELECT e.order_id, json_extract(j.value, '$.slug'), json_extract(j.value, '$.quantity') FROM order_edits e, json_each(e.held) j WHERE e.status = 'pending')
         GROUP BY order_id, slug) u ON u.order_id = o.id
      WHERE CASE WHEN o.status IN ('cancelled', 'expired') THEN held <> 0 WHEN returned THEN held > u.units ELSE held <> u.units END`), [], `${label}: orders hold what their lines took`);
  const [{ n }] = await all<{ n: number }>("SELECT (SELECT COALESCE(SUM(qty), 0) FROM stock_levels) + (SELECT COALESCE(SUM(qty), 0) FROM order_stock) AS n");
  return { total: n };
}

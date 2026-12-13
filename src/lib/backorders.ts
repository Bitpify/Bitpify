// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * New stock goes to the backorders that wait for it (core/backorders.ts): paid orders first, then unpaid ones, oldest
 * first. Run after staff add stock and by the every-minute job (cancellations and returns free stock too). Each line
 * is one statement that the database applies whole (backorder_fills, migrations/0069), so runs at the same time, or
 * a checkout in between, can't take a unit twice or push stock below 0.
 */
import { waitingSql } from '../core/backorders';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import { addEvent } from './orders';

const OPEN = "o.status IN ('reserved', 'awaiting_payment', 'paid')";

/** Units set aside now. */
export async function fillBackorders(db: D1Database, limit = 100): Promise<number> {
  const { results } = await db.prepare(
    `SELECT l.order_id, l.slug FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN stock s ON s.slug = l.slug
      WHERE l.backorder_owed > 0 AND s.qty > 0 AND ${OPEN} AND ${waitingSql('l')} > 0
      ORDER BY o.status <> 'paid', o.created_at, o.id LIMIT ?1`,
  ).bind(limit).all<{ order_id: string; slug: string }>();
  if (!results?.length) return 0;
  const at = Date.now();
  const done = await db.batch<{ quantity: number }>([
    ...results.map((r) => db.prepare(
      `INSERT INTO backorder_fills (order_id, slug, quantity, created_at)
       SELECT l.order_id, l.slug, MIN(s.qty, ${waitingSql('l')}), ?3
         FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN stock s ON s.slug = l.slug
        WHERE l.order_id = ?1 AND l.slug = ?2 AND ${OPEN} AND MIN(s.qty, ${waitingSql('l')}) > 0
       RETURNING quantity`,
    ).bind(r.order_id, r.slug, at)),
    htmlCacheBump(db),
  ]);
  let units = 0;
  for (let i = 0; i < results.length; i++) {
    const n = done[i]?.results?.[0]?.quantity ?? 0;
    if (!n) continue;
    units += n;
    await addEvent(db, results[i].order_id, 'system', `${n} backordered unit${n === 1 ? '' : 's'} of ${results[i].slug} now set aside from stock`);
  }
  return units;
}

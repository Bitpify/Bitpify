// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The every-minute catch-up for waiting backorders. Cancel, expiry, returns and stock edits fill them in their own
 * batch (core/backorders.ts fillStatement); this covers what frees a claim without moving stock, such as undoing a
 * shipment.
 */
import { fillStatement, waitingSql } from '../core/backorders';
import { availableSql } from '../core/locations';
import { htmlCacheBump } from '../core/htmlCacheVersion';

/** Units set aside now. */
export async function fillBackorders(db: D1Database): Promise<number> {
  // Most runs have nothing to do: then nothing is written, and cached pages stay. Same lines as fillStatement: a
  // closed order keeps its backorder_owed as a record and must not count.
  const any = await db.prepare(`SELECT 1 AS x FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN stock s ON s.slug = l.slug
    WHERE l.backorder_owed > 0 AND o.status IN ('reserved', 'awaiting_payment', 'paid') AND s.qty > 0 AND ${waitingSql('l')} > 0
      AND ${availableSql('l.order_id', 'l.slug')} > 0 LIMIT 1`).first();
  if (!any) return 0;
  const [done] = await db.batch<{ quantity: number }>([fillStatement(db), htmlCacheBump(db)]);
  return (done.results ?? []).reduce((n, r) => n + r.quantity, 0);
}

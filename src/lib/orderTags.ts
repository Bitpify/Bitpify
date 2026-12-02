// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { MAX_TAGS_PER_ORDER } from '../core/orderTags';

/** Adds tags to orders, skipping ones an order already has and never going over the per-order limit. Returns how many were added. */
export async function addOrderTags(db: D1Database, orderIds: string[], tags: string[]): Promise<number> {
  if (!orderIds.length || !tags.length) return 0;
  let added = 0;
  for (const id of orderIds) {
    const have = new Set((await db.prepare('SELECT tag FROM order_tags WHERE order_id = ?1').bind(id).all<{ tag: string }>()).results.map((r) => r.tag));
    const fresh = tags.filter((t) => !have.has(t)).slice(0, Math.max(0, MAX_TAGS_PER_ORDER - have.size));
    if (!fresh.length) continue;
    const res = await db.batch(fresh.map((t) => db.prepare('INSERT OR IGNORE INTO order_tags (order_id, tag) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?1)').bind(id, t)));
    added += res.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
  }
  return added;
}

export async function removeOrderTags(db: D1Database, orderIds: string[], tags: string[]): Promise<number> {
  if (!orderIds.length || !tags.length) return 0;
  const res = await db.batch(orderIds.flatMap((id) => tags.map((t) => db.prepare('DELETE FROM order_tags WHERE order_id = ?1 AND tag = ?2').bind(id, t))));
  return res.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
}

export async function orderTagsOf(db: D1Database, id: string): Promise<string[]> {
  return (await db.prepare('SELECT tag FROM order_tags WHERE order_id = ?1 ORDER BY tag').bind(id).all<{ tag: string }>()).results.map((r) => r.tag);
}

/** Every tag in use, for the filter. */
export async function allOrderTags(db: D1Database): Promise<string[]> {
  return (await db.prepare('SELECT DISTINCT tag FROM order_tags ORDER BY tag LIMIT 200').all<{ tag: string }>()).results.map((r) => r.tag);
}

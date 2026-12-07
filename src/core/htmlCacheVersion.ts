// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The version part of the storefront HTML cache key (lib/htmlCache.ts, docs/html-caching.md).
 *
 * A row in cms_settings, read with the other settings on every request. Anything that changes what a public page
 * shows writes a new random value, so every page cached before it is never looked up again. Admin changes bump it
 * once per request (routes/admin/index.tsx); stock moves made outside the admin (orders placed, cancelled, expired,
 * returned) bump it in the same D1 batch as the stock change (core/stock.ts, lib/orders.ts).
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';

export const HTML_CACHE_VERSION_KEY = 'html_cache_version';

/** A new random value, never a counter: a reset row cannot bring an old key back. */
export const HTML_CACHE_BUMP_SQL = `INSERT INTO cms_settings(key, value) VALUES ('${HTML_CACHE_VERSION_KEY}', lower(hex(randomblob(8))))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`;

/** For a db.batch: append it last, after any statement that reads changes(). */
export const htmlCacheBump = (db: D1Database): D1PreparedStatement => db.prepare(HTML_CACHE_BUMP_SQL);

export async function bumpHtmlCache(db: D1Database): Promise<void> {
  await db.prepare(HTML_CACHE_BUMP_SQL).run();
}

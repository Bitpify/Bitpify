// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The public product feed (core/productFeed.ts, docs/product-feed.md). Off by default.
 *
 * Mounted before the store's password and the theme: shopping services fetch it from their own servers, it reads no
 * cookie and changes nothing. It answers 404 while the feed is off or the store is password protected, and 503 while
 * the store is suspended, so it never shows more than a visitor could see. Requests are budgeted per IP.
 */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../types';
import { CURRENCY, loadProducts } from '../core/catalog';
import { claimIpSlot } from '../core/placeOrder';
import { FEED_PATH, productFeed } from '../core/productFeed';
import { readShopStock } from '../core/stock';
import { SHOP_URL, STORE_DESCRIPTION } from '../core/store';
import { ipKey } from '../lib/auth';
import { storeSuspended } from '../lib/managed';

const PER_MIN = 30;
/** How long a built feed is reused, here and by whoever fetched it. */
const FEED_SECONDS = 60;
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' };

export const isFeedCall = (method: string, path: string) => (method === 'GET' || method === 'HEAD') && path === FEED_PATH;

/** Kept in this isolate, under the shop's change version (core/htmlCacheVersion.ts), so a change shows at once. */
let kept: { version: string; at: number; xml: string } | null = null;

async function build(c: Context<AppEnv>): Promise<string | null> {
  const version = c.var.settings.html_cache_version ?? '';
  const now = Date.now();
  if (kept && version && kept.version === version && now - kept.at < FEED_SECONDS * 1000) return kept.xml;
  const products = await loadProducts(c.env.DB, { status: 'active' });
  const stock = await readShopStock(c.env.DB, products);
  // A failed stock read must not publish every product as sold out (or in stock).
  if (!stock.known) return null;
  const xml = productFeed({ products, stock: stock.bySlug, backorder: stock.backorder, shopUrl: SHOP_URL, currency: CURRENCY, storeName: c.var.settings.store_name, storeDescription: STORE_DESCRIPTION });
  kept = { version, at: now, xml };
  return xml;
}

const feed = new Hono<AppEnv>();

feed.get(FEED_PATH, async (c) => {
  if (storeSuspended(c.env)) return c.text('Store suspended', 503, { ...HEADERS, 'retry-after': '3600' });
  if (!c.var.settings.product_feed || c.var.settings.storefront_lock) return c.text('Not found', 404, HEADERS);
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'feed'), PER_MIN, Date.now(), 60_000))) return c.text('Too many requests', 429, { ...HEADERS, 'retry-after': '60' });
  const xml = await build(c);
  if (xml === null) return c.text('Try again later', 503, { ...HEADERS, 'retry-after': '60' });
  return c.body(xml, 200, { ...HEADERS, 'content-type': 'application/xml; charset=utf-8', 'cache-control': `public, max-age=${FEED_SECONDS}` });
});

export default feed;

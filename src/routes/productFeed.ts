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
import { shownOf, withMarket } from '../core/market.ts';
import { shopLanguages, withLang } from '../i18n/index.ts';
import { prefixFor } from '../i18n/routing.ts';
import { choice, choose, EVERYWHERE, liveMarkets, siteAt, viewOf, type LiveMarkets, type Market } from '../lib/markets';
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
const kept = new Map<string, { version: string; at: number; xml: string }>();

/** Whose prices: the market asked for, or the one whose address this is; null for the shop's own. undefined: there is no such market. */
async function marketOf(c: Context<AppEnv>): Promise<{ live: LiveMarkets; market: Market | null } | undefined | null> {
  const asked = c.req.query('market');
  if (!c.var.settings.markets_on) return asked === undefined ? null : undefined;
  const live = await liveMarkets(c.env.DB), home = siteAt(live, new URL(c.req.url).hostname, c.var.settings).home;
  const market = asked === undefined ? home : live.all.find((m) => String(m.id) === asked);
  return market === undefined ? undefined : { live, market };
}

async function build(c: Context<AppEnv>, of: { live: LiveMarkets; market: Market | null } | null): Promise<string | null> {
  const s = c.var.settings, version = s.html_cache_version ?? '', now = Date.now();
  // Without a market of its own, the feed has the prices of a country that no market names, and so have its links.
  const pick = of && (of.market ? choice(of.live, of.market) : choose(of.live, null));
  const key = `${of?.market?.id ?? 0}:${pick?.rate ?? ''}`, had = kept.get(key);
  if (had && version && had.version === version && now - had.at < FEED_SECONDS * 1000) return had.xml;
  const view = await viewOf(c.env.DB, pick), site = of?.market ? siteAt(of.live, of.market.domain ?? '', s) : null;
  const { def, others } = shopLanguages(s), lang = [def, ...others].find((l) => l === of?.market?.lang) ?? def;
  const xml = await withLang(lang, () => withMarket(view, async () => {
    const products = await loadProducts(c.env.DB, { status: 'active' });
    const stock = await readShopStock(c.env.DB, products);
    // A failed stock read must not publish every product as sold out (or in stock).
    if (!stock.known) return null;
    return productFeed({
      products, stock: stock.bySlug, backorder: stock.backorder, storeName: s.store_name, storeDescription: STORE_DESCRIPTION,
      shopUrl: site?.base ?? SHOP_URL, prefix: prefixFor(lang, site?.def ?? def), currency: view?.currency ?? CURRENCY, ...(view ? { shown: (n: number) => shownOf(view, n) } : {}),
      // At a market's own address everyone sees its prices; elsewhere the link says for which country they are.
      ...(of && !of.market?.domain ? { country: of.market?.countries[0] ?? EVERYWHERE } : {}),
    });
  }), lang !== def ? lang : null, !s.machine_translation_approval);
  if (xml === null) return null;
  if (kept.size > 60) kept.clear();
  kept.set(key, { version, at: now, xml });
  return xml;
}

const feed = new Hono<AppEnv>();

feed.get(FEED_PATH, async (c) => {
  if (storeSuspended(c.env)) return c.text('Store suspended', 503, { ...HEADERS, 'retry-after': '3600' });
  if (!c.var.settings.product_feed || c.var.settings.storefront_lock) return c.text('Not found', 404, HEADERS);
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'feed'), PER_MIN, Date.now(), 60_000))) return c.text('Too many requests', 429, { ...HEADERS, 'retry-after': '60' });
  const of = await marketOf(c);
  if (of === undefined) return c.text('Not found', 404, HEADERS);
  const xml = await build(c, of);
  if (xml === null) return c.text('Try again later', 503, { ...HEADERS, 'retry-after': '60' });
  return c.body(xml, 200, { ...HEADERS, 'content-type': 'application/xml; charset=utf-8', 'cache-control': `public, max-age=${FEED_SECONDS}` });
});

export default feed;

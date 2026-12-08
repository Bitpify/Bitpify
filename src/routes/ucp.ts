// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * UCP read-only catalog for AI shopping agents (core/ucp.ts, docs/ucp.md). Off by default.
 *
 * Mounted before the same-origin check: agents call from their own servers, and nothing here reads a cookie or
 * changes anything. It answers 404 while the feature is off or the store is password protected, and 503 while the
 * store is suspended, so it never shows more than a visitor could see. Requests are budgeted per IP.
 */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../types';
import { CURRENCY, loadProducts } from '../core/catalog';
import { readShopStock } from '../core/stock';
import { claimIpSlot } from '../core/placeOrder';
import { SHOP_URL } from '../core/store';
import { CAP_LOOKUP, CAP_SEARCH, getProduct, lookup, MAX_LOOKUP_IDS, profile, search, UCP_PATH, UCP_VERSION, type Catalog } from '../core/ucp';
import { ipKey } from '../lib/auth';
import { storeSuspended } from '../lib/managed';
import { withRatings } from '../lib/reviews';

const ucp = new Hono<AppEnv>();
const PER_MIN = 60;
const MAX_BODY = 32 * 1024;
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' };

/** Off, password protected or suspended: say nothing about the catalog. */
function closed(c: Context<AppEnv>): Response | null {
  if (storeSuspended(c.env)) return c.json({ error: 'store_suspended' }, 503, { ...HEADERS, 'retry-after': '3600' });
  if (!c.var.settings.ucp_catalog || c.var.settings.storefront_lock) return c.json({ error: 'not_found' }, 404, HEADERS);
  return null;
}

/** True for the requests this router answers, so index.tsx skips loading the theme for them (and only them). */
export const isUcpCall = (method: string, path: string) =>
  ((method === 'GET' || method === 'HEAD') && path === '/.well-known/ucp') || (method === 'POST' && /^\/ucp\/catalog\/(search|lookup|product)$/.test(path));

/** The body as text, or null when it is over `max` bytes. Stops reading at the limit, so a huge body is never buffered. */
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

ucp.get('/.well-known/ucp', (c) => closed(c) ?? c.json(profile(SHOP_URL), 200, { ...HEADERS, 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' }));

/** A transport error (HTTP 4xx) in the UCP envelope. */
const transportError = (c: Context<AppEnv>, cap: string, status: 400 | 429, code: string, content: string) =>
  c.json({ ucp: { version: UCP_VERSION, status: 'error', capabilities: { [cap]: [{ version: UCP_VERSION }] } }, messages: [{ type: 'error', code, content, severity: 'unrecoverable' }] }, status, HEADERS);

/**
 * The catalog, kept in this isolate for a few seconds so a burst of agent calls costs one load. The key is the shop's
 * change version (core/htmlCacheVersion.ts), which every admin change, stock move and review edit replaces, so a
 * change shows at once; the short life bounds how long a BTC rate is reused. The global middleware has seeded it.
 */
const CATALOG_MS = 10_000;
let kept: { version: string; at: number; cat: Catalog } | null = null;
async function catalog(c: Context<AppEnv>): Promise<Catalog> {
  const db = c.env.DB;
  const version = c.var.settings.html_cache_version ?? '';
  const now = Date.now();
  if (kept && version && kept.version === version && now - kept.at < CATALOG_MS) return kept.cat;
  // loadProducts converts BTC-priced products at the current rate, or marks them unpriced (core/catalog.ts withBtcPrices).
  const products = await withRatings(db, c.var.settings, await loadProducts(db, { status: 'active' }));
  const stock = await readShopStock(db, products);
  const cat = { products, stock: stock.bySlug, shopUrl: SHOP_URL, currency: CURRENCY };
  kept = { version, at: now, cat };
  return cat;
}

function handler(cap: string, run: (body: unknown, cat: Catalog) => object) {
  return async (c: Context<AppEnv>) => {
    const shut = closed(c);
    if (shut) return shut;
    // UCP-Agent and Request-Id are required on every REST call (rest.openapi.json).
    if (!c.req.header('ucp-agent') || !c.req.header('request-id')) return transportError(c, cap, 400, 'invalid_request', 'The UCP-Agent and Request-Id headers are required.');
    if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'ucp'), PER_MIN, Date.now(), 60_000))) return transportError(c, cap, 429, 'rate_limited', 'Too many requests. Try again in a minute.');
    const text = await readCapped(c.req.raw, MAX_BODY);
    if (text === null) return transportError(c, cap, 400, 'request_too_large', 'The request body is too large.');
    let body: unknown;
    try { body = JSON.parse(text || '{}'); } catch { return transportError(c, cap, 400, 'invalid_request', 'The body is not valid JSON.'); }
    const out = run(body, await catalog(c)) as Record<string, unknown>;
    if ('tooLarge' in out) return transportError(c, cap, 400, 'request_too_large', `At most ${MAX_LOOKUP_IDS} ids per request.`);
    if ('bad' in out) return transportError(c, cap, 400, 'invalid_request', String(out.bad));
    const rid = c.req.header('request-id')!.slice(0, 200);
    return c.json(out, 200, { ...HEADERS, 'request-id': rid });
  };
}

ucp.post(`${UCP_PATH}/catalog/search`, handler(CAP_SEARCH, search));
ucp.post(`${UCP_PATH}/catalog/lookup`, handler(CAP_LOOKUP, lookup));
ucp.post(`${UCP_PATH}/catalog/product`, handler(CAP_LOOKUP, getProduct));

export default ucp;

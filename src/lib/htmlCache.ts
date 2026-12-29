// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Storefront HTML caching, off by default (Online store → Preferences → Page caching). Design and the full list of
 * what is never cached: docs/html-caching.md.
 *
 * The Worker decides everything: it looks a page up in the Workers Cache API (caches.default, one cache per data
 * center) and stores it there itself. Only anonymous GET 200 HTML of the public catalog and content pages is stored,
 * for a short time, under a key that holds a version bumped on every change (core/htmlCacheVersion.ts).
 *
 * The worst possible bug here is a cached page showing one visitor's private data to another. So:
 * - the paths are an allowlist, and a denylist of private areas is checked first;
 * - a request carrying any of Bitpify's cookies (every name starts with `bp_`, test/html-cache.test.ts checks that)
 *   or an Authorization header is never served from the cache and never stored;
 * - the response is checked again before it is stored: 200, text/html, no Set-Cookie, no Vary on request headers,
 *   no signed-in customer, no flash message, not the theme editor.
 */
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types';

export const HTML_CACHE_TTL = { default: 60, min: 10, max: 600 } as const;

/** The TTL in seconds a saved value stands for: an integer in range, otherwise the default. */
export function htmlCacheTtl(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isInteger(n) && n >= HTML_CACHE_TTL.min && n <= HTML_CACHE_TTL.max ? n : HTML_CACHE_TTL.default;
}

/** Never cached, whatever the allowlist below says. Checked first. */
const NEVER = /^\/(admin|account|api|health|password|search|download|media|email|reviews|css|js)(\/|$)|^\/shop\/(cart|checkout|order|recover)(\/|$)|^\/(robots\.txt|sitemap\.xml|speculationrules\.json)$/;

/** The public pages that may be cached: home, shop, collections, products, content pages, blogs and policies. */
const PAGES = [
  /^\/$/,
  /^\/shop$/,
  /^\/shop\/[^/]+$/,
  /^\/collections$/,
  /^\/collections\/[^/]+$/,
  /^\/pages\/[^/]+$/,
  /^\/blogs\/[^/]+$/,
  /^\/blogs\/[^/]+\/(?!feed\.atom$)[^/]+$/,
  /^\/policies\/[^/]+$/,
  /^\/info\/[^/]+$/,
  /^\/info\/[^/]+\/[^/]+$/,
  /^\/pay-with-bitcoin$/,
];

/** Query parameters these pages read. Any other parameter, or one given twice, means no caching. */
const QUERY = new Set(['page', 'sort', 'available', 'variant', 'tag', 'reviews']);

/** Plain path characters only: no percent-escapes, so the path matched here is the path the router sees. */
const PLAIN_PATH = /^[A-Za-z0-9\-._~/]{1,300}$/;

/** True when a cookie this Worker sets or reads is on the request (`bp_…`, `__Host-bp_…`, `__Secure-bp_…`). */
export function hasBitpifyCookie(cookie: string | null | undefined): boolean {
  if (!cookie) return false;
  return cookie.split(';').some((part) => /^(?:__host-|__secure-)?bp_/i.test(part.trim()));
}

export type CacheMode = { enabled: boolean; locked: boolean; suspended: boolean; editor: boolean };

/** Why this request may not use the cache at all (no lookup, no store), or null when it may. */
export function bypassReason(req: Request, mode: CacheMode): string | null {
  if (!mode.enabled) return 'off';
  if (req.method !== 'GET') return 'method';
  if (mode.suspended) return 'suspended';
  if (mode.locked) return 'password-protected';
  if (mode.editor) return 'theme-editor';
  if (hasBitpifyCookie(req.headers.get('cookie'))) return 'cookie';
  if (req.headers.has('authorization')) return 'authorization';
  const url = new URL(req.url);
  const path = url.pathname;
  if (!PLAIN_PATH.test(path) || path.includes('//') || /(^|\/)\.\.?(\/|$)/.test(path)) return 'path';
  if (NEVER.test(path)) return 'private-path';
  if (!PAGES.some((re) => re.test(path))) return 'not-a-cached-page';
  if (url.search.length > 200) return 'query';
  const seen = new Set<string>();
  for (const [k, v] of url.searchParams) {
    if (!QUERY.has(k) || seen.has(k) || v.length > 100) return 'query';
    seen.add(k);
  }
  return null;
}

/**
 * The cache key: the request's own origin (keys stay inside this shop's zone), a fixed prefix the router never
 * serves, the content version and the build, then the exact path and query.
 */
export function cacheKey(requestUrl: string, version: string, build: string): string {
  const u = new URL(requestUrl);
  const v = encodeURIComponent(version || '0');
  const b = encodeURIComponent(build || '0');
  return `${u.origin}/__bitpify-html-cache/${v}/${b}${u.pathname}${u.search}`;
}

// Bookkeeping headers on the stored copy. Never sent to a visitor.
const H_STORED = 'x-bitpify-cache-stored';
const H_EXPIRES = 'x-bitpify-cache-expires';
const H_CC = 'x-bitpify-cache-cc';
/** What a visitor sees: `hit` when the page came from the cache, `miss` when it was rendered and stored. */
export const CACHE_STATUS_HEADER = 'x-bitpify-cache';

export type RenderState = { customer: unknown; flash: unknown; editor: boolean };

/** Why this rendered response must not be stored, or null. */
export function refuseToStore(res: Response, state: RenderState): string | null {
  if (res.status !== 200) return 'status';
  if (!(res.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')) return 'not-html';
  if (res.headers.has('set-cookie') || (res.headers.getSetCookie?.().length ?? 0) > 0) return 'set-cookie';
  const vary = (res.headers.get('vary') ?? '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  if (vary.some((x) => x !== 'accept-encoding')) return 'vary';
  // Every page gets `no-store` for browsers (index.tsx), so only `private` marks a page as one visitor's.
  if (/\bprivate\b/i.test(res.headers.get('cache-control') ?? '')) return 'private';
  if (state.customer) return 'customer';
  if (state.flash) return 'flash';
  if (state.editor) return 'theme-editor';
  return null;
}

/** The copy to put in the cache, expiring at `expiresAt` (ms). */
export async function storedCopy(res: Response, now: number, expiresAt: number): Promise<Response> {
  const headers = new Headers(res.headers);
  headers.delete(CACHE_STATUS_HEADER);
  headers.set(H_CC, res.headers.get('cache-control') ?? '');
  headers.set(H_STORED, String(now));
  headers.set(H_EXPIRES, String(expiresAt));
  headers.set('cache-control', `public, max-age=${Math.max(1, Math.ceil((expiresAt - now) / 1000))}`);
  return new Response(await res.arrayBuffer(), { status: 200, headers });
}

/** A cached copy as a visitor gets it, or null when it is too old for the current TTL or not a page we stored. */
export function servedCopy(hit: Response, now: number, ttlSeconds: number): Response | null {
  const stored = Number(hit.headers.get(H_STORED));
  const expires = Number(hit.headers.get(H_EXPIRES));
  if (hit.status !== 200 || !Number.isFinite(stored) || !Number.isFinite(expires) || stored <= 0) return null;
  if (now >= expires || now - stored > ttlSeconds * 1000 || now < stored - 60_000) return null;
  if (hit.headers.has('set-cookie')) return null;
  const headers = new Headers(hit.headers);
  headers.set('cache-control', hit.headers.get(H_CC) || 'no-store');
  for (const h of [H_CC, H_STORED, H_EXPIRES, 'age', 'cf-cache-status', 'expires']) headers.delete(h);
  headers.set(CACHE_STATUS_HEADER, 'hit');
  return new Response(hit.body, { status: 200, headers });
}

export type HtmlCacheOptions = {
  /** The cache to use (caches.default in the Worker); undefined turns caching off. */
  cache: () => Cache | undefined;
  /** Identifies the deployed code, so a deploy never serves pages rendered by the previous one. */
  build: (c: Parameters<MiddlewareHandler<AppEnv>>[0]) => string;
  suspended: (c: Parameters<MiddlewareHandler<AppEnv>>[0]) => boolean;
  editor: (c: Parameters<MiddlewareHandler<AppEnv>>[0]) => boolean;
  /** Until when the BTC rate shown in pages is fresh (lib/btcRate.ts rateFreshUntil); null = no rate cached. */
  rateFreshUntil: () => Promise<number | null>;
  now?: () => number;
};

/**
 * Registered after the settings are loaded and before anything that renders, so a hit skips the theme, the
 * catalog and every other database read, and the stored copy carries every header the later middleware set.
 */
export function htmlCache(opts: HtmlCacheOptions): MiddlewareHandler<AppEnv> {
  const clock = opts.now ?? Date.now;
  return async (c, next) => {
    const s = c.var.settings;
    const why = bypassReason(c.req.raw, { enabled: !!s?.html_cache, locked: !!s?.storefront_lock, suspended: opts.suspended(c), editor: opts.editor(c) });
    if (why) return next();
    const cache = opts.cache();
    if (!cache) return next();
    const ttl = htmlCacheTtl(s.html_cache_ttl);
    const key = new Request(cacheKey(c.req.url, s.html_cache_version, opts.build(c)));
    try {
      const hit = await cache.match(key);
      const served = hit ? servedCopy(hit, clock(), ttl) : null;
      if (served) return served;
    } catch {
      /* a cache failure only means rendering the page */
    }
    // The BTC rate the page is about to use is at least as old as the one cached now: rates only get newer.
    const rateBefore = await opts.rateFreshUntil().catch(() => 0);
    const started = clock();
    await next();
    if (refuseToStore(c.res, { customer: c.var.customer, flash: c.var.flash, editor: opts.editor(c) })) return;
    const rateAfter = await opts.rateFreshUntil().catch(() => 0);
    let expiresAt = started + ttl * 1000;
    // A page with BTC prices is kept no longer than the rate cache keeps that rate fresh. No rate at all: the page
    // shows store-currency prices only, which do not go stale.
    for (const r of [rateBefore, rateAfter]) if (r !== null) expiresAt = Math.min(expiresAt, r);
    const now = clock();
    if (expiresAt - now < 1000) return;
    try {
      const copy = await storedCopy(c.res.clone(), now, expiresAt);
      const put = cache.put(key, copy).catch(() => undefined);
      try { c.executionCtx.waitUntil(put); } catch { await put; }
      c.res.headers.set(CACHE_STATUS_HEADER, 'miss');
    } catch {
      /* not stored */
    }
  };
}

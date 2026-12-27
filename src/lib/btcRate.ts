// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * BTC price in the store currency, for the "≈ x BTC" estimates in the shop.
 * Source: mempool.space /api/v1/prices (USD, EUR, GBP, CAD, CHF, AUD, JPY),
 * fetched by the Worker (never the browser) and kept in the Cache API.
 *
 * - fresh for 10 minutes: served from cache with no network call;
 * - older: served while a refresh runs in the background;
 * - older than the invoice window: never shown (EUR-only prices instead).
 * There is no fallback rate: no quote means no estimate.
 */
import config from 'bitpify-store-config';
import { invoiceExpiryMs } from '../core/paymentPolicy';
import { numberLocale } from '../i18n/index.ts';

const CURRENCY = config.currency;

export type BtcRate = { perBtc: number; fetchedAt: string };

const SOURCE = 'https://mempool.space/api/v1/prices';
const FRESH_MS = 10 * 60_000;
const CACHE_KEY = `https://bitpify.invalid/btc-rate/${CURRENCY}`;

export const isRateExpired = (rate: BtcRate, now = Date.now()) => {
  const t = Date.parse(rate.fetchedAt);
  return !Number.isFinite(t) || now - t > invoiceExpiryMs();
};

/**
 * Local end-to-end tests only: the rate source for this request (BTC_RATE_URL in wrangler.test.toml, a local mock).
 * src/index.tsx sets it on each request, and only when that request is local dev (lib/devmode.ts); any other request
 * clears it, so a deployed shop always reads mempool.space.
 */
let localSource: string | null = null;
export function setLocalRateSource(url: string | null): void {
  localSource = url && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url) ? url : null;
}

async function fetchRate(fetchImpl: typeof fetch = fetch): Promise<BtcRate | null> {
  try {
    const res = await fetchImpl(localSource ?? SOURCE, { signal: AbortSignal.timeout(3000), headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const body = (await res.json()) as Record<string, unknown>;
    const perBtc = body[CURRENCY];
    if (typeof perBtc !== 'number' || !Number.isFinite(perBtc) || perBtc <= 0) return null;
    const t = typeof body.time === 'number' && body.time > 1e9 ? new Date(body.time * 1000) : new Date();
    return { perBtc, fetchedAt: t.toISOString() };
  } catch {
    return null;
  }
}

const rateCache = () => (globalThis as { caches?: { default?: Cache } }).caches?.default;

async function readCached(cache: Cache | undefined, key: Request): Promise<(BtcRate & { cachedAt: number }) | null> {
  try {
    const hit = cache ? await cache.match(key) : undefined;
    return hit ? ((await hit.json()) as BtcRate & { cachedAt: number }) : null;
  } catch {
    return null;
  }
}

/**
 * Until when the cached rate is served without a refresh (ms since epoch): 0 when the entry is stale or expired,
 * null when there is none. Reads the cache only, never the network. The storefront HTML cache (lib/htmlCache.ts)
 * keeps a page no longer than this, so a cached page never shows a rate the rate cache itself would refresh.
 */
export async function rateFreshUntil(now = Date.now()): Promise<number | null> {
  const cached = await readCached(rateCache(), new Request(CACHE_KEY));
  if (!cached) return null;
  if (typeof cached.cachedAt !== 'number' || !Number.isFinite(cached.cachedAt) || isRateExpired(cached, now)) return 0;
  return Math.max(0, Math.min(cached.cachedAt + FRESH_MS, Date.parse(cached.fetchedAt) + invoiceExpiryMs()));
}

export async function getBtcRate(waitUntil?: (p: Promise<unknown>) => void): Promise<BtcRate | null> {
  const cache = rateCache();
  const key = new Request(CACHE_KEY);
  const cached = await readCached(cache, key);
  const store = async (rate: BtcRate) => {
    if (!cache) return;
    const body = JSON.stringify({ ...rate, cachedAt: Date.now() });
    await cache.put(key, new Response(body, { headers: { 'content-type': 'application/json', 'cache-control': `max-age=${Math.floor(invoiceExpiryMs() / 1000)}` } }));
  };
  if (cached && Date.now() - cached.cachedAt < FRESH_MS && !isRateExpired(cached)) return { perBtc: cached.perBtc, fetchedAt: cached.fetchedAt };
  if (cached && !isRateExpired(cached)) {
    const refresh = fetchRate().then((r) => (r ? store(r) : undefined)).catch(() => undefined);
    if (waitUntil) waitUntil(refresh);
    return { perBtc: cached.perBtc, fetchedAt: cached.fetchedAt };
  }
  const fresh = await fetchRate();
  if (fresh) await store(fresh).catch(() => undefined);
  return fresh;
}

/** Minor units of CURRENCY → sats, rounded half up. */
export function centsToSats(cents: number, perBtc: number): number {
  return Math.round((cents * 1e6) / perBtc); // cents/100 / perBtc * 1e8
}

/** "0.00329 BTC", "1 BTC": up to 8 decimals, trailing zeros dropped. */
export const formatBtc = (sats: number) => {
  const neg = sats < 0 ? '−' : '';
  const t = (Math.abs(sats) / 1e8).toFixed(8).replace(/\.?0+$/, '');
  return `${neg}${Number(t).toLocaleString(numberLocale(), { maximumFractionDigits: 8 })} BTC`;
};
/**
 * A BTC amount for tight spaces (stat tiles, chart axes): at most 4 decimals.
 * An amount too small for that shows as "<0.0001 BTC", never as zero.
 */
export const formatBtcShort = (sats: number) => {
  const abs = Math.abs(sats);
  const neg = sats < 0 ? '−' : '';
  if (abs > 0 && abs < 10_000) return `${neg}<0.0001 BTC`;
  return `${neg}${(abs / 1e8).toLocaleString(numberLocale(), { maximumFractionDigits: 4 })} BTC`;
};
/**
 * Labels for a chart scale of three steps up to at least `maxSats`: short BTC, or sats when the
 * first step could fall under 0.0001 BTC and the labels would all read the same.
 */
export const btcScale = (maxSats: number): ((sats: number) => string) => (maxSats > 0 && maxSats < 30_000 ? formatSats : formatBtcShort);
/** "0.0042" → 420000 sats; up to 8 decimals, at most 21 million BTC. Null on garbage. */
export function parseBtc(v: unknown): number | null {
  const s = String(v ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d{1,8})?$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  const sats = Number(i) * 1e8 + Number(f.padEnd(8, '0'));
  return Number.isSafeInteger(sats) && sats <= 21e14 ? sats : null;
}
export const satsToInput = (sats: number | null | undefined) => (sats == null ? '' : (sats / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, ''));
export const formatSats = (sats: number) => `${sats.toLocaleString(numberLocale())} sats`;

/**
 * The rate admin pages show BTC amounts at, set once per admin request
 * (routes/admin/index.tsx). One quote for the whole Worker, like the cache.
 */
let displayRate: BtcRate | null = null;
export const setDisplayRate = (r: BtcRate | null) => { displayRate = r && !isRateExpired(r) ? r : null; };
export const getDisplayRate = () => (displayRate && !isRateExpired(displayRate) ? displayRate : null);

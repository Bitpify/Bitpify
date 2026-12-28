// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Markets in the database (Settings → Markets, docs/markets.md). What they do to prices: core/market.ts. */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { CURRENCY, splitKey } from '../core/catalog.ts';
import { countryCode } from '../core/countries.ts';
import { SHOP_URL } from '../core/store.ts';
import { shopLanguages, type Lang } from '../i18n/index.ts';
import { localizeHref, prefixFor } from '../i18n/routing.ts';
import type { Settings } from '../types.ts';
import { withMarket, type MarketView, type Rounding } from '../core/market.ts';
import { fxQuery, fxRate, type FxRow } from './fx.ts';

export const MAX_MARKETS = 50;
/** In `countries`, and as the visitor's choice: every country no other market names. */
export const EVERYWHERE = '*';

export type Market = { id: number; name: string; countries: string[]; currency: string; ownRate: number | null; percent: number; rounding: Rounding; active: boolean; /** A host name of its own, or null. */ domain: string | null; /** The language its address and feed open in; '' for the shop's. */ lang: string };
type Row = { id: number; name: string; countries: string; currency: string; own_rate: number | null; percent: number; rounding: Rounding; active: number; domain: string | null; lang: string };
const toMarket = (r: Row): Market => {
  let countries: string[] = [];
  try { const v = JSON.parse(r.countries); if (Array.isArray(v)) countries = v.filter((x) => typeof x === 'string'); } catch { /* none */ }
  return { id: r.id, name: r.name, countries, currency: r.currency, ownRate: r.own_rate, percent: r.percent, rounding: r.rounding, active: r.active === 1, domain: r.domain, lang: r.lang };
};
const ALL = 'SELECT id, name, countries, currency, own_rate, percent, rounding, active, domain, lang FROM markets';

/** The rate a market uses now, and where it is from. Null: none, so it shows the store currency. */
export const rateOf = (m: Pick<Market, 'currency' | 'ownRate'>, fx: readonly FxRow[], now = Date.now()): { rate: number; day: string } | null =>
  m.currency === CURRENCY ? { rate: 1, day: '' } : m.ownRate ? { rate: m.ownRate, day: '' } : fxRate(fx, m.currency, now);

/** The market of a country among these; '*', an unknown or an empty country gets the market for everywhere else. */
export const marketFor = (all: readonly Market[], country: string | null | undefined): Market | null =>
  (country && all.find((m) => m.countries.includes(country))) || all.find((m) => m.countries.includes(EVERYWHERE)) || null;

/**
 * The address a page is read at, and its languages: the shop's own, or that of a market with a domain. There the market is
 * the domain's, whoever looks, and pages open in its language without a prefix.
 */
export type Site = { base: string; home: Market | null; def: Lang; others: Lang[] };
export function siteAt(live: LiveMarkets, hostname: string, s: Settings): Site {
  const { def, others } = shopLanguages(s), home = live.all.find((m) => m.domain === hostname.toLowerCase()) ?? null;
  if (!home) return { base: SHOP_URL, home, def, others };
  const own = [def, ...others].find((l) => l === home.lang) ?? def;
  return { base: `https://${home.domain}`, home, def: own, others: [def, ...others].filter((l) => l !== own) };
}
/** Where a buyer of this market shops. */
export const baseOf = (m: Market | null): string => (m?.domain ? `https://${m.domain}` : SHOP_URL);

/** This page at the address of each market with one, per country and language (hreflang links). */
export function marketAlternates(live: LiveMarkets, path: string, s: Settings): { lang: string; href: string }[] {
  return live.all.filter((m) => m.domain).flatMap((m) => {
    const at = siteAt(live, m.domain!, s);
    return [at.def, ...at.others].flatMap((l) => m.countries.map((code) => ({ lang: `${l}-${code}`, href: at.base + localizeHref(path, prefixFor(l, at.def)) })));
  });
}

/** What a visitor gets, before its own prices are read: enough for a cached page's key. */
export type Choice = { market: Market; currency: string; rate: number };
export type LiveMarkets = { all: Market[]; fx: FxRow[] };

export async function liveMarkets(db: D1Database): Promise<LiveMarkets> {
  const [a, b] = await db.batch([db.prepare(`${ALL} WHERE active = 1 ORDER BY id`), fxQuery(db)]);
  return { all: (a.results as Row[]).map(toMarket), fx: b.results as FxRow[] };
}
export function choose(live: LiveMarkets, country: string | null | undefined, now = Date.now()): Choice | null {
  const market = marketFor(live.all, country);
  return market && choice(live, market, now);
}
export function choice(live: LiveMarkets, market: Market, now = Date.now()): Choice {
  const r = rateOf(market, live.fx, now);
  return { market, currency: r ? market.currency : CURRENCY, rate: r?.rate ?? 1 };
}

export async function viewOf(db: D1Database, x: Choice | null): Promise<MarketView | null> {
  if (!x) return null;
  const { results } = await db.prepare('SELECT item_key, price FROM market_items WHERE market_id = ?1 AND currency = ?2').bind(x.market.id, x.currency).all<{ item_key: string; price: number }>();
  // A tidied price is in the market's currency; without its rate, prices stay as the conversion leaves them.
  return { id: x.market.id, currency: x.currency, rate: x.rate, percent: x.market.percent, rounding: x.currency === x.market.currency ? x.market.rounding : '', shown: new Map(), items: new Map(results.map((r) => [r.item_key, r.price])) };
}

/** Runs `fn` with the prices of a country, for work done without a visitor (a renewal, a saved cart in an email). */
export async function inCountry<T>(db: D1Database, country: string | null | undefined, fn: () => T | Promise<T>): Promise<T> {
  const live = await liveMarkets(db);
  return live.all.length ? withMarket(await viewOf(db, choose(live, countryCode(country ?? ''))), fn) : fn();
}
/** Runs `fn` with the prices of the market an order was placed in, at the rate it was placed at. */
export async function inOrderMarket<T>(db: D1Database, o: { market_id?: number | null; buyer_currency?: string | null; buyer_rate?: number | null }, fn: () => T | Promise<T>): Promise<T> {
  // A market deleted since: the shop's own prices, in the order's currency and at its rate.
  const market = !o.market_id ? null : await getMarket(db, o.market_id) ?? { id: o.market_id, name: '', countries: [], currency: o.buyer_currency ?? CURRENCY, ownRate: null, percent: 0, rounding: '' as const, active: false, domain: null, lang: '' as const };
  return market ? withMarket(await viewOf(db, { market, currency: o.buyer_currency ?? CURRENCY, rate: o.buyer_rate ?? 1 }), fn) : fn();
}

export async function listMarkets(db: D1Database): Promise<(Market & { own: number })[]> {
  const { results } = await db.prepare(`${ALL.replace(' FROM', ', (SELECT COUNT(*) FROM market_items i WHERE i.market_id = markets.id AND i.currency = markets.currency) AS own FROM')} ORDER BY name COLLATE NOCASE, id`).all<Row & { own: number }>();
  return results.map((r) => ({ ...toMarket(r), own: r.own }));
}
export async function getMarket(db: D1Database, id: number): Promise<Market | null> {
  const r = await db.prepare(`${ALL} WHERE id = ?1`).bind(id).first<Row>();
  return r ? toMarket(r) : null;
}

/** Read with the settings on every request, so a shop without markets asks the database nothing more. */
const flag = (db: D1Database): D1PreparedStatement => db.prepare(
  "INSERT INTO cms_settings (key, value) SELECT 'markets_on', EXISTS (SELECT 1 FROM markets WHERE active = 1) WHERE true ON CONFLICT(key) DO UPDATE SET value = excluded.value");

export async function saveMarket(db: D1Database, id: number | null, m: Omit<Market, 'id'>, now = Date.now()): Promise<number | null> {
  const binds = [m.name, JSON.stringify(m.countries), m.currency, m.ownRate, m.percent, m.rounding, m.active ? 1 : 0, now, m.domain, m.lang];
  const [r] = await db.batch([
    id ? db.prepare('UPDATE markets SET name = ?1, countries = ?2, currency = ?3, own_rate = ?4, percent = ?5, rounding = ?6, active = ?7, updated_at = ?8, domain = ?9, lang = ?10 WHERE id = ?11').bind(...binds, id)
      : db.prepare(`INSERT INTO markets (name, countries, currency, own_rate, percent, rounding, active, created_at, updated_at, domain, lang) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10 WHERE (SELECT COUNT(*) FROM markets) < ${MAX_MARKETS}`).bind(...binds),
    flag(db),
  ]);
  return id ?? (r.meta.changes ? r.meta.last_row_id : null);
}
export async function deleteMarket(db: D1Database, id: number): Promise<void> {
  await db.batch([db.prepare('DELETE FROM market_items WHERE market_id = ?1').bind(id), db.prepare('DELETE FROM markets WHERE id = ?1').bind(id), flag(db)]);
}

export async function pricesOf(db: D1Database, id: number): Promise<Map<string, { price: number; currency: string }>> {
  const { results } = await db.prepare('SELECT item_key, price, currency FROM market_items WHERE market_id = ?1').bind(id).all<{ item_key: string; price: number; currency: string }>();
  return new Map(results.map((r) => [r.item_key, { price: r.price, currency: r.currency }]));
}
/** Writes these prices, in the market's currency; null removes one, and items not named stay as they are. */
export async function savePrices(db: D1Database, m: Market, prices: ReadonlyMap<string, number | null>): Promise<void> {
  const stmts = [...prices].map(([key, price]) => (price === null
    ? db.prepare('DELETE FROM market_items WHERE market_id = ?1 AND item_key = ?2').bind(m.id, key)
    : db.prepare(`INSERT INTO market_items (market_id, item_key, product_slug, price, currency) SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM products WHERE slug = ?3) AND EXISTS (SELECT 1 FROM markets WHERE id = ?1)
        ON CONFLICT (market_id, item_key) DO UPDATE SET price = excluded.price, currency = excluded.currency`).bind(m.id, key, splitKey(key).slug, price, m.currency)));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

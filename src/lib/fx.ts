// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Exchange rates between currencies, for markets (core/market.ts) and purchase orders: the European Central Bank's daily
 * reference rates, about 30 currencies, published each working day around 16:00 CET. The cron fetches them for a shop with
 * markets, and the admin pages of both when staff open them (never the browser, and never while a buyer waits). The last
 * ones are kept in fx_rates.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { CURRENCY } from '../core/catalog.ts';

const SOURCE = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const DAY = 86400_000;
/** Asked again after this long; the bank publishes once a day. */
const REFRESH_MS = 3 * 3600_000;
/** Older than this, a rate is not used: the market shows the store currency until there is a new one. */
export const FX_MAX_AGE_DAYS = 14;

/** The real file has about 2 KB. */
const MAX_FILE = 100_000;
const TAKE = `excluded.day >= day AND (excluded.per_eur BETWEEN per_eur / 2 AND per_eur * 2 OR excluded.day > date(day, '+${FX_MAX_AGE_DAYS} days'))`;

export type FxRates = { day: string; perEur: Record<string, number> };

/** The bank's XML: `<Cube time='2026-12-24'><Cube currency='USD' rate='1.0695'/>…`. Null when it does not look like that. */
export function parseRates(xml: string): FxRates | null {
  const day = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  if (!day || !Number.isFinite(Date.parse(day))) return null;
  const perEur: Record<string, number> = {};
  for (const m of xml.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]{1,20})['"]/g)) {
    const n = Number(m[2]);
    if (Number.isFinite(n) && n > 0) perEur[m[1]] = n;
  }
  return Object.keys(perEur).length ? { day, perEur: { ...perEur, EUR: 1 } } : null;
}

/** Tests only: the local mock server, set per request like the BTC rate's (lib/btcRate.ts). */
let localSource: string | null = null;
export function setLocalFxSource(url: string | null): void {
  localSource = url && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url) ? url : null;
}

/** Fetches the rates when the last ones were fetched a while ago. False: they could not be fetched, the old ones stay. */
export async function refreshFx(db: D1Database, now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const last = await db.prepare('SELECT MAX(fetched_at) AS at FROM fx_rates').first<{ at: number | null }>();
  if (last?.at && now - last.at < REFRESH_MS) return true;
  let rates: FxRates | null = null;
  try {
    const res = await fetchImpl(localSource ?? SOURCE, { signal: AbortSignal.timeout(5000), headers: { accept: 'application/xml' } });
    const xml = res.ok ? await res.text() : '';
    if (xml.length <= MAX_FILE) rates = parseRates(xml);
  } catch { /* the old rates stay */ }
  // A day that has not come yet would never be replaced, nor grow old.
  if (!rates || Date.parse(rates.day) > now + 2 * DAY) return false;
  // Never back in time: an old copy from a cache would undo a newer rate. Nor to twice or half of what it was overnight:
  // then the last one stays, and stops counting when it is too old, unless the owner enters their own.
  await db.batch(Object.entries(rates.perEur).map(([code, rate]) => db.prepare(
    `INSERT INTO fx_rates (currency, per_eur, day, fetched_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(currency) DO UPDATE SET fetched_at = excluded.fetched_at,
       per_eur = CASE WHEN ${TAKE} THEN excluded.per_eur ELSE per_eur END, day = CASE WHEN ${TAKE} THEN excluded.day ELSE day END`,
  ).bind(code, rate, rates.day, now)));
  return true;
}

export type FxRow = { currency: string; per_eur: number; day: string };
export const fxQuery = (db: D1Database) => db.prepare('SELECT currency, per_eur, day FROM fx_rates');

/** Units of `currency` for 1 of the store currency, and the day it is for. Null: no rate, or one that is too old. */
export function fxRate(rows: readonly FxRow[], currency: string, now = Date.now()): { rate: number; day: string } | null {
  if (currency === CURRENCY) return { rate: 1, day: '' };
  const to = rows.find((r) => r.currency === currency), from = rows.find((r) => r.currency === CURRENCY);
  if (!to || !from) return null;
  const day = to.day < from.day ? to.day : from.day;
  if (now - Date.parse(day) > FX_MAX_AGE_DAYS * DAY) return null;
  return { rate: Number((to.per_eur / from.per_eur).toPrecision(8)), day };
}

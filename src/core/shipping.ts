// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Shipping zones and rates (migrations/0012_shipping.sql).
 *
 * A zone lists countries, or is the rest of the world ("*"). A country uses
 * the zone that names it, else the rest-of-the-world zone, else it can't be
 * shipped to. Rates can be limited to an order value range (after discounts),
 * e.g. "Free over 300.00", and/or to a weight range in grams, e.g. "Standard
 * up to 500 g". A product without a weight counts as 0 g. With no zones at
 * all, shipping is quoted by hand as before.
 */
import { COUNTRIES, countryCode, countryName } from './countries.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;

export const REST_OF_WORLD = '*';
export type Rate = { id: number; zoneId: number; name: string; priceCents: number; minSubtotalCents: number | null; maxSubtotalCents: number | null; minWeightG: number | null; maxWeightG: number | null; position: number };
export type Zone = { id: number; name: string; countries: string[]; position: number; rates: Rate[] };
export type QuoteRate = { id: number; name: string; priceCents: number };
export type Quote =
  | { ok: true; code: string | null; zone: Zone | null; rates: QuoteRate[] }
  | { ok: false; code: string | null; error: string };

const parseList = (t: string) => { try { const v = JSON.parse(t); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };

export async function loadZones(db: D1Database): Promise<Zone[]> {
  const [zones, rates] = await Promise.all([
    db.prepare('SELECT * FROM shipping_zones ORDER BY position, id').all<any>(),
    db.prepare('SELECT * FROM shipping_rates ORDER BY position, id').all<any>(),
  ]);
  const byZone = new Map<number, Rate[]>();
  for (const r of rates.results ?? []) {
    const rate: Rate = { id: r.id, zoneId: r.zone_id, name: r.name, priceCents: r.price_cents, minSubtotalCents: r.min_subtotal_cents, maxSubtotalCents: r.max_subtotal_cents, minWeightG: r.min_weight_g ?? null, maxWeightG: r.max_weight_g ?? null, position: r.position };
    byZone.set(rate.zoneId, [...(byZone.get(rate.zoneId) ?? []), rate]);
  }
  return (zones.results ?? []).map((z) => ({ id: z.id, name: z.name, countries: parseList(z.countries), position: z.position, rates: byZone.get(z.id) ?? [] }));
}

/** The zone a country code ships under. */
export function zoneFor(zones: Zone[], code: string | null): Zone | null {
  if (code) {
    const named = zones.find((z) => z.countries.includes(code));
    if (named) return named;
  }
  return zones.find((z) => z.countries.includes(REST_OF_WORLD)) ?? null;
}

const fits = (r: Rate, subtotal: number, weightG: number) =>
  (r.minSubtotalCents === null || subtotal >= r.minSubtotalCents) && (r.maxSubtotalCents === null || subtotal <= r.maxSubtotalCents)
  && (r.minWeightG === null || weightG >= r.minWeightG) && (r.maxWeightG === null || weightG <= r.maxWeightG);

/** Rates a zone offers for this order value and weight, cheapest first. */
export const ratesFor = (zone: Zone, subtotalCents: number, weightG = 0): Rate[] =>
  zone.rates.filter((r) => fits(r, subtotalCents, weightG)).sort((a, b) => a.priceCents - b.priceCents || a.position - b.position || a.id - b.id);

/**
 * Shipping options for a country (as typed or picked), an order value after
 * discounts, and the order's weight in grams (products without a weight
 * count as 0). A free-shipping discount makes every rate 0.
 */
export function quoteShipping(zones: Zone[], country: string, subtotalCents: number, freeShipping = false, weightG = 0): Quote {
  const code = countryCode(country);
  if (!zones.length) return { ok: true, code, zone: null, rates: [] };
  const zone = zoneFor(zones, code);
  const label = code ? countryName(code) : country.trim() || 'this country';
  if (!zone) return { ok: false, code, error: `We don’t ship to ${label} yet.` };
  const rates = ratesFor(zone, subtotalCents, weightG);
  if (!rates.length) return { ok: false, code, error: `No shipping option fits this order for ${label}. Email us and we’ll quote it.` };
  return { ok: true, code, zone, rates: rates.map((r) => ({ id: r.id, name: r.name, priceCents: freeShipping ? 0 : r.priceCents })) };
}

/** Countries the checkout offers: every country if a zone covers the rest of the world. */
export function shippableCountries(zones: Zone[]): { code: string; name: string }[] {
  if (!zones.length || zones.some((z) => z.countries.includes(REST_OF_WORLD))) return COUNTRIES;
  const set = new Set(zones.flatMap((z) => z.countries));
  return COUNTRIES.filter((c) => set.has(c.code));
}

/** "Germany, France and 3 more" for lists. */
export function describeCountries(codes: string[], max = 3): string {
  if (codes.includes(REST_OF_WORLD)) return 'Rest of the world';
  const names = codes.map(countryName);
  return names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

const SEEDED_KEY = 'shipping_zones_seeded';

/**
 * First run: turn the old two-amount setting (domestic / rest of the world)
 * into two zones, once. Deleting every zone later does not bring them back.
 */
export async function seedZones(db: D1Database, f: { domesticCountries: string[]; domesticCents: number; intlCents: number; now?: number }): Promise<void> {
  const seeded = await db.prepare('SELECT value FROM cms_settings WHERE key = ?1').bind(SEEDED_KEY).first();
  if (seeded) return;
  const existing = await db.prepare('SELECT COUNT(*) AS n FROM shipping_zones').first<{ n: number }>();
  const t = f.now ?? Date.now();
  const stmts = [db.prepare('INSERT OR IGNORE INTO cms_settings (key, value) VALUES (?1, ?2)').bind(SEEDED_KEY, String(t))];
  if (!existing?.n) {
    const codes = [...new Set(f.domesticCountries.map((c) => countryCode(c)).filter((c): c is string => !!c))];
    if (codes.length) {
      stmts.push(
        db.prepare("INSERT OR IGNORE INTO shipping_zones (id, name, countries, position, created_at) VALUES (1, ?1, ?2, 0, ?3)").bind(codes.length === 1 ? countryName(codes[0]) : 'Domestic', JSON.stringify(codes), t),
        db.prepare("INSERT INTO shipping_rates (zone_id, name, price_cents, position) SELECT 1, 'Standard', ?1, 0 WHERE NOT EXISTS (SELECT 1 FROM shipping_rates WHERE zone_id = 1)").bind(f.domesticCents),
      );
    }
    stmts.push(
      db.prepare("INSERT OR IGNORE INTO shipping_zones (id, name, countries, position, created_at) VALUES (2, 'Rest of the world', '[\"*\"]', 1, ?1)").bind(t),
      db.prepare("INSERT INTO shipping_rates (zone_id, name, price_cents, position) SELECT 2, 'Standard international', ?1, 0 WHERE NOT EXISTS (SELECT 1 FROM shipping_rates WHERE zone_id = 2)").bind(f.intlCents),
    );
  }
  await db.batch(stmts);
}

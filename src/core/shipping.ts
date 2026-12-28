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
import { ruleOf, type DeliveryTime, type LocalRule } from './localDelivery.ts';
import type { PhonePolicy } from './store.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;

export const REST_OF_WORLD = '*';
/**
 * How a rate delivers (migrations/0054): to the buyer's street address, picked up from the shop, or to a
 * parcel locker or parcel shop whose id the buyer types instead of a street address.
 */
export type RateKind = 'ship' | 'pickup' | 'locker';
export const RATE_KINDS: readonly RateKind[] = ['ship', 'pickup', 'locker'];
export const parseRateKind = (v: unknown): RateKind => (RATE_KINDS as readonly unknown[]).includes(v) ? (v as RateKind) : 'ship';
/** A zone's phone rule: '' follows the store-wide setting; 'optional' and 'off' ask for less. */
export type ZonePhone = '' | 'optional' | 'off';
export const parseZonePhone = (v: unknown): ZonePhone => (v === 'optional' || v === 'off' ? v : '');
/**
 * A rate as the checkout may see it. `area` is the pickup area the merchant wrote (public, '' unless pickup).
 * The pickup address and instructions are deliberately NOT here: they are read only by pickupDetails, and only
 * once an order is paid, so nothing that serves the storefront, the API or a webhook can hold them by accident.
 */
/** A rate priced by a carrier (lib/parcels/rates.ts). `priceCents` is then the price used when the carrier gives none. */
export type LiveRate = { carrier: string; service: string; markupBps: number; markupCents: number };
/**
 * `local`: a rate for the shop's own deliveries (core/localDelivery.ts). `localState` is written by lib/localDelivery.ts
 * withLocalRates for one buyer: the open times ([] when none are asked), or why it can't be offered. Without it a local
 * rate is never offered.
 */
export type Rate = { id: number; zoneId: number; name: string; priceCents: number; minSubtotalCents: number | null; maxSubtotalCents: number | null; minWeightG: number | null; maxWeightG: number | null; position: number; kind: RateKind; area: string; live?: LiveRate ; local?: LocalRule; localState?: DeliveryTime[] | 'ask' | 'far' | 'full' };
export type Zone = { id: number; name: string; countries: string[]; position: number; phone: ZonePhone; rates: Rate[] };
/** `live` (only ever present as true): the price comes from a carrier, so checkout must send back the price it showed. */
export type QuoteRate = { id: number; name: string; priceCents: number; kind: RateKind; area: string; live?: true; /** The shop's own delivery: the times to pick from, [] when none are asked. */ local?: DeliveryTime[] };
export type Quote =
  | { ok: true; code: string | null; zone: Zone | null; rates: QuoteRate[] }
  | { ok: false; code: string | null; error: string; zone?: Zone | null };

const PHONE_RANK: Record<PhonePolicy, number> = { off: 0, optional: 1, required: 2 };
/**
 * The phone rule for an order in this zone: the store-wide setting, made less strict by the zone's own.
 * A zone can only ask for less, never more: a store that does not ask for a phone never asks in any zone.
 */
export function zonePhonePolicy(store: PhonePolicy, zone: ZonePhone | null | undefined): PhonePolicy {
  if (!zone) return store;
  return PHONE_RANK[zone] < PHONE_RANK[store] ? zone : store;
}

/** The rate an order gets when the buyer picked none: the cheapest one that ships to an address, never a pickup, a locker or the shop's own delivery. */
export const defaultRate = <T extends { kind: RateKind; local?: unknown }>(rates: T[]): T | null => rates.find((r) => r.kind === 'ship' && !r.local) ?? null;

/** Worded again in the buyer's language by shop.js. */
export const LOCAL_ASK = 'Enter your postal code to see if we deliver to you.';
export const LOCAL_FAR = 'We don’t deliver to this postal code.';
export const LOCAL_FULL = 'No delivery time is free right now. Try again later or email us.';
/** The buyer's postal code decides what this zone offers. */
export const asksPostalCode = (zone: Zone | null | undefined) => !!zone?.rates.some((r) => r.local);

const parseList = (t: string) => { try { const v = JSON.parse(t); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };

export async function loadZones(db: D1Database): Promise<Zone[]> {
  // Named columns: the pickup address and instructions are never loaded with the zones.
  const [zones, rates] = await Promise.all([
    db.prepare('SELECT id, name, countries, position, phone FROM shipping_zones ORDER BY position, id').all<any>(),
    db.prepare(`SELECT id, zone_id, name, price_cents, min_subtotal_cents, max_subtotal_cents, min_weight_g, max_weight_g, position, kind, pickup_area,
      live_carrier, live_service, live_markup_bps, live_markup_cents, local_codes, local_windows, local_notice_h, local_days, local_closed FROM shipping_rates ORDER BY position, id`).all<any>(),
  ]);
  const byZone = new Map<number, Rate[]>();
  for (const r of rates.results ?? []) {
    const rate: Rate = { id: r.id, zoneId: r.zone_id, name: r.name, priceCents: r.price_cents, minSubtotalCents: r.min_subtotal_cents, maxSubtotalCents: r.max_subtotal_cents, minWeightG: r.min_weight_g ?? null, maxWeightG: r.max_weight_g ?? null, position: r.position, kind: parseRateKind(r.kind), area: r.kind === 'pickup' ? String(r.pickup_area ?? '') : '',
      ...(r.local_codes ? { local: ruleOf(r) } : {}),
      ...(r.live_carrier ? { live: { carrier: r.live_carrier, service: r.live_service, markupBps: r.live_markup_bps, markupCents: r.live_markup_cents } } : {}) };
    byZone.set(rate.zoneId, [...(byZone.get(rate.zoneId) ?? []), rate]);
  }
  return (zones.results ?? []).map((z) => ({ id: z.id, name: z.name, countries: parseList(z.countries), position: z.position, phone: parseZonePhone(z.phone), rates: byZone.get(z.id) ?? [] }));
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
  zone.rates.filter((r) => fits(r, subtotalCents, weightG) && (!r.local || Array.isArray(r.localState))).sort((a, b) => a.priceCents - b.priceCents || a.position - b.position || a.id - b.id);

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
  // Only the shop's own delivery could reach them: say what is missing.
  const own = rates.length ? [] : zone.rates.filter((r) => r.local && fits(r, subtotalCents, weightG)).map((r) => r.localState);
  if (own.includes('ask')) return { ok: false, code, zone, error: LOCAL_ASK };
  if (own.includes('full')) return { ok: false, code, zone, error: LOCAL_FULL };
  // With other rates in the zone, it is the order that fits none of them.
  if (own.includes('far') && zone.rates.every((r) => r.local)) return { ok: false, code, zone, error: LOCAL_FAR };
  if (!rates.length) return { ok: false, code, error: `No shipping option fits this order for ${label}. Email us and we’ll quote it.` };
  return { ok: true, code, zone, rates: rates.map((r) => ({ id: r.id, name: r.name, priceCents: freeShipping ? 0 : r.priceCents, kind: r.kind, area: r.area, ...(r.live ? { live: true as const } : {}), ...(Array.isArray(r.localState) ? { local: r.localState } : {}) })) };
}

/**
 * What free shipping would save on this order: the price of the picked rate (or
 * the default one). 0 when nothing is quoted. For weighing discounts that don't
 * combine with free shipping (core/discounts.ts).
 */
export function freeShippingValue(zones: Zone[], country: string, goodsCents: number, weightG: number, rateId: number | null, addressOnly: boolean): number {
  const quote = quoteShipping(zones, country, goodsCents, false, weightG);
  if (!quote.ok) return 0;
  const rates = addressOnly ? quote.rates.filter((r) => r.kind === 'ship' && !r.local) : quote.rates;
  return (rates.find((r) => r.id === rateId) ?? defaultRate(rates))?.priceCents ?? 0;
}

/** What the buyer of a paid pickup order is told: where and how to collect it. */
export type PickupDetails = { area: string; address: string; instructions: string };

/**
 * The hidden part of a pickup rate. Call it only for an order that is paid (lib/pickup.ts pickupFor is the one
 * caller, and checks that): nothing else reads these columns. Null when the rate is gone or no longer a pickup.
 */
export async function pickupDetails(db: D1Database, rateId: number | null | undefined): Promise<PickupDetails | null> {
  if (!rateId) return null;
  const r = await db.prepare("SELECT pickup_area, pickup_address, pickup_instructions FROM shipping_rates WHERE id = ?1 AND kind = 'pickup'")
    .bind(rateId).first<{ pickup_area: string; pickup_address: string; pickup_instructions: string }>();
  return r ? { area: r.pickup_area, address: r.pickup_address, instructions: r.pickup_instructions } : null;
}

/** For the admin's zone form only: the hidden pickup fields of a zone's rates, by rate id. */
export async function zonePickupFields(db: D1Database, zoneId: number): Promise<Map<number, { address: string; instructions: string }>> {
  const { results } = await db.prepare("SELECT id, pickup_address, pickup_instructions FROM shipping_rates WHERE zone_id = ?1 AND kind = 'pickup'").bind(zoneId)
    .all<{ id: number; pickup_address: string; pickup_instructions: string }>();
  return new Map((results ?? []).map((r) => [r.id, { address: r.pickup_address, instructions: r.pickup_instructions }]));
}

/** The public part of a pickup rate: its area. Safe before payment. */
export async function pickupArea(db: D1Database, rateId: number | null | undefined): Promise<string | null> {
  if (!rateId) return null;
  const r = await db.prepare("SELECT pickup_area FROM shipping_rates WHERE id = ?1 AND kind = 'pickup'").bind(rateId).first<{ pickup_area: string }>();
  return r ? r.pickup_area : null;
}

/** Pickup codes: no 0/O, 1/I/L or 5/S, so they read out loud and type without mistakes. */
export const PICKUP_CODE_ALPHABET = 'ABCDEFGHJKMNPQRTUVWXYZ2346789';
export const PICKUP_CODE_LENGTH = 6;
export const PICKUP_CODE_RE = new RegExp(`^[${PICKUP_CODE_ALPHABET}]{${PICKUP_CODE_LENGTH}}$`);

/** A new pickup code, uniformly random (rejection sampling). Uniqueness is the database's job (orders_pickup_code). */
export function newPickupCode(): string {
  const n = PICKUP_CODE_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = '';
  while (out.length < PICKUP_CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < limit && out.length < PICKUP_CODE_LENGTH) out += PICKUP_CODE_ALPHABET[b % n];
    }
  }
  return out;
}

/** "K7Q4MX" as typed by staff: case and spaces ignored. */
export const normalizePickupCode = (v: string) => v.replace(/[\s-]+/g, '').toUpperCase();

/** The blind-index input of a pickup code, so it never collides with an email's index. */
export const pickupCodeIndexInput = (code: string) => `pickup:${normalizePickupCode(code)}`;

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

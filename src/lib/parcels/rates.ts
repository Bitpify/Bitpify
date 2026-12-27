// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Live carrier prices at checkout.
 *
 * One rule keeps the price shown and the price charged the same: the checkout preview (routes/api.ts) and the order
 * (core/placeOrder.ts) both pass their zones through `withLiveRates`, which writes the carrier's price into the rate,
 * and everything after that works on ordinary rates. The answer is kept for some minutes, so the order normally gets
 * the one the buyer saw; the browser also sends that price back, and the order is refused when it is no longer it.
 *
 * Code that doesn't call this (subscription renewals, staff orders, exchanges) sees the rate's own price, the one the
 * shop entered for when the carrier doesn't answer. So does every rate whose carrier is off, not set up, in its test
 * environment, answering in another currency, or in another country.
 */
import type { Env } from '../../types';
import { chosenPrice, CURRENCY, resolveKey, splitKey, type Product } from '../../core/catalog';
import { countryCode } from '../../core/countries';
import { zoneFor, type LiveRate, type Zone } from '../../core/shipping';
import { carrierApi, serviceOf } from './index';
import { cityKey } from './novaposhta';
import { parseCarrierSettings, type CarrierSettings } from './settings';
import type { CarrierCtx } from './types';

type D1Database = import('@cloudflare/workers-types').D1Database;

/** The buyer waits for this, all lookups of one rate together. */
export const QUOTE_TIMEOUT_MS = 3000;
export const QUOTE_TTL_MS = 10 * 60_000;
/** After no price: don't make every buyer wait for a carrier that is down. */
export const QUOTE_RETRY_MS = 60_000;

/** The parcel of these lines: weight (products without one count as the shop's default) and value before discounts. */
export function parcelOf(products: Iterable<Product>, lines: { slug: string; quantity: number; amount?: number }[], settings: CarrierSettings): { weightG: number; valueCents: number } {
  const bySlug = new Map([...products].map((p) => [p.slug, p]));
  let weightG = 0, valueCents = 0;
  for (const l of lines) {
    const p = bySlug.get(splitKey(l.slug).slug);
    const item = p ? resolveKey(p, l.slug) : null;
    if (!p || !item || p.kind === 'digital') continue;
    weightG += l.quantity * (p.weightG || p.bundle?.weightG || settings.parcel.itemWeightG);
    const chosen = l.amount === undefined ? null : chosenPrice(p, l.slug, l.amount);
    valueCents += l.quantity * (chosen ? (chosen.ok ? chosen.unitCents : 0) : item.priceCents);
  }
  // Rounded up, so a cart that changes by a few grams or cents asks the same question.
  return { weightG: Math.max(100, Math.ceil(weightG / 100) * 100), valueCents: Math.ceil(valueCents / 10_000) * 10_000 };
}

export const markedUp = (cents: number, l: Pick<LiveRate, 'markupBps' | 'markupCents'>) => Math.round((cents * (10_000 + l.markupBps)) / 10_000) + l.markupCents;

async function quoteKey(parts: unknown[]): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface LiveQuestion {
  db: D1Database;
  env: Env;
  zones: Zone[];
  /** Settings.carrier_settings. */
  settings: string;
  country: string;
  city: string;
  postalCode?: string;
  products: Iterable<Product>;
  lines: { slug: string; quantity: number; amount?: number }[];
  fetchImpl?: typeof fetch;
  /** Called once before the first question that isn't answered from the kept prices; false = use the rate's own price. */
  mayAsk?: () => Promise<boolean>;
  /** Tests. */
  currency?: string;
  timeoutMs?: number;
}

/** The zones with the carriers' prices filled in for the buyer's zone. A shop without live rates gets its zones back untouched. */
export async function withLiveRates(q: LiveQuestion): Promise<Zone[]> {
  const code = countryCode(q.country);
  const zone = q.zones.length ? zoneFor(q.zones, code) : null;
  if (!zone?.rates.some((r) => r.live)) return q.zones;
  const settings = parseCarrierSettings(q.settings);
  const ctx: CarrierCtx = { env: q.env, settings, fetchImpl: q.fetchImpl ?? fetch, timeoutMs: q.timeoutMs ?? QUOTE_TIMEOUT_MS };
  const parcel = parcelOf(q.products, q.lines, settings);
  const { lengthCm, widthCm, heightCm } = settings.parcel;
  const currency = q.currency ?? CURRENCY;
  let asked: Promise<boolean> | null = null;
  const mayAsk = () => (asked ??= q.mayAsk ? q.mayAsk() : Promise.resolve(true));

  const rates = await Promise.all(zone.rates.map(async (r) => {
    if (!r.live) return r;
    const api = carrierApi(r.live.carrier);
    const service = serviceOf(api, r.live.service);
    if (!api?.quote || !service || service.rateKind !== r.kind || (api.currency && api.currency !== currency) || !code || (api.country && api.country !== code) || api.missing(ctx) || api.testMode?.(settings)) return r;
    const worldwide = !api.country;
    const city = api.priceNeedsCity ? cityKey(q.city) : '';
    if (api.priceNeedsCity && !city) return r;
    const postalCode = worldwide ? (q.postalCode ?? '').trim().toUpperCase().slice(0, 12) : '';
    if (worldwide && !postalCode) return r;
    const where = worldwide ? [code, postalCode, currency, settings.sender.country, settings.sender.postalCode, settings.sender.city, settings.sender.state, ...(api.priceKey?.(settings) ?? [])] : [];
    const cents = await price(q.db, [api.id, service.id, city, parcel, lengthCm, widthCm, heightCm, settings.novaPoshta.cityRef, settings.inpost.organization, ...where], mayAsk, async () => {
      const got = await withDeadline(api.quote!(ctx, { service: service.id, parcel: { weightG: parcel.weightG, lengthCm, widthCm, heightCm }, city: q.city, country: code, postalCode, currency, valueCents: parcel.valueCents }), q.timeoutMs ?? QUOTE_TIMEOUT_MS);
      const p = typeof got === 'number' ? { cents: got, currency: api.currency } : got;
      // The shop has no exchange rate to go by: a price in another currency is no price.
      return p.currency === currency ? p.cents : null;
    });
    return cents === null ? r : { ...r, priceCents: markedUp(cents, r.live) };
  }));
  return q.zones.map((z) => (z === zone ? { ...z, rates } : z));
}

/** A question can take several calls: this bounds them together. */
async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('timeout')), ms); })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** The kept answer, or a new one. Null = no price: the rate's own price is used. */
async function price(db: D1Database, question: unknown[], mayAsk: () => Promise<boolean>, ask: () => Promise<number | null>): Promise<number | null> {
  const key = await quoteKey(question);
  const kept = await db.prepare('SELECT price_cents FROM carrier_quotes WHERE key = ?1 AND expires_at > ?2').bind(key, Date.now()).first<{ price_cents: number | null }>();
  if (kept) return kept.price_cents;
  if (!(await mayAsk())) return null;
  let cents: number | null = null;
  try { cents = await ask(); } catch (e) { console.warn('carrier price: none', String(question[0]), e instanceof Error ? e.constructor.name : 'Error'); }
  const at = Date.now();
  // Two buyers asking at once: the first answer stays, and both use it.
  await db.batch([
    db.prepare('DELETE FROM carrier_quotes WHERE expires_at <= ?1').bind(at),
    db.prepare('INSERT INTO carrier_quotes (key, price_cents, expires_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO NOTHING').bind(key, cents, at + (cents === null ? QUOTE_RETRY_MS : QUOTE_TTL_MS)),
  ]);
  const now = await db.prepare('SELECT price_cents FROM carrier_quotes WHERE key = ?1').bind(key).first<{ price_cents: number | null }>();
  return now ? now.price_cents : cents;
}

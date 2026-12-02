// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Per-country VAT with tax-inclusive prices (core/vat.ts).
 *
 * Listed prices already contain the tax: the stored cents ARE the gross, so
 * VAT is an accounting layer — it never changes a subtotal, a discount, a
 * shipping quote or an invoice total. The taxable base is each line after
 * the order-wide discount is allocated to lines (largest-remainder, so the
 * allocation is exact and deterministic); shipping is taxed at the order's
 * rate. Rounding is per line: net = round(base·10⁴/(10⁴+bps)), vat = base − net.
 *
 * The rate is resolved from the buyer's shipping country at order time and
 * stamped on the row (rate + cents), so later rate changes never rewrite
 * past receipts. A country with no row, or rate 0, is untaxed.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { countryCode } from './countries.ts';

export type TaxRate = { country: string; rateBps: number };

/** How the shop handles VAT (Settings → Taxes). */
export type TaxMode = 'off' | 'inclusive' | 'exclusive';

/** The configured mode; anything unexpected reads as off. */
export function taxMode(s: { tax_mode?: string } | null | undefined): TaxMode {
  const v = (s?.tax_mode ?? '').trim().toLowerCase();
  return v === 'inclusive' || v === 'exclusive' ? v : 'off';
}

/** All configured rates, ISO code → basis points. */
export async function loadTaxRates(db: D1Database): Promise<TaxRate[]> {
  const { results } = await db
    .prepare('SELECT country, rate_bps FROM tax_rates ORDER BY country')
    .all<{ country: string; rate_bps: number }>();
  return (results ?? []).filter((r) => /^[A-Z]{2}$/.test(r.country)).map((r) => ({ country: r.country, rateBps: Number(r.rate_bps) }));
}

/** The rate for a buyer country, by name or ISO code. No row or no match: 0. */
export function taxRateFor(rates: TaxRate[], country: string | null | undefined): number {
  const code = countryCode(country);
  if (!code) return 0;
  return rates.find((r) => r.country === code)?.rateBps ?? 0;
}

/** VAT included in a tax-inclusive gross amount, in cents. */
export function vatOf(grossCents: number, rateBps: number): number {
  if (rateBps <= 0 || grossCents <= 0) return 0;
  const net = Math.round((grossCents * 10_000) / (10_000 + rateBps));
  return grossCents - net;
}

/**
 * An order-wide discount split across lines, proportional to each line's
 * gross, whole cents, largest remainders first. Never exceeds the discount
 * and never makes a line negative; the shares always sum to the (capped)
 * discount exactly.
 */
export function allocateDiscount(lineCents: number[], discountCents: number): number[] {
  const total = lineCents.reduce((a, b) => a + b, 0);
  const out = lineCents.map(() => 0);
  const cap = Math.min(Math.floor(discountCents), total);
  if (cap <= 0 || total <= 0) return out;
  const shares = lineCents.map((c) => (cap * c) / total);
  out.forEach((_, i) => (out[i] = Math.floor(shares[i])));
  let left = cap - out.reduce((a, b) => a + b, 0);
  const byRemainder = shares
    .map((s, i) => [s - Math.floor(s), i] as const)
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0 && k < byRemainder.length; k++, left--) out[byRemainder[k][1]]++;
  return out;
}

export type OrderVat = { rateBps: number; vatCents: number; netCents: number };

/**
 * The VAT included in an order's invoiced shape: every line after its share
 * of the discount, plus shipping, all at one rate. vatCents + netCents equal
 * the gross (post-discount goods + shipping) exactly.
 */
export function orderVat(lineCents: number[], discountCents: number, shippingCents: number, rateBps: number): OrderVat {
  const gross = lineCents.reduce((a, b) => a + b, 0) - Math.min(discountCents, lineCents.reduce((a, b) => a + b, 0)) + Math.max(0, shippingCents);
  if (rateBps <= 0) return { rateBps: 0, vatCents: 0, netCents: gross };
  if (gross <= 0) return { rateBps, vatCents: 0, netCents: gross };
  const alloc = allocateDiscount(lineCents, discountCents);
  let vat = 0;
  let net = 0;
  lineCents.forEach((c, i) => {
    const base = Math.max(0, c - alloc[i]);
    const v = vatOf(base, rateBps);
    vat += v;
    net += base - v;
  });
  const shipVat = vatOf(Math.max(0, shippingCents), rateBps);
  vat += shipVat;
  net += Math.max(0, shippingCents) - shipVat;
  return { rateBps, vatCents: vat, netCents: net };
}

/** 1900 → "19%", 550 → "5.5%", 0 → "0%". For display only. */
export function formatRate(rateBps: number): string {
  const pct = (rateBps / 100).toString();
  return `${pct.replace(/\.0$/, "")}%`;
}

/**
 * The VAT of a would-be order, resolved from its buyer's country and the
 * shop's mode. 'off' returns an untaxed OrderVat whatever the rates say;
 * 'inclusive' extracts the tax the totals already contain; 'exclusive' is
 * the tax added on top of pre-tax prices.
 */
export function orderVatForCountry(
  rates: TaxRate[],
  mode: TaxMode,
  country: string | null | undefined,
  lineCents: number[],
  discountCents: number,
  shippingCents: number,
): OrderVat {
  if (mode === 'off') return orderVat(lineCents, discountCents, shippingCents, 0);
  const rateBps = taxRateFor(rates, country);
  return mode === 'exclusive'
    ? orderVatAdded(lineCents, discountCents, shippingCents, rateBps)
    : orderVat(lineCents, discountCents, shippingCents, rateBps);
}

/**
 * The VAT of an order's invoiced shape in tax-EXCLUSIVE mode: prices are
 * pre-tax, so the tax is added on top — Shopify's default display. vatCents
 * is what the invoice total grows by; netCents is the pre-tax base.
 */
export function orderVatAdded(lineCents: number[], discountCents: number, shippingCents: number, rateBps: number): OrderVat {
  const net = lineCents.reduce((a, b) => a + b, 0) - Math.min(discountCents, lineCents.reduce((a, b) => a + b, 0)) + Math.max(0, shippingCents);
  if (rateBps <= 0) return { rateBps: 0, vatCents: 0, netCents: net };
  if (net <= 0) return { rateBps, vatCents: 0, netCents: net };
  const alloc = allocateDiscount(lineCents, discountCents);
  let vat = 0;
  lineCents.forEach((c, i) => {
    vat += Math.round((Math.max(0, c - alloc[i]) * rateBps) / 10_000);
  });
  vat += Math.round((Math.max(0, shippingCents) * rateBps) / 10_000);
  return { rateBps, vatCents: vat, netCents: net };
}

/**
 * Stamp the rate, VAT and mode of an order's current shape onto its row, so a
 * receipt always renders the way the order was sold. mode '' = untaxed.
 */
export async function stampOrderVat(
  db: D1Database,
  orderId: string,
  vat: OrderVat,
  mode: TaxMode,
): Promise<void> {
  await db.prepare('UPDATE orders SET vat_rate_bps = ?2, vat_cents = ?3, vat_mode = ?4 WHERE id = ?1')
    .bind(orderId, vat.rateBps, vat.vatCents, mode === 'off' ? null : mode).run();
}

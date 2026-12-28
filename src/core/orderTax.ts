// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The VAT of an order whose lines can have different rates, and of a sale under reverse charge. core/vat.ts holds the
 * arithmetic of one rate; with one rate this gives the same cents.
 *
 * - Rates: the delivery country's standard rate, or the rate of the product's tax class there.
 * - Rounding is per line, after the line's share of the discount, and once per rate for shipping.
 * - Discounts: with one rate, spread over the lines by value. With several, what a price rule took off a line stays on
 *   that line and the rest is spread by value.
 * - Shipping follows the goods: it is split over the rates in proportion to what the goods at each rate cost.
 * - Reverse charge: no VAT. Prices listed with VAT are reduced by the VAT they contain (`reliefCents` for the goods;
 *   shipping is stored net from the start), so the buyer pays the net price.
 *
 * All of it is worked out once, when the order is placed, and stored on the order and its lines (migrations/0074).
 * Anything that changes the order later starts from what is stored (`stampedTerms`), never from today's settings.
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { countryCode } from './countries.ts';
import { splitKey } from './catalog.ts';
import { dutyOf, netsOf, orderDutyTerms } from './duties.ts';
import { allocateDiscount, formatRate, vatOf, type TaxMode } from './vat.ts';

export type TaxTerms = {
  mode: TaxMode;
  /** ISO code the rates are for; '' when the country is not known. */
  country: string;
  stdBps: number;
  /** Rate by order line key. A line without one has the standard rate. */
  rates: Record<string, number>;
  reverse: boolean;
};

/** `cents` before discounts, 0 for a gift card (it carries no VAT). `breakCents`: what a price rule took off it. */
/** `extraCents`: the line's add-ons (core/addons.ts). Taxed at the line's rate, never discounted. */
export type TaxLine = { slug: string; cents: number; breakCents?: number; extraCents?: number };
const valueOf = (l: TaxLine) => Math.max(0, l.cents) + Math.max(0, l.extraCents ?? 0);

/** Net and VAT at one rate, goods and shipping together. */
export type VatBand = { rate: number; net: number; vat: number };

export type OrderTax = {
  /** The highest rate on the order. 0 under reverse charge. */
  rateBps: number;
  vatCents: number;
  netCents: number;
  /** VAT taken out of the listed prices of the goods (reverse charge, prices listed with VAT). */
  reliefCents: number;
  bands: VatBand[];
  /** `paidCents`: what the buyer pays for the line, VAT included where charged. */
  lines: { slug: string; rateBps: number; vatCents: number; paidCents: number }[];
};

export const NO_TAX: TaxTerms = { mode: 'off', country: '', stdBps: 0, rates: {}, reverse: false };

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const rateOf = (t: TaxTerms, slug: string) => (t.mode === 'off' ? 0 : t.rates[slug] ?? t.stdBps);
const vatAt = (mode: TaxMode, cents: number, bps: number) => (mode === 'exclusive' ? Math.round((Math.max(0, cents) * bps) / 10_000) : vatOf(cents, bps));

/** Whole cents of `total` in proportion to `weights`, largest remainders first; the shares add up exactly. */
export function apportion(total: number, weights: number[]): number[] {
  const all = sum(weights);
  if (total <= 0 || all <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / all);
  const out = exact.map(Math.floor);
  let left = total - sum(out);
  for (const [, i] of exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1])) {
    if (left-- <= 0) break;
    out[i]++;
  }
  return out;
}

/** The distinct rates of the lines that carry VAT, highest first; the standard rate when none does. */
function ratesOf(t: TaxTerms, lines: TaxLine[]): number[] {
  const set = [...new Set(lines.filter((l) => valueOf(l) > 0).map((l) => rateOf(t, l.slug)))].sort((a, b) => b - a);
  return set.length ? set : [t.mode === 'off' ? 0 : t.stdBps];
}

/** One rate and no reverse charge: the arithmetic from before tax classes applies as it is. */
export const singleRate = (t: TaxTerms, lines: TaxLine[]): boolean => !t.reverse && ratesOf(t, lines).length === 1;

/** Each line after its share of the discount, add-ons included. */
function bases(t: TaxTerms, lines: TaxLine[], discountCents: number): number[] {
  const cents = lines.map((l) => Math.max(0, l.cents));
  const full = lines.map((l) => Math.max(0, l.extraCents ?? 0));
  // Only an exchange's credit can be worth more than the products; the rest of it then pays for the add-ons.
  const over = allocateDiscount(full, Math.max(0, discountCents - sum(cents)));
  const extra = full.map((c, i) => c - over[i]);
  const own = lines.map((l, i) => Math.min(cents[i], Math.max(0, l.breakCents ?? 0)));
  if (ratesOf(t, lines).length > 1 && sum(own) > 0 && sum(own) <= discountCents) {
    const rest = cents.map((c, i) => c - own[i]);
    const share = allocateDiscount(rest, discountCents - sum(own));
    return rest.map((c, i) => c - share[i] + extra[i]);
  }
  const share = allocateDiscount(cents, discountCents);
  return cents.map((c, i) => c - share[i] + extra[i]);
}

/** Shipping per rate, in the order of `rates`. Goods that cost nothing: all of it at the highest rate. */
function shippingShares(t: TaxTerms, lines: TaxLine[], base: number[], rates: number[], shippingCents: number): number[] {
  const ship = Math.max(0, shippingCents);
  const goods = rates.map((r) => sum(base.filter((_, i) => valueOf(lines[i]) > 0 && rateOf(t, lines[i].slug) === r)));
  return sum(goods) > 0 ? apportion(ship, goods) : rates.map((_, i) => (i === 0 ? ship : 0));
}

/**
 * What the buyer pays for shipping that is listed at `shippingCents`: the same, except under reverse charge in a shop
 * whose prices include VAT, where the VAT in it comes off.
 */
export function netShipping(t: TaxTerms, lines: TaxLine[], discountCents: number, shippingCents: number): number {
  if (!t.reverse || t.mode !== 'inclusive') return shippingCents;
  const rates = ratesOf(t, lines);
  const shares = shippingShares(t, lines, bases(t, lines, discountCents), rates, shippingCents);
  return shippingCents - sum(shares.map((c, i) => vatOf(c, rates[i])));
}

/** `shippingCents` is what the buyer pays for shipping (`netShipping` under reverse charge). */
export function orderTax(t: TaxTerms, lines: TaxLine[], discountCents: number, shippingCents: number): OrderTax {
  const base = bases(t, lines, discountCents);
  const rates = ratesOf(t, lines);
  const shares = shippingShares(t, lines, base, rates, shippingCents);
  const lineVat = base.map((b, i) => vatAt(t.mode, b, rateOf(t, lines[i].slug)));
  const added = t.mode === 'exclusive';
  const gross = sum(base) + Math.max(0, shippingCents);
  const paid = base.map((b, i) => (t.reverse ? (added ? b : b - lineVat[i]) : added ? b + lineVat[i] : b));
  const out = lines.map((l, i) => ({ slug: l.slug, rateBps: rateOf(t, l.slug), vatCents: lineVat[i], paidCents: paid[i] }));
  if (t.reverse) {
    const reliefCents = added ? 0 : sum(lineVat);
    const netCents = gross - reliefCents;
    return { rateBps: 0, vatCents: 0, netCents, reliefCents, bands: [{ rate: 0, net: netCents, vat: 0 }], lines: out };
  }
  const bands = rates.map((rate, k) => {
    const mine = lines.map((l, i) => ({ l, i })).filter(({ l }) => valueOf(l) > 0 && rateOf(t, l.slug) === rate);
    const vat = sum(mine.map(({ i }) => lineVat[i])) + vatAt(t.mode, shares[k], rate);
    const taken = sum(mine.map(({ i }) => base[i])) + shares[k];
    return { rate, net: added ? taken : taken - vat, vat };
  });
  const vatCents = sum(bands.map((b) => b.vat));
  return { rateBps: rates[0], vatCents, netCents: added ? gross : gross - vatCents, reliefCents: 0, bands: t.mode === 'off' ? [] : bands, lines: out };
}

/** What the invoice adds on top of the order total and shipping. */
export const vatOnTop = (t: TaxTerms, tax: OrderTax): number => (t.mode === 'exclusive' ? tax.vatCents : 0);

// ── Today's rates ───────────────────────────────────────────────────────
export type TaxClass = { id: string; name: string; fallbackBps: number | null; rates: Record<string, number> };

export async function loadTaxClasses(db: D1Database): Promise<TaxClass[]> {
  const [classes, rates] = await db.batch<any>([
    db.prepare('SELECT id, name, fallback_bps FROM tax_classes ORDER BY created_at, id'),
    db.prepare('SELECT class_id, country, rate_bps FROM tax_class_rates'),
  ]);
  return (classes.results as { id: string; name: string; fallback_bps: number | null }[]).map((k) => ({
    id: k.id, name: k.name, fallbackBps: k.fallback_bps,
    rates: Object.fromEntries((rates.results as { class_id: string; country: string; rate_bps: number }[]).filter((r) => r.class_id === k.id).map((r) => [r.country, r.rate_bps])),
  }));
}

/**
 * The terms of a new sale: the rate of each line key in this country today. A country without a standard rate is not
 * taxed. A class without a rate for the country uses its own fallback, or the standard rate, so a missing rate never
 * means no VAT.
 */
export async function taxTermsFor(
  db: D1Database,
  input: { mode: TaxMode; country: string | null | undefined; slugs: string[]; reverse?: boolean },
): Promise<TaxTerms> {
  if (input.mode === 'off') return NO_TAX;
  const country = countryCode(input.country) ?? '';
  const [std, classed] = await db.batch<any>([
    db.prepare('SELECT rate_bps FROM tax_rates WHERE country = ?1').bind(country),
    db.prepare(
      `SELECT p.slug, COALESCE(r.rate_bps, k.fallback_bps) AS bps FROM products p JOIN tax_classes k ON k.id = p.tax_class
         LEFT JOIN tax_class_rates r ON r.class_id = k.id AND r.country = ?1
        WHERE p.slug IN (SELECT value FROM json_each(?2))`,
    ).bind(country, JSON.stringify([...new Set(input.slugs.map((s) => splitKey(s).slug))])),
  ]);
  const stdBps = Number((std.results[0] as { rate_bps: number } | undefined)?.rate_bps ?? 0);
  const byProduct = new Map((classed.results as { slug: string; bps: number | null }[]).map((r) => [r.slug, r.bps]));
  return {
    mode: input.mode, country, stdBps, reverse: !!input.reverse,
    rates: Object.fromEntries(input.slugs.map((s) => [s, stdBps ? byProduct.get(splitKey(s).slug) ?? stdBps : 0])),
  };
}

// ── What an order was sold with ─────────────────────────────────────────
type StampedOrder = {
  vat_country?: string | null; vat_std_bps?: number | null; vat_mode?: string | null; vat_reverse?: number | null; vat_relief_cents?: number | null;
};
type StampedLine = { slug: string; line_cents: number; addon_cents?: number; break_cents?: number | null; giftCard?: boolean; vat_rate_bps?: number | null };

export const taxLinesOf = (lines: readonly StampedLine[]): TaxLine[] =>
  lines.map((l) => ({ slug: l.slug, cents: l.giftCard ? 0 : l.line_cents, breakCents: l.break_cents ?? 0, extraCents: l.addon_cents ?? 0 }));

/** The terms an order was sold with, or null for one from before they were stored (or sold without VAT). */
export function stampedTerms(o: StampedOrder, lines: readonly StampedLine[]): TaxTerms | null {
  if (o.vat_country == null) return null;
  const stdBps = o.vat_std_bps ?? 0;
  return {
    mode: o.vat_mode === 'exclusive' ? 'exclusive' : 'inclusive', country: o.vat_country, stdBps, reverse: o.vat_reverse === 1,
    rates: Object.fromEntries(lines.map((l) => [l.slug, l.vat_rate_bps ?? stdBps])),
  };
}

/** Adds lines to an order's own terms: a product with the standard rate gets the order's, one with a tax class its class's. */
export async function extendTerms(db: D1Database, t: TaxTerms, slugs: string[]): Promise<TaxTerms> {
  const fresh = slugs.filter((s) => !Object.hasOwn(t.rates, s));
  if (!fresh.length || !t.stdBps) return t;
  const { results } = await db.prepare(
    `SELECT p.slug, COALESCE(r.rate_bps, k.fallback_bps) AS bps FROM products p JOIN tax_classes k ON k.id = p.tax_class
       LEFT JOIN tax_class_rates r ON r.class_id = k.id AND r.country = ?1 WHERE p.slug IN (SELECT value FROM json_each(?2))`,
  ).bind(t.country, JSON.stringify(fresh.map((s) => splitKey(s).slug))).all<{ slug: string; bps: number | null }>();
  const byProduct = new Map((results ?? []).map((r) => [r.slug, r.bps]));
  return { ...t, rates: { ...t.rates, ...Object.fromEntries(fresh.map((s) => [s, byProduct.get(splitKey(s).slug) ?? t.stdBps])) } };
}

/**
 * The VAT of an order that is about to be invoiced. It keeps the terms it was sold with, while it still goes to the
 * country they are for; otherwise (an order from before terms were stored, or one whose country was changed) it is
 * worked out from today's rates, never under reverse charge. `totalCents` is the order's total under these terms.
 */
export async function invoiceTax(
  db: D1Database, todayMode: TaxMode,
  o: StampedOrder & { buyer_country: string | null; discount_cents: number | null; total_cents: number; duty_cents?: number | null; duty_terms?: string | null },
  lines: readonly StampedLine[], shippingCents: number,
): Promise<{ terms: TaxTerms; tax: OrderTax & { dutyCents: number }; totalCents: number }> {
  const stamped = stampedTerms(o, lines);
  const terms = stamped && stamped.country === (countryCode(o.buyer_country) ?? '')
    ? stamped : await taxTermsFor(db, { mode: todayMode, country: o.buyer_country, slugs: lines.map((l) => l.slug) });
  const tax = orderTax(terms, taxLinesOf(lines), o.discount_cents ?? 0, shippingCents);
  // Import duties can count the shipping price, so they follow it: at the order's own rates (core/duties.ts).
  const dutyCents = dutyOf(await orderDutyTerms(db, o.duty_terms, lines.map((l) => l.slug)), netsOf(terms, tax)).cents;
  return { terms, tax: { ...tax, dutyCents }, totalCents: o.total_cents + (o.vat_relief_cents ?? 0) - tax.reliefCents - (o.duty_cents ?? 0) + dutyCents };
}

/**
 * Stores the VAT of an order's current shape on it and its lines. `moveTotal` also moves total_cents when the VAT taken
 * out of the prices, or the import duties, changed; leave it out when the caller has just written the total itself. Repeating it is harmless.
 */
export function taxStatements(db: D1Database, orderId: string, t: TaxTerms, tax: Pick<OrderTax, 'rateBps' | 'vatCents' | 'reliefCents' | 'bands' | 'lines'> & { dutyCents?: number }, moveTotal = false): D1PreparedStatement[] {
  const on = t.mode !== 'off';
  return [
    db.prepare(
      `UPDATE orders SET ${moveTotal ? 'total_cents = total_cents + vat_relief_cents - ?9, ' : ''}vat_rate_bps = ?2, vat_cents = ?3, vat_mode = ?4,
         vat_country = ?5, vat_std_bps = ?6, vat_reverse = ?7, vat_bands = ?8, vat_relief_cents = ?9 WHERE id = ?1`,
    ).bind(orderId, tax.rateBps, tax.vatCents, on && (t.reverse || t.stdBps > 0 || tax.rateBps > 0) ? t.mode : null,
      on ? t.country : null, on ? t.stdBps : null, on && t.reverse ? 1 : 0, on ? JSON.stringify(tax.bands) : null, tax.reliefCents),
    db.prepare(
      `UPDATE order_lines SET
         vat_rate_bps = (SELECT json_extract(j.value, '$.rateBps') FROM json_each(?2) j WHERE json_extract(j.value, '$.slug') = order_lines.slug),
         vat_cents = (SELECT json_extract(j.value, '$.vatCents') FROM json_each(?2) j WHERE json_extract(j.value, '$.slug') = order_lines.slug)
       WHERE order_id = ?1`,
    ).bind(orderId, on ? JSON.stringify(tax.lines.map(({ slug, rateBps, vatCents }) => ({ slug, rateBps, vatCents }))) : '[]'),
    ...(moveTotal && tax.dutyCents !== undefined ? [db.prepare('UPDATE orders SET total_cents = total_cents - duty_cents + ?2, duty_cents = ?2 WHERE id = ?1').bind(orderId, tax.dutyCents)] : []),
  ];
}

/** The per-rate split stored on an order; null when there is none. */
export function parseBands(raw: string | null | undefined): VatBand[] | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as VatBand[];
    return Array.isArray(v) && v.every((b) => [b?.rate, b?.net, b?.vat].every((n) => Number.isSafeInteger(n))) ? v : null;
  } catch { return null; }
}

/** The VAT of an order or a quote, as the checkout page and the order summary get it. One rate: as it always was. */
export type TaxJson = { rate: string; vatCents: number; added: boolean; reverse?: true; reliefCents?: number; bands?: { rate: string; vatCents: number }[] };
export function taxJson(x: { rateBps: number; vatCents: number; added: boolean; reverse: boolean; reliefCents: number; bands: VatBand[] | null }): TaxJson | null {
  if (x.reverse) return { rate: '0%', vatCents: 0, added: x.added, reverse: true, reliefCents: x.reliefCents };
  if (x.rateBps <= 0) return null;
  return {
    rate: formatRate(x.rateBps), vatCents: x.vatCents, added: x.added,
    ...(x.bands && x.bands.length > 1 ? { bands: x.bands.map((b) => ({ rate: formatRate(b.rate), vatCents: b.vat })) } : {}),
  };
}

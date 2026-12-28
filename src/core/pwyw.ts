// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Pay what you want, and tips at checkout (migrations/0055). Pure rules, no database.
 *
 * The server prices every order; the browser only says which amount the buyer chose. A chosen amount is a line
 * input like the quantity: a whole number of minor units in the product's price unit (cents of the store currency,
 * or sats for a product priced in BTC), at least the product's minimum and at most its ceiling. Anything else
 * (a string, a fraction, NaN, a negative, a number past the ceiling) is refused, never rounded or clamped.
 *
 * - A minimum of 0 is not allowed. Every line has to cost something: a free line would let anyone hold stock at no
 *   cost, and an invoice for nothing cannot be paid in Bitcoin. The smallest minimum is 1 minor unit, and a
 *   BTC-priced amount must still be worth at least 1 minor unit of the store currency at the current rate.
 * - The ceiling is the product's maximum, or PWYW_HARD_MAX when it has none; a maximum can never exceed it.
 * - Codes and automatic discounts do not lower a chosen amount (the buyer already named the price); free shipping
 *   still applies. Subscriptions cannot be pay what you want: a renewal has no buyer to choose its amount.
 * - A tip is a share of the goods after discounts (one of up to three percentages the shop offers, rounded down),
 *   or a custom amount, never above the shop's cap. It is not taxed and does not change the shipping quote.
 *
 * The amounts are checked when the order is placed (core/placeOrder.ts, core/stock.ts, which also re-checks the
 * product inside the reservation batch) and again before every invoice is created or re-created
 * (checkOrderAmounts, called from lib/autoInvoice.ts).
 */
import type { PriceUnit } from './catalog.ts';

/** The highest amount a buyer may choose for one item, in either unit: 1,000,000.00 in the store currency, or 1 BTC. */
export const PWYW_HARD_MAX: Readonly<Record<PriceUnit, number>> = { fiat: 100_000_000, btc: 100_000_000 };

/** A product's pay-what-you-want terms, in its price unit's minor units. */
export type PwywTerms = { unit: PriceUnit; min: number; suggested: number | null; max: number };

export type AmountCheck = { ok: true; amount: number } | { ok: false; error: string };

const isWhole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);

/** The terms of a product row (price_cents is the minimum), or null when it is fixed-price. */
export function termsOf(row: { pwyw?: number | null; price_cents: number; pwyw_suggested?: number | null; pwyw_max?: number | null; price_unit?: string | null }): PwywTerms | null {
  if (row.pwyw !== 1) return null;
  const unit: PriceUnit = row.price_unit === 'btc' ? 'btc' : 'fiat';
  const hard = PWYW_HARD_MAX[unit];
  const min = Math.max(1, Math.min(hard, Math.floor(row.price_cents)));
  const max = isWhole(row.pwyw_max) && row.pwyw_max >= min && row.pwyw_max <= hard ? row.pwyw_max : hard;
  const suggested = isWhole(row.pwyw_suggested) && row.pwyw_suggested >= min && row.pwyw_suggested <= max ? row.pwyw_suggested : null;
  return { unit, min, suggested, max };
}

/** Admin: the terms a product form asks for. Amounts are already parsed into minor units (null = empty field). */
export function validateTerms(unit: PriceUnit, min: number | null, suggested: number | null, max: number | null): { ok: true; terms: PwywTerms } | { ok: false; error: string } {
  const hard = PWYW_HARD_MAX[unit];
  if (min === null || !isWhole(min) || min < 1) return { ok: false, error: 'Pay what you want needs a minimum price above 0. A free item would let anyone reserve stock for nothing, and an invoice for nothing cannot be paid.' };
  if (min > hard) return { ok: false, error: 'The minimum price is above the highest amount a buyer can choose.' };
  if (max !== null && (!isWhole(max) || max < min || max > hard)) return { ok: false, error: `The maximum must be at least the minimum and at most ${unit === 'btc' ? '1 BTC' : '1,000,000.00'}, or empty.` };
  const top = max ?? hard;
  if (suggested !== null && (!isWhole(suggested) || suggested < min || suggested > top)) return { ok: false, error: 'The suggested price must be between the minimum and the maximum, or empty.' };
  return { ok: true, terms: { unit, min, suggested, max: top } };
}

/** One chosen amount against a product's terms. Refuses rather than clamps. */
export function checkAmount(terms: PwywTerms, amount: unknown): AmountCheck {
  if (!isWhole(amount)) return { ok: false, error: 'Enter the amount you want to pay.' };
  if (amount < terms.min) return { ok: false, error: 'That is below the minimum price.' };
  if (amount > terms.max) return { ok: false, error: 'That is above the highest amount this item takes.' };
  return { ok: true, amount };
}

// ── Tips ────────────────────────────────────────────────────────────────

export const MAX_TIP_PERCENTS = 3;
export const TIP_PERCENT_RANGE = [1, 100] as const;
export const DEFAULT_TIP_MAX_PERCENT = 25;

export type TipSettings = { enabled: boolean; percents: number[]; custom: boolean; maxPercent: number };

/** The tip offer from the saved settings (cms_settings). Anything malformed reads as off or is dropped. */
export function tipSettings(s: { tips_enabled?: number | string; tip_percents?: string; tip_custom?: number | string; tip_max_percent?: number | string }): TipSettings {
  const maxRaw = Number(s.tip_max_percent);
  const maxPercent = Number.isInteger(maxRaw) && maxRaw >= TIP_PERCENT_RANGE[0] && maxRaw <= TIP_PERCENT_RANGE[1] ? maxRaw : DEFAULT_TIP_MAX_PERCENT;
  const percents = parseTipPercents(String(s.tip_percents ?? '')).filter((p) => p <= maxPercent);
  const custom = Number(s.tip_custom) === 1;
  const enabled = Number(s.tips_enabled) === 1 && (percents.length > 0 || custom);
  return { enabled, percents, custom, maxPercent };
}

/** "5, 10,15" → [5, 10, 15]: whole percentages from 1 to 100, unique, ascending, at most three. Null-free. */
export function parseTipPercents(text: string): number[] {
  const out = new Set<number>();
  for (const part of text.split(/[\s,;]+/)) {
    if (!part) continue;
    if (!/^\d{1,3}$/.test(part)) continue;
    const n = Number(part);
    if (n >= TIP_PERCENT_RANGE[0] && n <= TIP_PERCENT_RANGE[1]) out.add(n);
  }
  return [...out].sort((a, b) => a - b).slice(0, MAX_TIP_PERCENTS);
}

/** What the browser may send: one of the offered percentages, or a custom amount in minor units. */
export type TipChoice = { percent: number } | { cents: number };

/** The shape of a tip in a checkout body. Undefined/null = no tip. */
export function parseTipChoice(v: unknown): TipChoice | null | 'invalid' {
  if (v == null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return 'invalid';
  const r = v as Record<string, unknown>;
  const keys = Object.keys(r);
  if (keys.length !== 1) return 'invalid';
  if ('percent' in r) return isWhole(r.percent) ? { percent: r.percent } : 'invalid';
  if ('cents' in r) return isWhole(r.cents) ? { cents: r.cents } : 'invalid';
  return 'invalid';
}

/** The most a tip may be on these goods (after discounts): the cap, rounded down. */
export const tipCap = (goodsCents: number, maxPercent: number) => Math.max(0, Math.floor((Math.max(0, goodsCents) * maxPercent) / 100));

/** The tip in minor units for this choice on these goods, or why it is refused. */
export function priceTip(t: TipSettings, goodsCents: number, choice: TipChoice | null): { ok: true; cents: number } | { ok: false; error: string } {
  if (!choice) return { ok: true, cents: 0 };
  if (!t.enabled) return { ok: false, error: 'This shop does not take tips.' };
  if ('percent' in choice) {
    if (!t.percents.includes(choice.percent)) return { ok: false, error: 'That tip is not offered.' };
    return { ok: true, cents: tipCap(goodsCents, choice.percent) };
  }
  if (!t.custom && choice.cents !== 0) return { ok: false, error: 'That tip is not offered.' };
  if (choice.cents < 0) return { ok: false, error: 'A tip cannot be negative.' };
  if (choice.cents > tipCap(goodsCents, t.maxPercent)) return { ok: false, error: `A tip can be at most ${t.maxPercent}% of the order.` };
  return { ok: true, cents: choice.cents };
}

// ── The invariants an invoice is created from ──────────────────────────

export type AmountsOrder = { subtotal_cents: number | null; discount_cents: number | null; total_cents: number; tip_cents?: number | null; tip_max_pct?: number | null; vat_relief_cents?: number | null; duty_cents?: number | null };
export type AmountsLine = {
  slug: string; quantity: number; unit_price_cents: number; line_cents: number;
  /** Its add-ons (core/addons.ts), on top of line_cents. */
  addon_cents?: number | null;
  chosen_amount?: number | null; chosen_unit?: string | null; chosen_min?: number | null; chosen_max?: number | null;
};

/** True when the order has a buyer-chosen line or a tip: only those orders are held to checkOrderAmounts. */
export const hasChosenAmounts = (o: AmountsOrder, lines: readonly AmountsLine[]) => (o.tip_cents ?? 0) !== 0 || o.tip_max_pct != null || lines.some((l) => l.chosen_amount != null);

/**
 * Before an invoice is created or re-created: the stored amounts still obey the rules they were accepted under.
 * Every chosen amount is a whole number inside the bounds recorded with it, the store-currency price matches it
 * (exactly, for the store currency), each line is its price times its quantity, the tip is inside its cap, and the
 * order total is goods after discounts (less the VAT taken out under reverse charge) plus the tip. Returns the first problem, or null.
 */
export function checkOrderAmounts(o: AmountsOrder, lines: readonly AmountsLine[]): string | null {
  let subtotal = 0;
  for (const l of lines) {
    if (!isWhole(l.quantity) || l.quantity < 1) return `${l.slug}: bad quantity`;
    if (!isWhole(l.unit_price_cents) || l.unit_price_cents < 0) return `${l.slug}: bad price`;
    if (!isWhole(l.line_cents) || l.line_cents !== l.unit_price_cents * l.quantity) return `${l.slug}: line total does not match`;
    if (l.chosen_amount != null) {
      const unit = l.chosen_unit === 'btc' ? 'btc' : l.chosen_unit === 'fiat' ? 'fiat' : null;
      if (!unit) return `${l.slug}: unknown unit for the chosen amount`;
      const min = l.chosen_min, max = l.chosen_max;
      if (!isWhole(min) || !isWhole(max) || min < 1 || max < min || max > PWYW_HARD_MAX[unit]) return `${l.slug}: bad bounds for the chosen amount`;
      if (!isWhole(l.chosen_amount) || l.chosen_amount < min || l.chosen_amount > max) return `${l.slug}: the chosen amount is outside its bounds`;
      if (l.unit_price_cents < 1) return `${l.slug}: the chosen amount is worth nothing`;
      if (unit === 'fiat' && l.unit_price_cents !== l.chosen_amount) return `${l.slug}: the price is not the chosen amount`;
    }
    const extra = l.addon_cents ?? 0;
    if (!isWhole(extra) || extra < 0) return `${l.slug}: bad add-on price`;
    subtotal += l.line_cents + extra;
  }
  if (!Number.isSafeInteger(subtotal)) return 'subtotal too large';
  const relief = o.vat_relief_cents ?? 0;
  // Import duties are worked out by core/duties.ts; here they only have to be a whole amount in the total.
  const duty = o.duty_cents ?? 0;
  if (!isWhole(duty) || duty < 0) return 'bad import duties';
  const recorded = o.subtotal_cents ?? o.total_cents + relief - duty - (o.tip_cents ?? 0) + (o.discount_cents ?? 0);
  if (recorded !== subtotal) return 'the subtotal does not match the lines';
  const discount = o.discount_cents ?? 0;
  if (!isWhole(discount) || discount < 0 || discount > subtotal) return 'bad discount';
  const tip = o.tip_cents ?? 0;
  if (!isWhole(tip) || tip < 0) return 'bad tip';
  if (tip > 0) {
    const pct = o.tip_max_pct;
    if (!isWhole(pct) || pct < TIP_PERCENT_RANGE[0] || pct > TIP_PERCENT_RANGE[1]) return 'a tip without a cap';
    if (tip > tipCap(subtotal - discount, pct)) return 'the tip is above its cap';
  }
  if (!isWhole(relief) || relief < 0 || relief > subtotal - discount) return 'bad VAT reduction';
  if (o.total_cents !== subtotal - discount - relief + tip + duty) return 'the total does not match';
  return null;
}

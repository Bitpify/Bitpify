// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Import duties and taxes of the delivery country (migrations/0089, docs/duties.md). The owner enters the percentages;
 * nothing here knows customs law.
 *
 * - The value of the goods is what the buyer pays for them: after discounts, with extras, without VAT of the shop.
 *   Downloads and gift cards don't cross a border.
 * - Duty is a percentage of that value, per product when its HS code has a rate of its own. Import tax is a percentage
 *   of goods, shipping and duty together. Each only above its own threshold.
 * - Collected at checkout it is part of the order's total, like a tip: never VAT, never a sale of goods.
 *
 * The rates are stored with the order. A later change of the order starts from them, never from today's settings.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { splitKey } from './catalog.ts';
import { countryCode } from './countries.ts';
import type { OrderTax, TaxTerms } from './orderTax.ts';

export type DutyMode = 'collect' | 'notice';
export type HsRate = [prefix: string, bps: number];
export type DutyRule = { country: string; mode: DutyMode; dutyBps: number; dutyFromCents: number; onShipping: boolean; taxBps: number; taxFromCents: number; hs: HsRate[] };
/** The rule with the duty rate of each product (by its slug); one that is not there crosses no border. */
export type DutyTerms = DutyRule & { rates: Record<string, number> };
export type Duty = { dutyCents: number; taxCents: number; /** Both. */ cents: number };

/** What the goods and the shipping cost without the shop's own VAT. */
export type Nets = { lines: { slug: string; cents: number }[]; shippingCents: number };
export function netsOf(t: TaxTerms, tax: OrderTax): Nets {
  const lines = tax.lines.map((l) => ({ slug: l.slug, cents: t.reverse ? l.paidCents : l.paidCents - l.vatCents }));
  return { lines, shippingCents: Math.max(0, tax.netCents - lines.reduce((n, l) => n + l.cents, 0)) };
}

const pct = (cents: number, bps: number) => Math.round((cents * bps) / 10_000);
/** `rate` of a product: the longest beginning of its HS code that has one, else the country's. */
export const hsRate = (r: Pick<DutyRule, 'dutyBps' | 'hs'>, hsCode: string): number =>
  [...r.hs].sort((a, b) => b[0].length - a[0].length).find(([p]) => hsCode.startsWith(p))?.[1] ?? r.dutyBps;

export function dutyOf(t: DutyTerms | null, nets: Nets): Duty {
  const none = { dutyCents: 0, taxCents: 0, cents: 0 };
  if (t?.mode !== 'collect') return none;
  const goods = nets.lines.filter((l) => Object.hasOwn(t.rates, splitKey(l.slug).slug) && l.cents > 0);
  const value = goods.reduce((n, l) => n + l.cents, 0);
  if (!value) return none;
  let dutyCents = 0;
  if (value > t.dutyFromCents) {
    dutyCents = goods.reduce((n, l) => n + pct(l.cents, t.rates[splitKey(l.slug).slug]), 0);
    // Shipping follows the goods: the same average rate.
    if (t.onShipping) dutyCents += Math.round((nets.shippingCents * goods.reduce((n, l) => n + l.cents * t.rates[splitKey(l.slug).slug], 0)) / value / 10_000);
  }
  const taxCents = value > t.taxFromCents ? pct(value + nets.shippingCents + dutyCents, t.taxBps) : 0;
  return { dutyCents, taxCents, cents: dutyCents + taxCents };
}

type Row = { country: string; mode: DutyMode; duty_bps: number; duty_from_cents: number; on_shipping: number; tax_bps: number; tax_from_cents: number; hs: string };
const toRule = (r: Row): DutyRule => {
  let hs: HsRate[] = [];
  try { hs = (JSON.parse(r.hs) as HsRate[]).filter((x) => Array.isArray(x) && /^\d{2,12}$/.test(x[0]) && Number.isInteger(x[1])); } catch { /* the country's rate */ }
  return { country: r.country, mode: r.mode, dutyBps: r.duty_bps, dutyFromCents: r.duty_from_cents, onShipping: r.on_shipping === 1, taxBps: r.tax_bps, taxFromCents: r.tax_from_cents, hs };
};

export async function loadDutyRules(db: D1Database): Promise<DutyRule[]> {
  return (await db.prepare('SELECT * FROM duty_rules ORDER BY country').all<Row>()).results.map(toRule);
}
export async function saveDutyRule(db: D1Database, r: DutyRule, now = Date.now()): Promise<void> {
  await db.prepare(
    `INSERT INTO duty_rules (country, mode, duty_bps, duty_from_cents, on_shipping, tax_bps, tax_from_cents, hs, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT(country) DO UPDATE SET mode = excluded.mode, duty_bps = excluded.duty_bps, duty_from_cents = excluded.duty_from_cents, on_shipping = excluded.on_shipping,
       tax_bps = excluded.tax_bps, tax_from_cents = excluded.tax_from_cents, hs = excluded.hs, updated_at = excluded.updated_at`,
  ).bind(r.country, r.mode, r.dutyBps, r.dutyFromCents, r.onShipping ? 1 : 0, r.taxBps, r.taxFromCents, JSON.stringify(r.hs), now).run();
}
export const deleteDutyRule = (db: D1Database, country: string) => db.prepare('DELETE FROM duty_rules WHERE country = ?1').bind(country).run();

async function ratesFor(db: D1Database, rule: DutyRule, keys: readonly string[]): Promise<Record<string, number>> {
  const { results } = await db.prepare("SELECT slug, hs_code FROM products WHERE kind <> 'digital' AND gift_card = 0 AND slug IN (SELECT value FROM json_each(?1))")
    .bind(JSON.stringify([...new Set(keys.map((k) => splitKey(k).slug))])).all<{ slug: string; hs_code: string | null }>();
  return Object.fromEntries(results.map((p) => [p.slug, hsRate(rule, p.hs_code ?? '')]));
}

/** The terms for these goods delivered to this country. Null: it has no rule, or nothing in the order crosses a border. */
export async function dutyTermsFor(db: D1Database, country: string | null | undefined, keys: readonly string[]): Promise<DutyTerms | null> {
  const code = countryCode(country);
  const row = code ? await db.prepare('SELECT * FROM duty_rules WHERE country = ?1').bind(code).first<Row>() : null;
  if (!row) return null;
  const rule = toRule(row), rates = await ratesFor(db, rule, keys);
  return Object.keys(rates).length ? { ...rule, rates } : null;
}
/** The terms an order was placed with, and the rate of products it did not have then. */
export async function orderDutyTerms(db: D1Database, stored: string | null | undefined, keys: readonly string[]): Promise<DutyTerms | null> {
  const t = parseDutyTerms(stored);
  if (!t) return null;
  const fresh = keys.filter((k) => !Object.hasOwn(t.rates, splitKey(k).slug));
  return fresh.length ? { ...t, rates: { ...t.rates, ...(await ratesFor(db, t, fresh)) } } : t;
}
export function parseDutyTerms(stored: string | null | undefined): DutyTerms | null {
  if (!stored) return null;
  try { const t = JSON.parse(stored) as DutyTerms; return t && typeof t.rates === 'object' ? t : null; } catch { return null; }
}
/** True on an order whose buyer was told to pay duties and taxes on delivery. */
export const dutyOnDelivery = (o: { duty_terms?: string | null }) => parseDutyTerms(o.duty_terms)?.mode === 'notice';

/** "7114 2.5" per line → rates by the beginning of an HS code; an error names the line. */
export function parseHsRates(text: string): HsRate[] | string {
  const out = new Map<string, number>();
  for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const m = /^([\d.\s-]*\d)[\s:=]+(\d{1,3}(?:[.,]\d{1,2})?)\s*%?$/.exec(line), code = m?.[1].replace(/[\s.-]/g, '') ?? '';
    const bps = m ? Math.round(Number(m[2].replace(',', '.')) * 100) : NaN;
    if (!/^\d{2,12}$/.test(code) || !(bps >= 0 && bps <= 30_000)) return `“${line.slice(0, 40)}” is not an HS code and a percentage, like 7114 2.5.`;
    if (out.has(code)) return `HS code ${code} is there twice.`;
    out.set(code, bps);
  }
  if (out.size > 200) return 'Up to 200 HS codes per country.';
  return [...out];
}
export const hsRatesText = (hs: readonly HsRate[]) => hs.map(([p, bps]) => `${p} ${bps / 100}`).join('\n');

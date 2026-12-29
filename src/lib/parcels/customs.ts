// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Customs papers for a parcel that crosses a customs border. The HS code and the country of origin come from the
 * product (migrations/0079); nothing is guessed, and a label that needs one that is missing is not asked for.
 */
import type { OrderLine, OrderView } from '../../types';
import { splitKey } from '../../core/catalog';
import { countryCode } from '../../core/countries';
import { isEuCountry } from '../../core/euVat';
import { apportion } from '../../core/orderTax';
import type { Parcel } from '../../core/shipments';
import type { Customs, CustomsLine, ExportReason } from './types';

type D1Database = import('@cloudflare/workers-types').D1Database;
export interface Place { country: string; postalCode: string }

/** Parts of EU countries that count as abroad for customs or import VAT, by postal code: Canary Islands, Ceuta, Melilla; Heligoland, Büsingen; Livigno; French overseas departments. */
const APART: Record<string, RegExp> = { ES: /^(35|38|51|52)\d{3}$/, DE: /^(27498|78266)$/, IT: /^23041$/, FR: /^9[78]\d{3}$/ };
const inEuCustoms = (p: Place) => (p.country === 'MC' || isEuCountry(p.country)) && !APART[p.country]?.test(p.postalCode.replace(/\s/g, ''));

export function needsCustoms(from: Place, to: Place): boolean {
  if (inEuCustoms(from) && inEuCustoms(to)) return false;
  // Puerto Rico is inside the US customs territory.
  const usa = (p: Place) => p.country === 'US' || p.country === 'PR';
  if (usa(from) && usa(to)) return false;
  if (from.country !== to.country) return true;
  // The same country: only between a part that is apart and the rest.
  return isEuCountry(from.country) && inEuCustoms(from) !== inEuCustoms(to);
}

/** "6109.10 00" → "61091000". '' for none, null when it can't be an HS code (6 to 12 digits). */
export function cleanHs(v: string): string | null {
  const d = v.replace(/[\s.\-]/g, '');
  return d === '' || /^\d{6,12}$/.test(d) ? d : null;
}

export interface ProductCustoms { hsCode: string; origin: string }
export async function productCustoms(db: D1Database, slugs: string[]): Promise<Map<string, ProductCustoms>> {
  const { results } = await db.prepare('SELECT slug, hs_code, origin_country FROM products WHERE slug IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(slugs)).all<{ slug: string; hs_code: string | null; origin_country: string | null }>();
  return new Map(results.map((r) => [r.slug, { hsCode: r.hs_code ?? '', origin: r.origin_country ?? '' }]));
}

/** Saves what customs asks about a product. Returns an error message, or null when it is saved. */
export async function setProductCustoms(db: D1Database, slug: string, hs: string, origin: string): Promise<string | null> {
  const hsCode = cleanHs(hs);
  if (hsCode === null) return 'An HS code has 6 to 12 digits, like 6109.10.';
  const code = origin ? countryCode(origin) : '';
  if (code === null) return 'Pick the country the product was made in.';
  const res = await db.prepare("UPDATE products SET hs_code = NULLIF(?2, ''), origin_country = NULLIF(?3, ''), updated_at = ?4 WHERE slug = ?1").bind(slug, hsCode, code, Date.now()).run();
  return res.meta.changes === 1 ? null : 'That product does not exist any more.';
}

/** What one item of each line cost the buyer: after its share of the discounts, with its add-ons, and without VAT that the price held. A starting point that staff can correct. */
export function customsValues(o: Pick<OrderView, 'discount_cents' | 'vat_mode'>, lines: readonly OrderLine[]): Record<string, number> {
  const off = apportion(Math.max(0, o.discount_cents ?? 0), lines.map((l) => l.line_cents));
  return Object.fromEntries(lines.map((l, i) => {
    const vat = o.vat_mode === 'inclusive' ? l.vat_cents ?? 0 : 0;
    return [l.slug, Math.max(0, Math.floor((l.line_cents - (off[i] ?? 0) + (l.addon_cents ?? 0) - vat) / Math.max(1, l.quantity)))];
  }));
}

export interface CustomsInput { reason: ExportReason; dutiesBy: 'buyer' | 'shop'; /** What staff wrote, by order line. */ lines: Record<string, { description: string; unitCents: number | null }> }

/** The customs papers of a parcel, or what is missing. */
export async function buildCustoms(db: D1Database, q: { order: OrderView; lines: OrderLine[]; parcel: Parcel[]; input: CustomsInput; itemWeightG: number; parcelWeightG: number }): Promise<{ ok: true; customs: Customs } | { ok: false; error: string }> {
  const values = customsValues(q.order, q.lines);
  const known = await productCustoms(db, q.parcel.map((p) => splitKey(p.slug).slug));
  const lines: CustomsLine[] = [];
  const missing: string[] = [];
  for (const p of q.parcel) {
    const l = q.lines.find((x) => x.slug === p.slug)!;
    const slug = splitKey(p.slug).slug;
    const c = known.get(slug);
    const lack = [c?.hsCode ? '' : 'its HS code', c?.origin ? '' : 'its country of origin'].filter(Boolean);
    if (lack.length) { missing.push(`“${l.name.slice(0, 50)}”: ${lack.join(' and ')}`); continue; }
    const typed = q.input.lines[p.slug];
    const unitCents = typed?.unitCents ?? values[p.slug];
    if (!(unitCents > 0)) return { ok: false, error: `Customs needs the value of one “${l.name}”, also for a gift. Enter it on the label form.` };
    lines.push({ description: (typed?.description || l.name).trim(), quantity: p.quantity, unitCents, weightG: l.weightG || q.itemWeightG, hsCode: c!.hsCode, origin: c!.origin, part: (l.sku || slug).slice(0, 35) });
  }
  if (missing.length) return { ok: false, error: `No label was made. Customs needs, in the product’s Customs card: ${missing.slice(0, 2).map((m) => m.slice(0, 100)).join('; ')}${missing.length > 2 ? `; and ${missing.length - 2} more products` : ''}.` };
  // The contents can't weigh more than the parcel.
  const total = lines.reduce((a, l) => a + l.weightG * l.quantity, 0);
  if (total > q.parcelWeightG) for (const l of lines) l.weightG = Math.max(1, Math.floor((l.weightG * q.parcelWeightG) / total));
  return { ok: true, customs: { currency: q.order.currency, lines, reason: q.input.reason, dutiesBy: q.input.dutiesBy, postageCents: Math.max(0, q.order.shipping_cents ?? q.order.shipping_quote_cents ?? 0) } };
}

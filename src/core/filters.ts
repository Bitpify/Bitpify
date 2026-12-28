// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Filters on the shop and collection pages: price range, product options and "In stock only".
 * They come from the address (?min=10&max=50&o.Size=M&o.Size=L&available=1), so a filtered
 * list is a link, and the form works without JavaScript.
 *
 * A product with variants matches when ONE variant passes every filter: "size M, under 20" must
 * not show a product whose M costs 30 and whose S costs 10. Values of one option are alternatives
 * (M or L); different options must all match. Pure: no database.
 */
import type { Product } from './catalog';
import { currentMarket, shownOf } from './market.ts';

export type Filters = {
  available: boolean;
  /** Minor units of the currency the visitor sees (core/market.ts). */
  min: number | null;
  max: number | null;
  /** Option name → chosen values, both spelled as the facets spell them. */
  options: Record<string, string[]>;
};
export type Facets = {
  /** `label`, `labels`: the name and the values in the page's language; the address keeps the shop's own. */
  options: { name: string; values: string[]; label: string; labels: string[] }[];
  /** False when every product has one and the same price, so a range would do nothing. */
  price: boolean;
};

/** So a large catalog with many differently named options can't make an endless filter bar. */
export const MAX_FACETS = 6;
export const MAX_FACET_VALUES = 40;

const fold = (s: string) => s.trim().toLowerCase();

/** What can be filtered on in this list. Option names and values that differ only in capitals are one. */
export function facetsOf(products: readonly Product[]): Facets {
  const by = new Map<string, { name: string; label: string; values: Map<string, { value: string; label: string }> }>();
  const prices = new Set<number>();
  for (const p of products) {
    if (!p.unpriced) { prices.add(p.minPriceCents); prices.add(p.maxPriceCents); }
    if (!p.variants.length) continue;
    p.options.forEach((o, i) => {
      for (const v of p.variants) {
        const value = v.options[i];
        if (!value) continue;
        const facet = by.get(fold(o.name)) ?? { name: o.name.trim(), label: o.label ?? o.name.trim(), values: new Map<string, { value: string; label: string }>() };
        by.set(fold(o.name), facet);
        if (!facet.values.has(fold(value))) facet.values.set(fold(value), { value, label: o.valueLabels?.[o.values.indexOf(value)] ?? value });
      }
    });
  }
  return {
    options: [...by.values()].slice(0, MAX_FACETS).map((f) => {
      const values = [...f.values.values()].slice(0, MAX_FACET_VALUES);
      return { name: f.name, label: f.label, values: values.map((x) => x.value), labels: values.map((x) => x.label) };
    }),
    price: prices.size > 1,
  };
}

/** "12", "12.5" or "12,50" → minor units; anything else is no limit. */
export function priceParam(raw: string | null): number | null {
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec((raw ?? '').trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

/** Reads the filters from the address. Option names and values this list doesn't have are ignored. */
export function parseFilters(q: URLSearchParams, facets: Facets): Filters {
  let min = priceParam(q.get('min'));
  let max = priceParam(q.get('max'));
  if (min !== null && max !== null && min > max) [min, max] = [max, min];
  const options: Record<string, string[]> = {};
  for (const f of facets.options) {
    const asked = new Set(q.getAll(`o.${f.name}`).map(fold));
    const chosen = f.values.filter((v) => asked.has(fold(v)));
    if (chosen.length) options[f.name] = chosen;
  }
  return { available: q.get('available') === '1', min, max, options };
}

/** Anything beyond "In stock only". */
export const isNarrowed = (f: Filters) => f.min !== null || f.max !== null || Object.keys(f.options).length > 0;

export function applyFilters(products: readonly Product[], stock: Record<string, number | null>, f: Filters): Product[] {
  if (!f.available && !isNarrowed(f)) return [...products];
  const wanted = Object.entries(f.options).map(([name, values]) => [fold(name), new Set(values.map(fold))] as const);
  const priced = f.min !== null || f.max !== null;
  const market = currentMarket();
  const inRange = (store: number) => { const cents = market ? shownOf(market, store) : store; return (f.min === null || cents >= f.min) && (f.max === null || cents <= f.max); };
  // Stock that can't be read counts as in stock, as on the product page.
  const inStock = (key: string) => (stock[key] ?? 1) > 0;
  return products.filter((p) => {
    if (priced && p.unpriced) return false;
    if (!p.variants.length) return !wanted.length && (!priced || inRange(p.minPriceCents)) && (!f.available || inStock(p.slug));
    return p.variants.some((v) =>
      (!priced || inRange(v.priceCents)) &&
      (!f.available || inStock(v.key)) &&
      wanted.every(([name, values]) => {
        const i = p.options.findIndex((o) => fold(o.name) === name);
        return i >= 0 && values.has(fold(v.options[i] ?? ''));
      }));
  });
}

export const priceValue = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(cents % 100 ? 2 : 0));

/** The filters as query parameters, for the links that keep them (page numbers). */
export function filterParams(f: Filters): [string, string][] {
  const out: [string, string][] = [];
  if (f.available) out.push(['available', '1']);
  if (f.min !== null) out.push(['min', priceValue(f.min)]);
  if (f.max !== null) out.push(['max', priceValue(f.max)]);
  for (const [name, values] of Object.entries(f.options)) for (const v of values) out.push([`o.${name}`, v]);
  return out;
}

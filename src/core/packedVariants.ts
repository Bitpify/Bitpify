// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { productImageUrl, type Product } from './catalog.ts';
import { saleOf } from './pricing.ts';
import { hasQuantityRule, quantityRule, type QuantityRule } from './quantityRules.ts';

/**
 * A product with hundreds of variants would put its name, photo and field names in the page once per variant. Above
 * this many, each variant is one short array instead: [id, value index per option, price, stock, extras].
 */
export const COMPACT_ABOVE = 100;
type PackedExtras = { s?: number; w?: number; ws?: number; i?: string; b?: string };
export type PackedProduct = { name: string; image: string; preorder?: string; deposit?: number; rule?: QuantityRule; values: string[][]; /** `values` in the page's language, when it has translations. */ labels?: string[][]; rows: [string, number[], number, number | null, PackedExtras?][] };

export function packedOf(products: readonly Product[], stock: Record<string, number | null>, backorder: Record<string, string>): { packed?: Record<string, PackedProduct> } {
  if (!products.length) return {};
  return { packed: Object.fromEntries(products.map((p) => [p.slug, {
    name: p.name, image: productImageUrl(p.image), ...(p.preorderNote ? { preorder: p.preorderNote, ...(p.depositPct ? { deposit: p.depositPct } : {}) } : {}), ...(hasQuantityRule(p) ? { rule: quantityRule(p) } : {}), values: p.options.map((o) => o.values), ...(p.options.some((o) => o.valueLabels) ? { labels: p.options.map((o) => o.valueLabels ?? o.values) } : {}),
    rows: p.variants.map((v): PackedProduct['rows'][number] => {
      const extras: PackedExtras = {
        ...(v.priceSats !== null ? { s: v.priceSats } : {}),
        ...(saleOf(v.priceCents, v.compareAtCents) ? { w: v.compareAtCents!, ...(v.compareAtSats !== null ? { ws: v.compareAtSats } : {}) } : {}),
        ...(v.image ? { i: productImageUrl(v.image) } : {}),
        ...(backorder[v.key] ? { b: backorder[v.key] } : {}),
      };
      return [v.id, v.options.map((x, i) => p.options[i].values.indexOf(x)), v.priceCents, stock[v.key] ?? null, ...(Object.keys(extras).length ? [extras] : [])] as PackedProduct['rows'][number];
    }),
  }])) };
}

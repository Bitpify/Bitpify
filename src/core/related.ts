// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Product } from './catalog.ts';

/**
 * Related products, picked automatically: shared tags count most (2 each), the same product type
 * adds 3, and a price within 50% adds 1. Draft/archived products and the product itself are never
 * offered; sold-out ones go last. Ties fall back to the shop's own order, so the result is stable.
 */
export function relatedProducts(current: Product, all: readonly Product[], inStock: (p: Product) => boolean, limit = 4): Product[] {
  const tags = new Set(current.tags);
  const score = (p: Product) => {
    let s = 0;
    for (const t of p.tags) if (tags.has(t)) s += 2;
    if (current.productType && p.productType === current.productType) s += 3;
    if (current.priceCents > 0 && Math.abs(p.priceCents - current.priceCents) <= current.priceCents / 2) s += 1;
    return s;
  };
  return all
    .filter((p) => p.slug !== current.slug && p.status === 'active')
    .map((p) => ({ p, s: score(p), ok: inStock(p) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => Number(b.ok) - Number(a.ok) || b.s - a.s || a.p.sortKey - b.p.sortKey || a.p.slug.localeCompare(b.p.slug))
    .slice(0, limit)
    .map((x) => x.p);
}

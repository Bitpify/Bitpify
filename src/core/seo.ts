// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { currentMoney, shownOf } from './market.ts';
import type { Product } from './catalog';
import { plainText } from './markdown';
import { isGtin } from './pricing';
import { quantityRule } from './quantityRules.ts';

/**
 * schema.org structured data for search engines (JSON-LD), and the text of a
 * product's search listing. Pure functions: pages pass in absolute URLs.
 */

/** A product's title and description as search engines and link previews show them. */
export const productSeo = (p: Pick<Product, 'name' | 'description' | 'seoTitle' | 'seoDescription'>, fallback: string) => ({
  title: p.seoTitle || p.name,
  description: p.seoDescription || plainText(p.description.split('\n').find((l) => l.trim()) ?? '', 200) || fallback,
});

/** In the currency the page shows (core/market.ts). */
const money = (cents: number) => ((currentMoney() ? shownOf(currentMoney()!, cents) : cents) / 100).toFixed(2);

/**
 * schema.org/Product. `stock` is the available quantity of the product's
 * variants, or null for unlimited. Several prices become an AggregateOffer.
 */
/** `gtin` for a product (or its only variant) whose barcode is a valid GTIN. */
const gtinOf = (p: Product) => {
  const code = p.variants.length === 1 ? p.variants[0].barcode : p.variants.length === 0 ? p.barcode : '';
  return isGtin(code) ? { gtin: code } : {};
};

export function productLd(p: Product, o: { url: string; image?: string; currency: string; inStock: boolean; backorder?: boolean; description: string }) {
  const availability = `https://schema.org/${!o.inStock ? (o.backorder ? 'BackOrder' : 'OutOfStock') : p.preorderNote ? 'PreOrder' : 'InStock'}`;
  // The price is of one; this says how many an order takes at least.
  const { min } = quantityRule(p);
  const quantity = min > 1 ? { eligibleQuantity: { '@type': 'QuantitativeValue', minValue: min } } : {};
  const offers = p.minPriceCents === p.maxPriceCents
    ? { '@type': 'Offer', url: o.url, priceCurrency: o.currency, price: money(p.minPriceCents), availability, ...quantity }
    : { '@type': 'AggregateOffer', url: o.url, priceCurrency: o.currency, lowPrice: money(p.minPriceCents), highPrice: money(p.maxPriceCents), offerCount: Math.max(p.variants.length, 2), availability, ...quantity };
  const sku = p.variants.length === 1 ? p.variants[0].sku : p.variants.length === 0 ? p.slug : '';
  return {
    '@context': 'https://schema.org', '@type': 'Product', name: p.name, description: o.description, url: o.url,
    ...(o.image ? { image: [o.image] } : {}), ...(sku ? { sku } : {}), ...(p.productType ? { category: p.productType } : {}), ...(p.vendor ? { brand: { '@type': 'Brand', name: p.vendor } } : {}), ...gtinOf(p), offers,
  };
}

export const breadcrumbLd = (items: { name: string; url: string }[]) => ({
  '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: it.url })),
});

export const organizationLd = (o: { name: string; url: string; logo?: string; email?: string }) => ({
  '@context': 'https://schema.org', '@type': 'Organization', name: o.name, url: o.url,
  ...(o.logo ? { logo: o.logo } : {}), ...(o.email ? { email: o.email } : {}),
});

export const websiteLd = (o: { name: string; url: string }) => ({
  '@context': 'https://schema.org', '@type': 'WebSite', name: o.name, url: o.url,
  potentialAction: { '@type': 'SearchAction', target: `${o.url}/search?q={search_term_string}`, 'query-input': 'required name=search_term_string' },
});

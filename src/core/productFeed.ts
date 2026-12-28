// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The product feed shopping comparison services read: RSS 2.0 with the `g:` product fields.
 *
 * Pure functions: routes/productFeed.ts loads what a visitor may see and passes it in. One item per thing that can
 * be bought (a variant, or the product itself), priced in the store currency exactly as the shop shows it.
 */
import type { Product, Variant } from './catalog';
import { productImageUrl } from './catalog';
import { plainText } from './markdown';
import { quantityRule } from './quantityRules.ts';

export const FEED_PATH = '/product-feed.xml';
/** The namespace that names the product fields. It is an identifier readers match on, not an address anything calls. */
export const FEED_NS = 'http://base.google.com/ns/1.0';
const MAX_ID = 50;
const MAX_TITLE = 150;
const MAX_EXTRA_IMAGES = 10;

export type FeedInput = { products: Product[]; stock: Record<string, number | null>; /** Ship dates of the keys on backorder. */ backorder?: Record<string, string>; shopUrl: string; currency: string; /** An amount as it reads in `currency` (core/market.ts); left out: as it is. */ shown?: (cents: number) => number; /** In front of a page's path, such as /fr. */ prefix?: string; /** Added to links, so the page shows the prices of this feed whoever opens it. */ country?: string; storeName: string; storeDescription: string };

/** Text for XML: the five special characters escaped, and characters XML 1.0 does not allow at all removed. */
export const xmlText = (s: string): string =>
  s
    // Control characters, the two non-characters and unpaired surrogates.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** 64-bit FNV-1a as hex: only to keep a shortened id unique and stable, nothing secret. */
function fnv(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < s.length; i++) h = BigInt.asUintN(64, (h ^ BigInt(s.charCodeAt(i))) * 0x100000001b3n);
  return h.toString(16).padStart(16, '0');
}

/** A stock key or slug as a feed id: itself, or shortened with a hash when over the format's 50 characters. */
export const feedId = (key: string) => (key.length <= MAX_ID ? key : `${key.slice(0, MAX_ID - 17)}-${fnv(key)}`);

/** A barcode that is a valid GTIN (8, 12, 13 or 14 digits with a right check digit); shop-internal codes are left out. */
export function gtin(code: string): string | null {
  const d = code.replace(/[\s-]/g, '');
  if (!/^(?:\d{8}|\d{12,14})$/.test(d)) return null;
  const sum = [...d].reverse().reduce((n, c, i) => n + Number(c) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0 ? d : null;
}

/**
 * What goes in the feed: active products with a price the shop can state and a picture. Left out: pay what you want
 * (no price of its own), BTC-priced with no usable rate, gift cards (not goods; shopping services refuse them).
 */
export const listable = (p: Product) => p.status === 'active' && !p.unpriced && !p.pwyw && !p.giftCard;

const absolute = (shopUrl: string, image: string | null | undefined) => {
  const path = productImageUrl(image);
  return path ? `${shopUrl}${path}` : '';
};

const OPTION_FIELDS: Record<string, string> = { color: 'g:color', colour: 'g:color', size: 'g:size', material: 'g:material' };

const tag = (name: string, value: string) => `<${name}>${xmlText(value)}</${name}>`;

function item(p: Product, v: Variant | null, f: FeedInput): string {
  const key = v ? v.key : p.slug;
  const image = absolute(f.shopUrl, v?.image ?? p.image);
  // Sold from a minimum up or by the case: the format wants the price of the smallest order, not of one.
  const { min } = quantityRule(p);
  const priceCents = (v ? v.priceCents : p.priceCents) * min;
  if (!image || priceCents <= 0) return '';
  const wasEach = v ? v.compareAtCents : p.compareAtCents, was = wasEach === null ? null : wasEach * min;
  const money = (cents: number) => `${((f.shown ? f.shown(cents) : cents) / 100).toFixed(2)} ${f.currency}`;
  const title = v ? `${p.name} - ${v.title}` : p.name;
  // No stock row means the shop could not sell one, so it is not "in stock".
  const stock = f.stock[key] ?? 0;
  const backorder = f.backorder?.[key];
  const code = gtin((v?.barcode || (v ? '' : p.barcode)) ?? '');
  const extra = p.images.map((i) => absolute(f.shopUrl, i)).filter((u) => u && u !== image).slice(0, MAX_EXTRA_IMAGES);
  const query = [v ? `variant=${v.id}` : '', f.country ? `country=${f.country}` : ''].filter(Boolean).join('&');
  const fields = [
    tag('g:id', feedId(key)),
    tag('title', min > 1 ? `${title.slice(0, MAX_TITLE - 8)} × ${min}` : title.slice(0, MAX_TITLE)),
    tag('description', plainText(p.description, 5000) || p.name),
    tag('link', `${f.shopUrl}${f.prefix ?? ''}/shop/${p.slug}${query ? `?${query}` : ''}`),
    tag('g:image_link', image),
    ...extra.map((u) => tag('g:additional_image_link', u)),
    tag('g:availability', stock <= 0 ? (backorder ? 'backorder' : 'out_of_stock') : p.preorderNote ? 'preorder' : 'in_stock'),
    ...(stock <= 0 && backorder ? [tag('g:availability_date', `${backorder}T00:00:00Z`)] : []),
    // A struck-through price is the normal price; what is charged now is then the sale price.
    ...(was !== null && was > priceCents ? [tag('g:price', money(was)), tag('g:sale_price', money(priceCents))] : [tag('g:price', money(priceCents))]),
    ...(p.vendor ? [tag('g:brand', p.vendor.slice(0, 70))] : []),
    ...(code ? [tag('g:gtin', code)] : []),
    ...(p.productType ? [tag('g:product_type', p.productType)] : []),
    ...(v ? [tag('g:item_group_id', feedId(p.slug))] : []),
    ...(v ? p.options.flatMap((o, i) => (OPTION_FIELDS[o.name.trim().toLowerCase()] && v.options[i] ? [tag(OPTION_FIELDS[o.name.trim().toLowerCase()], v.options[i])] : [])) : []),
  ];
  return `    <item>\n      ${fields.join('\n      ')}\n    </item>`;
}

export function productFeed(f: FeedInput): string {
  const items = f.products.filter(listable).flatMap((p) => (p.variants.length ? p.variants.map((v) => item(p, v, f)) : [item(p, null, f)])).filter(Boolean);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<rss version="2.0" xmlns:g="${FEED_NS}">`,
    '  <channel>',
    `    ${tag('title', f.storeName)}`,
    `    ${tag('link', f.shopUrl)}`,
    `    ${tag('description', f.storeDescription || f.storeName)}`,
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

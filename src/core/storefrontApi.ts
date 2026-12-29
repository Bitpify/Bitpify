// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The Storefront API: what a shop front of your own gets to read, and the link that brings its buyers to the shop's
 * cart or checkout (docs/storefront-api.md). Pure: routes/storefrontApi.ts loads what a visitor may see and passes it in.
 *
 * Money is `{ amount, currency }` in hundredths of the store currency, the same numbers the shop orders in. In a market
 * with another currency `local` says how the shop shows it there; `sats` is the exact price of what is priced in BTC.
 */
import type { Addon } from './addons';
import { publicAddons } from './addons';
import type { Article, Blog, Page, Policy } from './content';
import type { Collection } from './collections';
import type { ContentType, EntryFieldType, ShownEntry } from './contentTypes';
import { tableRows } from './contentTypes';
import type { FieldValue } from './customFields';
import type { Offer } from './priceRules';
import type { Product, Variant } from './catalog';
import { CURRENCY, productImageUrl } from './catalog';
import { currentMarket, shownOf, type MoneyView } from './market.ts';
import { plainText, renderMarkdown } from './markdown';
import { hasQuantityRule, quantityRule } from './quantityRules.ts';

export const STOREFRONT_API = '/api/storefront/v1';
export const PAGE_SIZE = { default: 24, max: 100 } as const;
/** Lines in one cart: as many as an order takes. */
export const MAX_LINES = 20;
export const MAX_ORIGINS = 20;

// ── Addresses that may call it from a browser ───────────────────────────

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
/** One address as the browser sends it in `Origin`, or null: https and a host name, or http on this computer for whoever builds the front. */
export function cleanOrigin(text: string): string | null {
  const s = text.trim().replace(/\/$/, '');
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(s)) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol === 'http:' && !LOCAL_HOSTS.has(u.hostname)) return null;
  return u.protocol === 'https:' && !u.hostname.includes('.') && !LOCAL_HOSTS.has(u.hostname) ? null : u.origin;
}
/** What was typed in Preferences: one address per line. The first one that is none is named. */
export function parseOrigins(text: string): { ok: true; origins: string[] } | { ok: false; bad: string } {
  const out: string[] = [];
  for (const line of text.split(/[\s,]+/).filter(Boolean)) {
    const o = cleanOrigin(line);
    if (!o) return { ok: false, bad: line.slice(0, 100) };
    if (!out.includes(o)) out.push(o);
  }
  return out.length > MAX_ORIGINS ? { ok: false, bad: `more than ${MAX_ORIGINS} addresses` } : { ok: true, origins: out };
}
export const originsOf = (saved: string | null | undefined): string[] => (saved ?? '').split('\n').filter(Boolean);

/** Where the buyer goes back to: a page on one of those addresses, or null. */
export function cleanReturnUrl(v: unknown, origins: readonly string[]): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  try { const u = new URL(v); return !u.username && !u.password && origins.includes(u.origin) ? u.href : null; } catch { return null; }
}

// ── The link to the shop's cart ─────────────────────────────────────────

export type LinkLine = { slug: string; quantity: number; plan?: number; amount?: number; addons?: Record<string, string | true> };
export type CartLink = { to: 'cart' | 'checkout'; lines: LinkLine[]; codes?: string[]; country?: string; returnUrl?: string };
export const OPEN_CART = '/shop/cart/open';

const toB64 = (s: string) => { let bin = ''; for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
/**
 * The cart travels in the part of the address after `#`, which browsers send to no server: what a buyer had engraved is
 * in no log. Nothing in it is trusted; the shop checks and prices it again (routes/api.ts, POST /cart/open).
 */
export const cartLink = (base: string, cart: CartLink) => `${base}${OPEN_CART}#${toB64(JSON.stringify(cart))}`;

// ── Shapes ──────────────────────────────────────────────────────────────

export type Money = { amount: number; currency: string; local?: { amount: number; currency: string }; sats?: number };
export function money(cents: number, view: MoneyView | null = currentMarket(), sats?: number | null): Money {
  return {
    amount: cents, currency: CURRENCY,
    ...(view && view.currency !== CURRENCY ? { local: { amount: shownOf(view, cents), currency: view.currency } } : {}),
    ...(sats != null ? { sats } : {}),
  };
}

export type Site = { /** The shop's address, with the language in front of the path where it has one. */ base: string; prefix: string };
export const imageUrl = (site: Site, ref: string | null | undefined): string | null => {
  const path = productImageUrl(ref);
  return path ? (path.startsWith('/') ? site.base + path : path) : null;
};
const pageUrl = (site: Site, path: string) => `${site.base}${site.prefix}${path}`;
/** Formatted text both ways. Pictures get full addresses; links to pages of the shop stay paths, so the front can answer them itself. */
const rich = (site: Site, md: string) => ({ markdown: md, html: renderMarkdown(md).replace(/(<img\b[^>]*\ssrc=")\/(?!\/)/g, `$1${site.base}/`) });

export type Shelf = { stock: Record<string, number | null>; backorder: Record<string, string> };
const stateOf = (p: Product, key: string, shelf: Shelf) => {
  const n = shelf.stock[key] ?? null, ships = shelf.backorder[key] ?? null;
  // Fewer left than the smallest order: nobody can buy it, as on the shop's own page.
  const enough = n === null || n >= quantityRule(p).min;
  return { available: !p.unpriced && (enough || !!ships), stock: n, backorderShipsOn: enough ? null : ships };
};
const compareAt = (now: number, was: number | null) => (was !== null && was > now ? was : null);

/** What a list of products needs. */
export function productCard(p: Product, shelf: Shelf, site: Site) {
  const keys = p.variants.length ? p.variants.map((v) => v.key) : [p.slug];
  const was = p.variants.length ? null : compareAt(p.priceCents, p.compareAtCents);
  const sats = p.priceUnit === 'btc' ? (p.variants.length ? p.variants.map((v) => v.priceSats ?? 0) : [p.priceSats ?? 0]) : null;
  return {
    handle: p.slug, name: p.name, url: pageUrl(site, `/shop/${p.slug}`), type: p.productType, vendor: p.vendor, tags: p.tags,
    summary: plainText(p.description), image: imageUrl(site, p.image),
    // Null while a product priced in BTC has no usable rate: it can't be bought then.
    price: p.unpriced ? null : { min: money(p.minPriceCents, undefined, sats && Math.min(...sats)), max: money(p.maxPriceCents, undefined, sats && Math.max(...sats)) },
    compareAt: p.unpriced || was === null ? null : money(was, undefined, p.compareAtSats),
    available: keys.some((k) => stateOf(p, k, shelf).available),
    /** False: `handle` alone can go in the cart. True: the buyer has something to choose or type first. */
    needsChoice: p.variants.length > 0 || !!p.pwyw || (p.addons ?? []).some((a) => a.required),
    kind: p.giftCard ? 'gift_card' as const : p.kind, preorder: p.preorderNote ? { note: p.preorderNote, depositPercent: p.depositPct } : null,
    rating: p.rating ? { average: p.rating.avg, count: p.rating.count } : null, updatedAt: p.updatedAt,
  };
}

const variantOut = (p: Product, v: Variant, shelf: Shelf, site: Site) => {
  const was = compareAt(v.priceCents, v.compareAtCents);
  return {
    item: v.key, title: v.title, options: v.options, price: p.unpriced ? null : money(v.priceCents, undefined, v.priceSats),
    compareAt: p.unpriced || was === null ? null : money(was, undefined, v.compareAtSats), image: imageUrl(site, v.image), ...stateOf(p, v.key, shelf),
  };
};
const addonsOut = (p: Product) => publicAddons(p).map((a) => {
  const help = (p.addons as Addon[] | undefined)?.find((x) => x.id === a.id)?.help ?? '';
  const price = (x: { priceCents: number; priceSats?: number }) => (x.priceCents ? money(x.priceCents, undefined, x.priceSats) : null);
  return { id: a.id, kind: a.kind, name: a.name, help, required: a.required, ...(a.kind === 'text' ? { maxLength: a.max } : {}), ...(a.kind === 'choice' ? { choices: a.choices.map((c) => ({ id: c.id, label: c.label, price: price(c) })) } : { price: price(a) }) };
});

export type Extras = {
  fields: FieldValue[]; plans: { id: number; label: string; discountPct: number }[]; offers: Offer[];
  contents: { quantity: number; name: string; handle: string }[]; related: string[]; seo: { title: string; description: string };
};
/** Everything the shop's own product page shows. */
export function productDetail(p: Product, shelf: Shelf, site: Site, x: Extras) {
  const rule = quantityRule(p);
  return {
    ...productCard(p, shelf, site), description: rich(site, p.description), images: p.images.flatMap((i) => imageUrl(site, i) ?? []),
    specs: p.specs, mintage: p.mintage,
    options: p.options.map((o) => ({ name: o.label ?? o.name, values: o.valueLabels ?? o.values })),
    ...(p.variants.length ? { item: null, stock: null, backorderShipsOn: null } : { item: p.slug, stock: stateOf(p, p.slug, shelf).stock, backorderShipsOn: stateOf(p, p.slug, shelf).backorderShipsOn }),
    variants: p.variants.map((v) => variantOut(p, v, shelf, site)),
    quantity: { min: rule.min, step: rule.step, max: rule.max, limited: hasQuantityRule(p) },
    // In cents of the store currency, or in sats for a product priced in BTC: the number a cart line sends as `amount`.
    payWhatYouWant: p.pwyw ? { unit: p.pwyw.unit === 'btc' ? 'sats' as const : 'cents' as const, min: p.pwyw.min, suggested: p.pwyw.suggested, max: p.pwyw.max } : null,
    addons: addonsOut(p), subscriptions: x.plans.map((s) => ({ plan: s.id, label: s.label, discountPercent: s.discountPct })),
    offers: x.offers.map((o) => ({ title: o.title, minimumOrder: o.minOrderCents ? money(o.minOrderCents) : null, tiers: o.tiers.map((t) => ('percent' in t ? { quantity: t.qty, percentOff: t.percent } : { quantity: t.qty, price: money(t.cents) })) })),
    contents: x.contents, fields: x.fields.filter((f) => f.show).map((f) => fieldOut(f, site)), related: x.related, seo: x.seo,
  };
}

/** A value in the form a program expects: a number as a number, a table as rows, an entry with what is in it. */
function valueOut(type: EntryFieldType, value: string, site: Site): unknown {
  switch (type) {
    case 'number': return Number(value);
    case 'yes_no': return value === '1';
    case 'markdown': return rich(site, value);
    case 'table': return tableRows(value);
    default: return value;
  }
}
const fieldOut = (f: FieldValue, site: Site) =>
  f.type === 'entries' ? { key: f.key, label: f.label, type: f.type, value: (f.entries ?? []).map((e) => entryOut(e, site)) } : { key: f.key, label: f.label, type: f.type, value: valueOut(f.type, f.value, site) };
export const entryOut = (e: ShownEntry, site: Site) => ({
  type: e.type, handle: e.handle, title: e.title, image: imageUrl(site, e.image), url: e.of.pages ? pageUrl(site, `/info/${e.type}/${e.handle}`) : null,
  fields: e.of.fields.filter((f) => e.fields[f.key]).map((f) => ({ key: f.key, label: f.label, type: f.type, value: valueOut(f.type, e.fields[f.key]!, site) })),
});
export const typeOut = (t: ContentType, entries: number) => ({ type: t.handle, name: t.name, description: t.description, entries });

export const collectionOut = (c: Collection, products: number, image: string | null, site: Site) => ({
  handle: c.handle, title: c.title, url: pageUrl(site, `/collections/${c.handle}`), summary: plainText(c.description), image: imageUrl(site, image), products,
});
export const collectionDetail = (c: Collection, products: number, image: string | null, fields: FieldValue[], site: Site) => ({
  ...collectionOut(c, products, image, site), description: c.description, sort: c.sort, fields: fields.filter((f) => f.show).map((f) => fieldOut(f, site)),
  seo: { title: c.seoTitle || c.title, description: c.seoDescription || plainText(c.description, 200) },
});

export const pageOut = (p: Page, site: Site) => ({ handle: p.handle, title: p.title, url: pageUrl(site, `/pages/${p.handle}`), updatedAt: p.updatedAt });
export const pageDetail = (p: Page, site: Site) => ({ ...pageOut(p, site), body: rich(site, p.body), seo: { title: p.seoTitle || p.title, description: p.seoDescription || plainText(p.body, 200) } });
export const blogOut = (b: Blog, site: Site) => ({ handle: b.handle, title: b.title, url: pageUrl(site, `/blogs/${b.handle}`) });
export const articleOut = (a: Article, site: Site) => ({
  blog: a.blog, handle: a.handle, title: a.title, url: pageUrl(site, `/blogs/${a.blog}/${a.handle}`), excerpt: a.excerpt || plainText(a.body), image: imageUrl(site, a.image), author: a.author, tags: a.tags, publishedAt: a.publishedAt,
});
export const articleDetail = (a: Article, site: Site) => ({ ...articleOut(a, site), body: rich(site, a.body), seo: { title: a.seoTitle || a.title, description: a.seoDescription || a.excerpt || plainText(a.body, 200) } });
export const policyOut = (p: Policy, site: Site) => ({ handle: p.path, title: p.title, url: pageUrl(site, `/policies/${p.path}`), updatedAt: p.updatedAt });
export const policyDetail = (p: Policy, site: Site) => ({ ...policyOut(p, site), body: rich(site, p.body) });

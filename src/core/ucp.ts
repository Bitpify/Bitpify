// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * UCP (Universal Commerce Protocol) catalog and profile: the shapes, pinned to one spec version (docs/ucp.md).
 *
 * Pure functions: routes/ucp.ts loads the products a visitor may see and passes them in. Read only;
 * carts and checkouts are in core/agentCheckout.ts, and there is no payment handler. Prices are the store currency in minor
 * units, as the storefront shows them: a BTC-priced product is converted at the current rate, and one with no
 * usable rate is left out. Responses are tested against the spec's own JSON Schemas (test/fixtures/ucp).
 */
import type { Product, Variant } from './catalog';
import { productImageUrl } from './catalog';
import { plainText } from './markdown';
import { quantityRule } from './quantityRules.ts';
import { searchStore } from './search';

export const UCP_VERSION = '2026-08-25';
export const CAP_SEARCH = 'dev.ucp.shopping.catalog.search';
export const CAP_LOOKUP = 'dev.ucp.shopping.catalog.lookup';
/** Carts and checkouts an assistant prepares (core/agentCheckout.ts), with a setting of their own. */
export const CAP_CART = 'dev.ucp.shopping.cart';
export const CAP_CHECKOUT = 'dev.ucp.shopping.checkout';
export const CAP_DISCOUNT = 'dev.ucp.shopping.discount';
export const CAP_FULFILLMENT = 'dev.ucp.shopping.fulfillment';
/** The REST endpoint the profile advertises; operations are appended to it (/ucp/catalog/search …). */
export const UCP_PATH = '/ucp';
export const MAX_LOOKUP_IDS = 50;
export const MAX_PAGE = 50;
export const DEFAULT_PAGE = 10;
const MAX_ID = 200;
const MAX_QUERY = 100;

type Money = { amount: number; currency: string };
type Stock = Record<string, number | null>;
export type Catalog = { products: Product[]; stock: Stock; /** Ship dates of the keys on backorder. */ backorder?: Record<string, string>; shopUrl: string; /** The language in front of a page's path, where it has one. */ prefix?: string; currency: string };
type Msg = { type: 'info' | 'warning'; code: string; content: string } | { type: 'error'; code: string; content: string; severity: 'recoverable' | 'unrecoverable' };

const spec = (path: string) => `https://ucp.dev/${UCP_VERSION}/${path}`;

/** The business profile served at /.well-known/ucp. */
export function profile(shopUrl: string, checkout = false) {
  const one = (page: string, schema: string, more: object = {}) => [{ version: UCP_VERSION, spec: spec(`specification/shopping/${page}`), schema: spec(`schemas/shopping/${schema}.json`), ...more }];
  return {
    ucp: {
      version: UCP_VERSION,
      services: {
        'dev.ucp.shopping': [{
          version: UCP_VERSION,
          spec: spec('specification/overview'),
          transport: 'rest',
          schema: spec('services/shopping/rest.openapi.json'),
          endpoint: `${shopUrl}${UCP_PATH}`,
        }],
      },
      capabilities: {
        [CAP_SEARCH]: [{ version: UCP_VERSION, spec: spec('specification/shopping/catalog/search'), schema: spec('schemas/shopping/catalog_search.json') }],
        [CAP_LOOKUP]: [{ version: UCP_VERSION, spec: spec('specification/shopping/catalog/lookup'), schema: spec('schemas/shopping/catalog_lookup.json') }],
        ...(checkout ? {
          [CAP_CART]: one('cart', 'cart'), [CAP_CHECKOUT]: one('checkout', 'checkout'),
          [CAP_DISCOUNT]: one('extensions/discount', 'discount', { extends: [CAP_CART, CAP_CHECKOUT] }), [CAP_FULFILLMENT]: one('extensions/fulfillment', 'fulfillment', { extends: CAP_CHECKOUT }),
        } : {}),
      },
      payment_handlers: {},
    },
  };
}

const envelope = (cap: string, error = false) => ({ version: UCP_VERSION, ...(error ? { status: 'error' as const } : {}), capabilities: { [cap]: [{ version: UCP_VERSION }] } });

/** A business error (HTTP 200): the request was understood but nothing can be returned for it. */
export const errorResponse = (cap: string, code: string, content: string) =>
  ({ ucp: envelope(cap, true), messages: [{ type: 'error', code, content, severity: 'unrecoverable' }] });

// ── Products ────────────────────────────────────────────────────────────────

/**
 * Products an agent may see: what the storefront lists, minus BTC-priced ones that can't be priced right now and
 * pay-what-you-want ones (UCP has no way to say "you choose the price", and the minimum would read as the price).
 */
export const visible = (products: readonly Product[]) => products.filter((p) => p.status === 'active' && !p.unpriced && !p.pwyw);

const abs = (shopUrl: string, image: string | null | undefined) => {
  const path = productImageUrl(image);
  return path ? (path.startsWith('/') ? `${shopUrl}${path}` : path) : '';
};

const money = (cents: number, currency: string): Money => ({ amount: Math.max(0, Math.round(cents)), currency });

function availability(p: Product, key: string, cat: Catalog) {
  const n = cat.stock[key];
  if (n === null || n === undefined) return p.preorderNote ? { available: true, status: 'preorder' } : { available: true };
  if (n > 0) return { available: true, status: p.preorderNote ? 'preorder' : 'in_stock' };
  return cat.backorder?.[key] ? { available: true, status: 'backorder' } : { available: false, status: 'out_of_stock' };
}

/** One purchasable line: a variant, or the product itself when it has none (its id is then the product id). */
type Line = { id: string; title: string; options: string[]; priceCents: number; compareAtCents: number | null; image: string | null };
const lines = (p: Product): Line[] =>
  p.variants.length
    ? p.variants.map((v: Variant) => ({ id: v.key, title: v.title, options: v.options, priceCents: v.priceCents, compareAtCents: v.compareAtCents, image: v.image }))
    : [{ id: p.slug, title: p.name, options: [], priceCents: p.priceCents, compareAtCents: p.compareAtCents, image: null }];

const isAvailable = (p: Product, l: Line, cat: Catalog) => availability(p, l.id, cat).available;

function variantOut(p: Product, l: Line, cat: Catalog, inputs?: { id: string; match: string }[]) {
  const image = abs(cat.shopUrl, l.image);
  return {
    id: l.id,
    title: l.title,
    description: { plain: p.variants.length ? `${p.name}: ${l.title}` : p.name },
    url: `${cat.shopUrl}${cat.prefix ?? ''}/shop/${p.slug}`,
    price: money(l.priceCents, cat.currency),
    ...(l.compareAtCents !== null && l.compareAtCents > l.priceCents ? { list_price: money(l.compareAtCents, cat.currency) } : {}),
    availability: availability(p, l.id, cat),
    ...(p.options.length ? { options: p.options.map((o, i) => ({ name: o.name, label: l.options[i] ?? '' })) } : {}),
    ...(image ? { media: [{ type: 'image', url: image }] } : {}),
    ...(inputs ? { inputs } : {}),
  };
}

/** A product in UCP shape, with the given lines as its variants (featured first). */
function productOut(p: Product, ls: Line[], cat: Catalog, inputs?: Map<string, { id: string; match: string }[]>) {
  const all = lines(p);
  const prices = all.map((l) => l.priceCents);
  const lists = all.filter((l) => l.compareAtCents !== null && l.compareAtCents > l.priceCents).map((l) => l.compareAtCents!);
  const media = p.images.map((i) => abs(cat.shopUrl, i)).filter(Boolean).map((url) => ({ type: 'image', url }));
  // The format has no field for these, so an agent reads them where a person would.
  const { min, step } = quantityRule(p);
  const terms = [step > 1 ? `Sold in cases of ${step}.` : '', min > step ? `Minimum order: ${min}.` : ''].filter(Boolean).join(' ');
  const description = [plainText(p.description, 5000) || p.name, terms].filter(Boolean).join('\n');
  return {
    id: p.slug,
    handle: p.slug,
    title: p.name,
    description: { plain: description },
    url: `${cat.shopUrl}${cat.prefix ?? ''}/shop/${p.slug}`,
    ...(p.productType ? { categories: [{ value: p.productType }] } : {}),
    price_range: { min: money(Math.min(...prices), cat.currency), max: money(Math.max(...prices), cat.currency) },
    ...(lists.length ? { list_price_range: { min: money(Math.min(...lists), cat.currency), max: money(Math.max(...lists), cat.currency) } } : {}),
    ...(media.length ? { media } : {}),
    ...(p.options.length ? { options: p.options.map((o) => ({ name: o.name, values: o.values.map((label) => ({ label })) })) } : {}),
    variants: ls.map((l) => variantOut(p, l, cat, inputs?.get(l.id))),
    ...(p.rating && p.rating.count > 0 ? { rating: { value: Math.round(p.rating.avg * 10) / 10, scale_min: 1, scale_max: 5, count: p.rating.count } } : {}),
    ...(p.tags.length ? { tags: p.tags } : {}),
  };
}

/** The variant shown first: the first one that can be bought, else the first. */
const featured = (p: Product, cat: Catalog) => {
  const ls = lines(p);
  return ls.find((l) => isAvailable(p, l, cat)) ?? ls[0];
};

// ── Requests ────────────────────────────────────────────────────────────────

export type Bad = { bad: string };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const minor = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined);

type Filters = { categories: string[]; min?: number; max?: number; ignoredPrice: boolean };
function parseFilters(body: Record<string, unknown>, currency: string): Filters | Bad {
  const f = body.filters;
  if (f === undefined) return { categories: [], ignoredPrice: false };
  if (!isObj(f)) return { bad: 'filters must be an object' };
  const categories = f.categories === undefined ? [] : Array.isArray(f.categories) && f.categories.every((x) => typeof x === 'string') ? (f.categories as string[]).slice(0, 20).map((x) => x.toLowerCase().slice(0, 100)) : null;
  if (!categories) return { bad: 'filters.categories must be an array of strings' };
  if (f.price === undefined) return { categories, ignoredPrice: false };
  if (!isObj(f.price)) return { bad: 'filters.price must be an object' };
  const min = f.price.min === undefined ? undefined : minor(f.price.min);
  const max = f.price.max === undefined ? undefined : minor(f.price.max);
  if ((f.price.min !== undefined && min === undefined) || (f.price.max !== undefined && max === undefined)) return { bad: 'filters.price amounts must be whole minor units' };
  // Price filters are in context.currency; this shop prices in one currency and does not convert.
  const ctx = isObj(body.context) ? body.context : {};
  if (typeof ctx.currency === 'string' && ctx.currency.toUpperCase() !== currency) return { categories, ignoredPrice: true };
  return { categories, min, max, ignoredPrice: false };
}

const inCategories = (p: Product, cats: string[]) => !cats.length || cats.some((c) => p.productType.toLowerCase() === c || p.tags.includes(c));
const priceOk = (cents: number, f: Filters) => (f.min === undefined || cents >= f.min) && (f.max === undefined || cents <= f.max);
const priceIgnored = (): Msg => ({ type: 'warning', code: 'filter_ignored', content: 'The price filter was ignored: this shop prices in one currency and does not convert.' });

// ── Search ──────────────────────────────────────────────────────────────────

export function search(body: unknown, cat: Catalog) {
  if (!isObj(body)) return { bad: 'the body must be a JSON object' };
  const q = body.query === undefined ? '' : typeof body.query === 'string' ? body.query.trim().slice(0, MAX_QUERY) : null;
  if (q === null) return { bad: 'query must be a string' };
  const f = parseFilters(body, cat.currency);
  if ('bad' in f) return f;
  if (!q && f.categories.length === 0 && f.min === undefined && f.max === undefined && !f.ignoredPrice) return { bad: 'send a query or at least one filter' };
  const page = isObj(body.pagination) ? body.pagination : {};
  const limit = page.limit === undefined ? DEFAULT_PAGE : Number.isSafeInteger(page.limit) && (page.limit as number) >= 1 ? Math.min(MAX_PAGE, page.limit as number) : null;
  if (limit === null) return { bad: 'pagination.limit must be a whole number from 1' };
  const offset = page.cursor === undefined ? 0 : typeof page.cursor === 'string' && /^o\d{1,6}$/.test(page.cursor) ? Number(page.cursor.slice(1)) : null;
  if (offset === null) return { bad: 'pagination.cursor is not one this shop gave out' };

  const pool = visible(cat.products);
  const ranked = q ? searchStore(q, { products: pool }).products : [...pool].sort((a, b) => a.sortKey - b.sortKey || a.name.localeCompare(b.name));
  const hits = ranked
    .filter((p) => inCategories(p, f.categories))
    .map((p) => ({ p, ls: lines(p).filter((l) => priceOk(l.priceCents, f)) }))
    .filter((x) => x.ls.length);
  const pageHits = hits.slice(offset, offset + limit);
  const more = offset + limit < hits.length;
  const products = pageHits.map(({ p, ls }) => {
    const first = featured(p, cat);
    return productOut(p, [ls.find((l) => l.id === first.id) ?? ls[0]], cat);
  });
  return {
    ucp: envelope(CAP_SEARCH),
    products,
    pagination: { has_next_page: more, ...(more ? { cursor: `o${offset + limit}` } : {}), total_count: hits.length },
    ...(f.ignoredPrice ? { messages: [priceIgnored()] } : {}),
  };
}

// ── Lookup ──────────────────────────────────────────────────────────────────

type Hit = { p: Product; line: Line; match: 'exact' | 'featured' };

/** Product id or handle (the slug), or variant id (the stock key). SKUs are not shown or matched: they can be internal codes. */
function resolve(id: string, pool: readonly Product[], cat: Catalog, ok: (l: Line) => boolean = () => true): Hit[] {
  const p = pool.find((x) => x.slug === id);
  if (p) {
    const ls = lines(p).filter(ok);
    const line = ls.find((l) => isAvailable(p, l, cat)) ?? ls[0];
    return line ? [{ p, line, match: 'featured' }] : [];
  }
  const hits: Hit[] = [];
  for (const x of pool) {
    for (const l of lines(x)) if (l.id === id) hits.push({ p: x, line: l, match: 'exact' });
    if (hits.length >= 10) break;
  }
  return hits;
}

function parseIds(v: unknown): string[] | Bad {
  if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string')) return { bad: 'ids must be a non-empty array of strings' };
  return [...new Set((v as string[]).map((x) => x.trim().slice(0, MAX_ID)).filter(Boolean))];
}

export function lookup(body: unknown, cat: Catalog): object | Bad | { tooLarge: true } {
  if (!isObj(body)) return { bad: 'the body must be a JSON object' };
  const ids = parseIds(body.ids);
  if ('bad' in ids) return ids;
  if (ids.length > MAX_LOOKUP_IDS) return { tooLarge: true };
  const f = parseFilters(body, cat.currency);
  if ('bad' in f) return f;
  const pool = visible(cat.products).filter((p) => inCategories(p, f.categories));
  const byProduct = new Map<string, { p: Product; lines: Line[]; inputs: Map<string, { id: string; match: string }[]> }>();
  const messages: Msg[] = f.ignoredPrice ? [priceIgnored()] : [];
  for (const id of ids) {
    const hits = resolve(id, pool, cat, (l) => priceOk(l.priceCents, f)).filter((h) => priceOk(h.line.priceCents, f));
    if (!hits.length) { messages.push({ type: 'info', code: 'not_found', content: id }); continue; }
    for (const h of hits) {
      const e = byProduct.get(h.p.slug) ?? { p: h.p, lines: [] as Line[], inputs: new Map<string, { id: string; match: string }[]>() };
      byProduct.set(h.p.slug, e);
      if (!e.lines.some((l) => l.id === h.line.id)) e.lines.push(h.line);
      e.inputs.set(h.line.id, [...(e.inputs.get(h.line.id) ?? []), { id, match: h.match }]);
    }
  }
  return {
    ucp: envelope(CAP_LOOKUP),
    products: [...byProduct.values()].map((e) => productOut(e.p, e.lines, cat, e.inputs)),
    ...(messages.length ? { messages } : {}),
  };
}

// ── One product in full ─────────────────────────────────────────────────────

export function getProduct(body: unknown, cat: Catalog): object | Bad {
  if (!isObj(body)) return { bad: 'the body must be a JSON object' };
  if (typeof body.id !== 'string' || !body.id.trim()) return { bad: 'id must be a non-empty string' };
  const id = body.id.trim().slice(0, MAX_ID);
  const selected = body.selected === undefined ? [] : Array.isArray(body.selected) && body.selected.every((s) => isObj(s) && typeof s.name === 'string' && typeof s.label === 'string') ? (body.selected as { name: string; label: string }[]) : null;
  if (!selected) return { bad: 'selected must be an array of { name, label }' };
  const prefs = body.preferences === undefined ? [] : Array.isArray(body.preferences) && body.preferences.every((x) => typeof x === 'string') ? (body.preferences as string[]) : null;
  if (!prefs) return { bad: 'preferences must be an array of strings' };
  const f = parseFilters(body, cat.currency);
  if ('bad' in f) return f;

  const hit = resolve(id, visible(cat.products), cat)[0];
  if (!hit) return errorResponse(CAP_LOOKUP, 'not_found', `Product not found: ${id}`);
  const { p } = hit;
  const all = lines(p).filter((l) => priceOk(l.priceCents, f));
  if (!all.length) return errorResponse(CAP_LOOKUP, 'not_found', `No variant of ${id} matches the filters`);
  const names = p.options.map((o) => o.name);
  const matches = (l: Line, sel: { name: string; label: string }[]) => sel.every((s) => l.options[names.indexOf(s.name)] === s.label);

  // Selections: one per option name (the last one wins); unknown names are dropped. With none, the featured line's.
  let sel = [...new Map(selected.filter((s) => names.includes(s.name)).map((s) => [s.name, s])).values()];
  if (!selected.length) {
    const base = hit.match === 'exact' ? hit.line : all.find((l) => isAvailable(p, l, cat)) ?? all[0];
    sel = names.map((name, i) => ({ name, label: base.options[i] ?? '' })).filter((s) => s.label);
  }
  // Relax: drop options from the end of the priority list (preferences first, then request order) until a line matches.
  const rank = (n: string) => (prefs.includes(n) ? prefs.indexOf(n) : prefs.length + sel.findIndex((s) => s.name === n));
  sel.sort((a, b) => rank(a.name) - rank(b.name));
  while (sel.length && !all.some((l) => matches(l, sel))) sel.pop();
  sel.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));

  const chosen = all.filter((l) => matches(l, sel));
  const exact = hit.match === 'exact' ? chosen.find((l) => l.id === hit.line.id) : undefined;
  const first: Line = exact ?? chosen.find((l) => isAvailable(p, l, cat)) ?? chosen[0];
  const ordered = [first, ...chosen.filter((l) => l !== first)];
  const out = productOut(p, ordered, cat);
  return {
    ucp: envelope(CAP_LOOKUP),
    product: {
      ...out,
      ...(names.length ? {
        selected: sel,
        options: p.options.map((o, i) => {
          const others = sel.filter((s) => s.name !== o.name);
          return {
            name: o.name,
            values: o.values.map((label) => {
              const ls = all.filter((l) => l.options[i] === label && matches(l, others));
              return { label, exists: ls.length > 0, available: ls.some((l) => isAvailable(p, l, cat)) };
            }),
          };
        }),
      } : {}),
    },
  };
}

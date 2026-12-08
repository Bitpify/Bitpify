// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Collections: products grouped by hand or by rules (migrations/0009).
 * An automated collection is evaluated when it is shown, so a product joins
 * or leaves as soon as it matches or stops matching.
 */
import { SLUG_RE, type Product } from './catalog.ts';
import { localize, localizeOne } from './translations.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;

export type RuleField = 'title' | 'type' | 'tag' | 'price' | 'stock' | 'mintage';
export type RuleOp = 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'starts_with' | 'ends_with' | 'gt' | 'lt';
export type Rule = { field: RuleField; op: RuleOp; value: string };
export type CollectionSort = 'manual' | 'best-selling' | 'title' | 'price-asc' | 'price-desc' | 'newest';

export type Collection = {
  handle: string;
  title: string;
  description: string;
  image: string | null;
  kind: 'manual' | 'automated';
  rules: Rule[];
  match: 'all' | 'any';
  sort: CollectionSort;
  status: 'active' | 'draft';
  sortKey: number;
  seoTitle: string;
  seoDescription: string;
  /** Manual collections: product slugs in order. */
  productSlugs: string[];
};

export const RULE_FIELDS: { value: RuleField; label: string; numeric: boolean }[] = [
  { value: 'title', label: 'Product title', numeric: false },
  { value: 'type', label: 'Product type', numeric: false },
  { value: 'tag', label: 'Product tag', numeric: false },
  { value: 'price', label: 'Price', numeric: true },
  { value: 'stock', label: 'Inventory stock', numeric: true },
  { value: 'mintage', label: 'Edition size', numeric: true },
];
export const RULE_OPS: { value: RuleOp; label: string; numeric: boolean | null }[] = [
  { value: 'equals', label: 'is equal to', numeric: null },
  { value: 'not_equals', label: 'is not equal to', numeric: null },
  { value: 'gt', label: 'is greater than', numeric: true },
  { value: 'lt', label: 'is less than', numeric: true },
  { value: 'contains', label: 'contains', numeric: false },
  { value: 'not_contains', label: 'does not contain', numeric: false },
  { value: 'starts_with', label: 'starts with', numeric: false },
  { value: 'ends_with', label: 'ends with', numeric: false },
];
export const SORTS: { value: CollectionSort; label: string }[] = [
  { value: 'manual', label: 'Manually' },
  { value: 'best-selling', label: 'Best selling' },
  { value: 'title', label: 'Alphabetically, A–Z' },
  { value: 'price-asc', label: 'Price, low to high' },
  { value: 'price-desc', label: 'Price, high to low' },
  { value: 'newest', label: 'Date, new to old' },
];
export const MAX_RULES = 10;

/** One rule, or null if it doesn't make sense (unknown field, op that doesn't fit, empty value). */
export function cleanRule(raw: unknown): Rule | null {
  if (!raw || typeof raw !== 'object') return null;
  const { field, op, value } = raw as Record<string, unknown>;
  const f = RULE_FIELDS.find((x) => x.value === field);
  const o = RULE_OPS.find((x) => x.value === op);
  if (!f || !o || typeof value !== 'string') return null;
  if (o.numeric !== null && o.numeric !== f.numeric) return null;
  if (f.value === 'tag' && !['equals', 'not_equals'].includes(o.value)) return null;
  const v = value.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!v) return null;
  if (f.numeric && !/^\d+(\.\d{1,2})?$/.test(v)) return null;
  return { field: f.value, op: o.value, value: v };
}

/** Does a product match one rule? Stock is the product's total (all variants). */
export function matchesRule(p: Product, rule: Rule, stock: number | null): boolean {
  const f = RULE_FIELDS.find((x) => x.value === rule.field)!;
  if (f.numeric) {
    const n = rule.field === 'price' ? p.minPriceCents / 100 : rule.field === 'stock' ? stock : p.mintage;
    if (n === null || n === undefined) return rule.op === 'not_equals';
    const v = Number(rule.value);
    return rule.op === 'equals' ? n === v : rule.op === 'not_equals' ? n !== v : rule.op === 'gt' ? n > v : n < v;
  }
  if (rule.field === 'tag') {
    const has = p.tags.includes(rule.value.toLowerCase());
    return rule.op === 'equals' ? has : !has;
  }
  // The title as the shop wrote it: a translated name (core/translations.ts) must not change which products a collection holds.
  const text = (rule.field === 'title' ? p.sourceName ?? p.name : p.productType).toLowerCase();
  const v = rule.value.toLowerCase();
  switch (rule.op) {
    case 'equals': return text === v;
    case 'not_equals': return text !== v;
    case 'contains': return text.includes(v);
    case 'not_contains': return !text.includes(v);
    case 'starts_with': return text.startsWith(v);
    case 'ends_with': return text.endsWith(v);
    default: return false;
  }
}

/**
 * The products a collection shows, in its order. `products` should be the
 * active products; `sales` (units sold by product slug) is for best-selling.
 */
export function collectionProducts(c: Collection, products: Product[], stock: Record<string, number | null>, sales: Record<string, number> = {}, sort: CollectionSort = c.sort): Product[] {
  let list: Product[];
  if (c.kind === 'manual') {
    const by = new Map(products.map((p) => [p.slug, p]));
    list = c.productSlugs.map((s) => by.get(s)).filter((p): p is Product => !!p);
  } else {
    list = c.rules.length
      ? products.filter((p) => (c.match === 'all' ? c.rules.every : c.rules.some).call(c.rules, (r: Rule) => matchesRule(p, r, stock[p.slug] ?? null)))
      : [];
  }
  return sortProducts(list, sort, sales);
}

export function sortProducts(list: Product[], sort: CollectionSort, sales: Record<string, number> = {}): Product[] {
  const out = [...list];
  switch (sort) {
    case 'title': return out.sort((a, b) => a.name.localeCompare(b.name));
    case 'price-asc': return out.sort((a, b) => a.minPriceCents - b.minPriceCents);
    case 'price-desc': return out.sort((a, b) => b.minPriceCents - a.minPriceCents);
    case 'newest': return out.sort((a, b) => b.createdAt - a.createdAt);
    case 'best-selling': return out.sort((a, b) => (sales[b.slug] ?? 0) - (sales[a.slug] ?? 0));
    default: return out;
  }
}

type Row = {
  handle: string; title: string; description: string; image: string | null; kind: 'manual' | 'automated'; rules: string; match: 'all' | 'any';
  sort: CollectionSort; status: 'active' | 'draft'; sort_key: number; seo_title: string; seo_description: string;
};

function rowToCollection(r: Row, slugs: string[]): Collection {
  let rules: Rule[] = [];
  try { rules = (JSON.parse(r.rules) as unknown[]).map(cleanRule).filter((x): x is Rule => !!x); } catch { /* none */ }
  return {
    handle: r.handle, title: r.title, description: r.description, image: r.image, kind: r.kind, rules, match: r.match, sort: r.sort,
    status: r.status, sortKey: r.sort_key, seoTitle: r.seo_title, seoDescription: r.seo_description, productSlugs: slugs,
  };
}

const byHandle = (c: Collection) => c.handle;

export async function loadCollections(db: D1Database, opts: { status?: 'active' } = {}): Promise<Collection[]> {
  const [cols, links] = await db.batch<any>([
    opts.status ? db.prepare("SELECT * FROM collections WHERE status = 'active' ORDER BY sort_key, title") : db.prepare('SELECT * FROM collections ORDER BY sort_key, title'),
    db.prepare('SELECT handle, product_slug FROM collection_products ORDER BY position, product_slug'),
  ]);
  const by = new Map<string, string[]>();
  for (const l of links.results as { handle: string; product_slug: string }[]) by.set(l.handle, [...(by.get(l.handle) ?? []), l.product_slug]);
  return localize(db, 'collection', (cols.results as Row[]).map((r) => rowToCollection(r, by.get(r.handle) ?? [])), byHandle);
}

export async function getCollection(db: D1Database, handle: string): Promise<Collection | null> {
  if (!SLUG_RE.test(handle)) return null;
  const [row, links] = await db.batch<any>([
    db.prepare('SELECT * FROM collections WHERE handle = ?1').bind(handle),
    db.prepare('SELECT product_slug FROM collection_products WHERE handle = ?1 ORDER BY position, product_slug').bind(handle),
  ]);
  const r = row.results[0] as Row | undefined;
  return r ? localizeOne(db, 'collection', rowToCollection(r, (links.results as { product_slug: string }[]).map((x) => x.product_slug)), byHandle) : null;
}

/** Units sold per product (paid and shipped orders), for best-selling sorts. */
export async function unitsSold(db: D1Database): Promise<Record<string, number>> {
  const { results } = await db.prepare(
    `SELECT CASE WHEN instr(l.slug, ':') > 0 THEN substr(l.slug, 1, instr(l.slug, ':') - 1) ELSE l.slug END AS slug, SUM(l.quantity) AS n
     FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status IN ('paid', 'shipped') GROUP BY 1`,
  ).all<{ slug: string; n: number }>();
  return Object.fromEntries(results.map((r) => [r.slug, r.n]));
}

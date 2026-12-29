// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Store search: products, collections, pages and blog posts.
 *
 * A limited-edition shop has tens of products, not millions, so search runs
 * in memory over what the storefront already loads: no index to keep in sync,
 * and drafts or hidden content can't leak because they are never passed in.
 *
 * Matching: the query is split into words (case, accents and punctuation
 * ignored). Every word must match somewhere: a whole word scores most, the
 * start of a word less, and words of 3+ letters also match inside a word
 * ("chip" finds "chips", "bitcoin" finds "#bitcoin"). Each field has a weight,
 * so a match in the name outranks one in the description.
 */
import type { Product } from "./catalog.ts";
import type { Collection } from "./collections.ts";
import type { Article, Page } from "./content.ts";
import { entryText, type ShownEntry } from "./contentTypes.ts";
import { plainText } from "./markdown.ts";

export const MAX_QUERY = 100;
const MAX_TERMS = 8;

/** Lowercase, no accents, words separated by single spaces. */
export function normalize(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The query's distinct words, at most 8. */
export function queryTerms(q: string): string[] {
  return [...new Set(normalize(String(q ?? "").slice(0, MAX_QUERY)).split(" ").filter(Boolean))].slice(0, MAX_TERMS);
}

type Field = { text: string; weight: number };

/** 0 when some term matches nowhere; otherwise higher is better. */
export function score(fields: readonly Field[], terms: readonly string[]): number {
  if (!terms.length) return 0;
  const padded = fields.map((f) => ({ s: ` ${normalize(f.text)} `, w: f.weight }));
  let total = 0;
  for (const t of terms) {
    let best = 0;
    for (const { s, w } of padded) {
      const m = s.includes(` ${t} `) ? 3 : s.includes(` ${t}`) ? 2 : t.length >= 3 && s.includes(t) ? 1 : 0;
      if (m * w > best) best = m * w;
    }
    if (!best) return 0;
    total += best;
  }
  // The words together, in order, in the first (main) field.
  if (terms.length > 1 && padded[0]?.s.includes(` ${terms.join(" ")}`)) total += 10 * (padded[0].w || 1);
  return total;
}

function rank<T>(items: readonly T[], terms: readonly string[], fields: (x: T) => Field[], tie: (a: T, b: T) => number): T[] {
  return items
    .map((x) => ({ x, s: score(fields(x), terms) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || tie(a.x, b.x))
    .map((r) => r.x);
}

export const productFields = (p: Product): Field[] => [
  { text: p.name, weight: 10 },
  { text: [p.productType, p.vendor, ...p.tags].join(" "), weight: 5 },
  { text: p.variants.map((v) => `${v.title} ${v.sku}`).join(" "), weight: 6 },
  { text: p.specs.map((s) => `${s.label} ${s.value}`).join(" "), weight: 3 },
  { text: p.description, weight: 1 },
];

export type SearchInput = {
  products?: readonly Product[];
  collections?: readonly Collection[];
  pages?: readonly Page[];
  articles?: readonly Article[];
  /** Entries that have a page. */
  entries?: readonly ShownEntry[];
};

export type SearchResult = { terms: string[]; products: Product[]; collections: Collection[]; pages: Page[]; articles: Article[]; entries: ShownEntry[] };

/**
 * Pass only what visitors may see (active products and collections, published
 * pages, live articles): search does not filter by status itself.
 */
export function searchStore(q: string, input: SearchInput): SearchResult {
  const terms = queryTerms(q);
  if (!terms.length) return { terms, products: [], collections: [], pages: [], articles: [], entries: [] };
  return {
    terms,
    products: rank(input.products ?? [], terms, productFields, (a, b) => a.sortKey - b.sortKey || a.name.localeCompare(b.name)),
    collections: rank(input.collections ?? [], terms, (c) => [{ text: c.title, weight: 10 }, { text: c.description, weight: 1 }], (a, b) => a.title.localeCompare(b.title)),
    pages: rank(input.pages ?? [], terms, (p) => [{ text: p.title, weight: 10 }, { text: plainText(p.body, 5000), weight: 1 }], (a, b) => a.title.localeCompare(b.title)),
    entries: rank(input.entries ?? [], terms, (e) => [{ text: e.title, weight: 10 }, { text: e.of.name, weight: 5 }, { text: plainText(entryText(e, e.of), 5000), weight: 1 }], (a, b) => a.title.localeCompare(b.title)),
    articles: rank(
      input.articles ?? [],
      terms,
      (a) => [{ text: a.title, weight: 10 }, { text: a.tags.join(" "), weight: 5 }, { text: `${a.excerpt} ${plainText(a.body, 5000)}`, weight: 1 }],
      (a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0),
    ),
  };
}

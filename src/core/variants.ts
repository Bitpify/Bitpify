// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Writing many variants at once (up to MAX_VARIANTS per product). Rows travel as one JSON parameter and are read with
 * json_each, so a save is a few statements however many variants it touches, and never meets D1's limit of 100 bound
 * parameters per statement.
 */
import { MAX_VARIANTS, type ProductOption, type Variant } from './catalog.ts';
import { newVariantId } from './productFields.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;
type D1PreparedStatement = import('@cloudflare/workers-types').D1PreparedStatement;

/** Rows per page of the variants table in the admin. */
export const VARIANTS_PER_PAGE = 50;

const json = (col: string) => `json_extract(value, '$.${col}')`;

/** How many variants these options make, without building them. */
export const comboCount = (options: readonly ProductOption[]) => (options.length ? options.reduce((n, o) => n * o.values.length, 1) : 0);

const cartesian = (lists: string[][]): string[][] => lists.reduce<string[][]>((acc, list) => acc.flatMap((a) => list.map((v) => [...a, v])), [[]]);

export type OptionsPlan = {
  keep: { id: string; position: number }[];
  add: { id: string; position: number; options: string[] }[];
  remove: string[];
};

/** Which variants stay (same values, so same id, price, SKU, photo and stock), which are new and which go. */
export function planOptions(options: readonly ProductOption[], existing: readonly { id: string; options: string[] }[]): OptionsPlan {
  if (comboCount(options) > MAX_VARIANTS) throw new RangeError('too many variants');
  const byValues = new Map(existing.map((v) => [JSON.stringify(v.options), v.id]));
  const plan: OptionsPlan = { keep: [], add: [], remove: [] };
  (options.length ? cartesian(options.map((o) => o.values)) : []).forEach((combo, position) => {
    const id = byValues.get(JSON.stringify(combo));
    if (id) plan.keep.push({ id, position });
    else plan.add.push({ id: newVariantId(), position, options: combo });
  });
  const kept = new Set(plan.keep.map((v) => v.id));
  plan.remove = existing.filter((v) => !kept.has(v.id)).map((v) => v.id);
  return plan;
}

/** Saves a product's options and the variants they make. `price` is what a new variant starts at (sats for BTC). */
export function optionStatements(db: D1Database, slug: string, options: readonly ProductOption[], plan: OptionsPlan, price: number, now = Date.now()): D1PreparedStatement[] {
  const stmts = [db.prepare('UPDATE products SET options = ?1, updated_at = ?2 WHERE slug = ?3').bind(JSON.stringify(options), now, slug)];
  if (plan.keep.length) {
    stmts.push(db.prepare(
      `UPDATE product_variants SET position = j.position
         FROM (SELECT ${json('id')} AS id, ${json('position')} AS position FROM json_each(?2)) AS j
        WHERE product_variants.product_slug = ?1 AND product_variants.id = j.id`,
    ).bind(slug, JSON.stringify(plan.keep)));
  }
  if (plan.add.length) {
    const rows = JSON.stringify(plan.add.map((v) => ({ id: v.id, p: v.position, a: v.options[0], b: v.options[1] ?? null, c: v.options[2] ?? null })));
    stmts.push(
      db.prepare(
        `INSERT INTO product_variants (product_slug, id, position, option1, option2, option3, price_cents)
         SELECT ?1, ${json('id')}, ${json('p')}, ${json('a')}, ${json('b')}, ${json('c')}, ?3 FROM json_each(?2)`,
      ).bind(slug, rows, price),
      db.prepare(`INSERT OR IGNORE INTO stock (slug, qty) SELECT ?1 || ':' || ${json('id')}, 0 FROM json_each(?2)`).bind(slug, rows),
    );
  }
  if (plan.remove.length) {
    const ids = JSON.stringify(plan.remove);
    const keys = JSON.stringify(plan.remove.map((id) => `${slug}:${id}`));
    stmts.push(
      db.prepare('DELETE FROM product_variants WHERE product_slug = ?1 AND id IN (SELECT value FROM json_each(?2))').bind(slug, ids),
      // A stock row that orders refer to stays (at 0); otherwise it goes too.
      db.prepare('UPDATE stock SET qty = 0 WHERE slug IN (SELECT value FROM json_each(?1))').bind(keys),
      // Also at locations that don't sell online, which stock.qty doesn't count (core/locations.ts).
      db.prepare('UPDATE stock_levels SET qty = 0 WHERE qty > 0 AND slug IN (SELECT value FROM json_each(?1))').bind(keys),
      db.prepare('DELETE FROM stock WHERE slug IN (SELECT value FROM json_each(?1)) AND NOT EXISTS (SELECT 1 FROM order_lines l WHERE l.slug = stock.slug)').bind(keys),
    );
  }
  return stmts;
}

/** A variant's editable columns. Prices are cents, or sats for a product priced in BTC. */
export type VariantEdit = { id: string; priceCents: number; compareAtCents: number | null; sku: string; barcode: string; image: string | null; costCents: number | null };

export function variantUpdate(db: D1Database, slug: string, edits: readonly VariantEdit[]): D1PreparedStatement {
  return db.prepare(
    `UPDATE product_variants SET price_cents = j.price, compare_at_cents = j.compare, sku = j.sku, barcode = j.barcode, image = j.image, cost_cents = j.cost
       FROM (SELECT ${json('id')} AS id, ${json('priceCents')} AS price, ${json('compareAtCents')} AS compare, ${json('sku')} AS sku,
                    ${json('barcode')} AS barcode, ${json('image')} AS image, ${json('costCents')} AS cost FROM json_each(?2)) AS j
      WHERE product_variants.product_slug = ?1 AND product_variants.id = j.id`,
  ).bind(slug, JSON.stringify(edits));
}

/** New counts, each written only if the count is still `was`: a checkout in the meantime wins. Returns the rows written. */
export function stockSet(db: D1Database, sets: readonly { slug: string; qty: number; was: number }[], iso = new Date().toISOString()): D1PreparedStatement {
  return db.prepare(
    `UPDATE stock SET qty = j.qty, updated_at = ?2
       FROM (SELECT ${json('slug')} AS slug, ${json('qty')} AS qty, ${json('was')} AS was FROM json_each(?1)) AS j
      WHERE stock.slug = j.slug AND stock.qty = j.was
      RETURNING slug`,
  ).bind(JSON.stringify(sets), iso);
}

/** The variants whose title or SKU holds every word of `q`. */
export function filterVariants<T extends Pick<Variant, 'title' | 'sku'>>(variants: readonly T[], q: string): T[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...variants];
  return variants.filter((v) => { const text = `${v.title} ${v.sku}`.toLowerCase(); return words.every((w) => text.includes(w)); });
}

/** A SKU from a pattern: {1} {2} {3} are the variant's option values, {n} its number in the product. */
export function skuFrom(pattern: string, options: readonly string[], n: number): string {
  return pattern
    .replace(/\{([123])\}/g, (_, i) => (options[Number(i) - 1] ?? '').toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ''))
    .replace(/\{n\}/g, String(n).padStart(3, '0'))
    .slice(0, 60);
}

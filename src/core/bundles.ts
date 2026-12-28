// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Product bundles (migrations/0070): a product with its own price, made of set quantities of other products or
 * variants. It has no stock of its own: what is available is what its items allow, and selling one reserves them
 * (core/stock.ts). An order records the items as they were (order_line_components).
 *
 * Kept small on purpose: no choosing of items, no bundle inside a bundle, and no digital, gift card, pay what you
 * want, pre-order or subscription items. catalog.ts imports this module, so it must not import catalog.ts.
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { htmlCacheBump } from './htmlCacheVersion.ts';
import { clearLevels } from './locations.ts';
import { needsAddons } from './addons.ts';
import { onSaleSql } from './schedule.ts';

export const MAX_BUNDLE_ITEMS = 20;
export const MAX_BUNDLE_ITEM_QTY = 100;

/** One item of a bundle, per unit of the bundle. `name` is in the shop's default language, with the variant title. */
export type BundleItem = { key: string; quantity: number; name: string };
export type Bundle = {
  items: BundleItem[];
  /** False while an item is not active, removed or no longer fit for a bundle: the bundle then can't be sold. */
  sellable: boolean;
  /** The items' weights together, for a bundle with no weight of its own; null when none is weighed. */
  weightG: number | null;
};
/** An item as an order line recorded it (order_line_components). */
export type Component = { slug: string; quantity: number; name: string };

const productOf = (col: string) => `substr(${col}, 1, instr(${col} || ':', ':') - 1)`;

/** SQL over bundle_items `b` left-joined to its item's products row `p`: the item can be sold in a bundle now. */
const ITEM_OK_SQL = `(p.slug IS NOT NULL AND ${onSaleSql('p')} AND p.kind <> 'digital' AND p.pwyw = 0 AND p.preorder_note = ''
  AND CASE WHEN instr(b.slug, ':') > 0
    THEN EXISTS (SELECT 1 FROM product_variants x WHERE x.product_slug = p.slug AND x.id = substr(b.slug, instr(b.slug, ':') + 1))
    ELSE NOT EXISTS (SELECT 1 FROM product_variants x WHERE x.product_slug = p.slug) END)`;

/** How many of each bundle its items allow right now. */
export const BUNDLE_STOCK_SQL = `SELECT b.bundle_slug AS slug,
    MIN(CASE WHEN ${ITEM_OK_SQL} THEN MAX(0, COALESCE(s.qty, 0)) / b.quantity ELSE 0 END) AS qty
  FROM bundle_items b
  LEFT JOIN products p ON p.slug = ${productOf('b.slug')}
  LEFT JOIN stock s ON s.slug = b.slug
  GROUP BY b.bundle_slug`;

/** What one location holds, by stock key, whether or not it sells online. A bundle's figure is what its items there allow. */
export async function readStockAt(db: D1Database, locationId: number): Promise<Record<string, number>> {
  const [own, bundles] = await db.batch<{ slug: string; qty: number }>([
    db.prepare('SELECT slug, qty FROM stock_levels WHERE location_id = ?1').bind(locationId),
    db.prepare(`SELECT b.bundle_slug AS slug, MIN(CASE WHEN ${ITEM_OK_SQL} THEN COALESCE(s.qty, 0) / b.quantity ELSE 0 END) AS qty
      FROM bundle_items b LEFT JOIN products p ON p.slug = ${productOf('b.slug')}
      LEFT JOIN stock_levels s ON s.slug = b.slug AND s.location_id = ?1 GROUP BY b.bundle_slug`).bind(locationId),
  ]);
  return Object.fromEntries([...own.results, ...bundles.results].map((r) => [r.slug, r.qty]));
}

/**
 * What an order (already written) can take now on top of what it holds, by stock key: only what can ship to its buyer
 * (order_sources). Null in a shop without locations, where that is simply the stock. A bundle's figure is what its items allow.
 */
export async function readStockFor(db: D1Database, orderId: string): Promise<Record<string, number> | null> {
  if (!(await db.prepare('SELECT 1 AS x FROM stock_locations LIMIT 1').first())) return null;
  const mine = 'SELECT slug, SUM(qty) AS qty FROM order_sources WHERE order_id = ?1 GROUP BY slug';
  const [own, bundles] = await db.batch<{ slug: string; qty: number }>([
    db.prepare(mine).bind(orderId),
    db.prepare(`SELECT b.bundle_slug AS slug, MIN(CASE WHEN ${ITEM_OK_SQL} THEN COALESCE(s.qty, 0) / b.quantity ELSE 0 END) AS qty
      FROM bundle_items b LEFT JOIN products p ON p.slug = ${productOf('b.slug')}
      LEFT JOIN (${mine}) s ON s.slug = b.slug GROUP BY b.bundle_slug`).bind(orderId),
  ]);
  return Object.fromEntries([...own.results, ...bundles.results].map((r) => [r.slug, r.qty]));
}

/** The bundles among these product slugs (all of them when left out), by slug. */
export async function loadBundles(db: D1Database, slugs?: readonly string[]): Promise<Map<string, Bundle>> {
  const sql = `SELECT b.bundle_slug, b.slug, b.quantity, p.name, p.weight_g, v.option1, v.option2, v.option3, ${ITEM_OK_SQL} AS ok
      FROM bundle_items b
      LEFT JOIN products p ON p.slug = ${productOf('b.slug')}
      LEFT JOIN product_variants v ON instr(b.slug, ':') > 0 AND v.product_slug = p.slug AND v.id = substr(b.slug, instr(b.slug, ':') + 1)
      ${slugs ? 'WHERE b.bundle_slug IN (SELECT value FROM json_each(?1))' : ''}
      ORDER BY b.bundle_slug, b.position, b.slug`;
  const stmt = slugs ? db.prepare(sql).bind(JSON.stringify(slugs)) : db.prepare(sql);
  const { results } = await stmt.all<{ bundle_slug: string; slug: string; quantity: number; name: string | null; weight_g: number | null; option1: string | null; option2: string | null; option3: string | null; ok: number }>();
  const out = new Map<string, Bundle>();
  for (const r of results ?? []) {
    const b = out.get(r.bundle_slug) ?? { items: [], sellable: true, weightG: null };
    const variant = [r.option1, r.option2, r.option3].filter(Boolean).join(' / ');
    b.items.push({ key: r.slug, quantity: r.quantity, name: `${r.name ?? r.slug}${variant ? ` — ${variant}` : ''}` });
    if (!r.ok) b.sellable = false;
    if (r.weight_g !== null) b.weightG = (b.weightG ?? 0) + r.weight_g * r.quantity;
    out.set(r.bundle_slug, b);
  }
  return out;
}

/** The stock one order line takes: its recorded items times its quantity, or the line itself. */
export function lineStock(line: { slug: string; quantity: number; components?: readonly Component[] }): { slug: string; quantity: number }[] {
  return line.components?.length
    ? line.components.map((c) => ({ slug: c.slug, quantity: c.quantity * line.quantity }))
    : [{ slug: line.slug, quantity: line.quantity }];
}

/** Records a bundle line's items. Nothing for a line without items. */
export function componentStatements(db: D1Database, orderId: string, lineSlug: string, components: readonly Component[]): D1PreparedStatement[] {
  if (!components.length) return [];
  return [db.prepare(
    `INSERT INTO order_line_components (order_id, line_slug, slug, quantity, name, position)
     SELECT ?1, ?2, json_extract(value, '$.slug'), json_extract(value, '$.quantity'), json_extract(value, '$.name'), key FROM json_each(?3)`,
  ).bind(orderId, lineSlug, JSON.stringify(components))];
}

/** Whether two lists hold the same items in the same quantities. */
export function sameItems(a: readonly Component[], b: readonly Component[]): boolean {
  const key = (list: readonly Component[]) => list.map((c) => `${c.slug}*${c.quantity}`).sort().join(',');
  return key(a) === key(b);
}

/**
 * Aborts the batch (bundle_guard) unless the bundle still holds exactly these items. Whether each item is still fit to
 * be sold is asked when the lines are priced, not again here: stock is what the batch itself protects.
 */
export function bundleGuard(db: D1Database, bundleSlug: string, components: readonly Component[]): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO bundle_guard (sentinel) SELECT 1 WHERE
       (SELECT COUNT(*) FROM bundle_items WHERE bundle_slug = ?1) <> json_array_length(?2)
       OR EXISTS (SELECT 1 FROM json_each(?2) j WHERE NOT EXISTS (
         SELECT 1 FROM bundle_items b WHERE b.bundle_slug = ?1 AND b.slug = json_extract(j.value, '$.slug') AND b.quantity = json_extract(j.value, '$.quantity')))`,
  ).bind(bundleSlug, JSON.stringify(components));
}

/** An order's recorded items, by line. */
export async function orderComponents(db: D1Database, orderId: string): Promise<Map<string, Component[]>> {
  const { results } = await db.prepare('SELECT line_slug, slug, quantity, name FROM order_line_components WHERE order_id = ?1 ORDER BY line_slug, position, slug')
    .bind(orderId).all<Component & { line_slug: string }>();
  const out = new Map<string, Component[]>();
  for (const { line_slug, ...c } of results ?? []) out.set(line_slug, [...(out.get(line_slug) ?? []), c]);
  return out;
}

/** The bundles that contain this product or one of its variants. */
export async function bundlesUsing(db: D1Database, productSlug: string): Promise<{ slug: string; name: string; key: string }[]> {
  const { results } = await db.prepare(
    `SELECT b.bundle_slug AS slug, p.name, b.slug AS key FROM bundle_items b JOIN products p ON p.slug = b.bundle_slug
      WHERE ${productOf('b.slug')} = ?1 ORDER BY b.bundle_slug`,
  ).bind(productSlug).all<{ slug: string; name: string; key: string }>();
  return results ?? [];
}

export const bundleNames = (list: readonly { name: string }[]) => [...new Set(list.map((b) => `“${b.name}”`))].join(', ');

type ItemRow = { slug: string; name: string; status: string; kind: string; pwyw: number; preorder_note: string; addons: string; variants: number; hasVariant: number; bundle: number };

/**
 * Sets what a product contains (an empty list: it is an ordinary product again). A product that becomes a bundle
 * gives up its own stock count, so nothing can still be sold from it. Staff text on refusal.
 */
export async function saveBundle(db: D1Database, slug: string, input: readonly { key: string; quantity: number }[]): Promise<{ ok: true; droppedStock: number } | { ok: false; error: string }> {
  const fail = (error: string) => ({ ok: false as const, error });
  const clear = db.prepare('DELETE FROM bundle_items WHERE bundle_slug = ?1').bind(slug);
  const touch = db.prepare('UPDATE products SET updated_at = ?2 WHERE slug = ?1').bind(slug, Date.now());
  if (!input.length) {
    await db.batch([clear, touch, htmlCacheBump(db)]);
    return { ok: true, droppedStock: 0 };
  }
  const p = await db.prepare(
    `SELECT kind, pwyw, options,
       (SELECT COUNT(*) FROM product_variants WHERE product_slug = ?1) AS variants,
       (SELECT COUNT(*) FROM subscription_plans WHERE product_slug = ?1 AND active = 1)
         + (SELECT COUNT(*) FROM subscriptions s JOIN subscription_plans sp ON sp.id = s.plan_id WHERE sp.product_slug = ?1 AND s.status IN ('active','paused','pending')) AS plans
       FROM products WHERE slug = ?1`,
  ).bind(slug).first<{ kind: string; pwyw: number; options: string; variants: number; plans: number }>();
  if (!p) return fail('No such product.');
  if (p.variants || (p.options && p.options !== '[]')) return fail('A bundle can’t have options or variants. Remove them first.');
  if (p.kind === 'digital') return fail('A digital product or gift card can’t be a bundle.');
  if (p.pwyw) return fail('A pay-what-you-want product can’t be a bundle: a bundle has one fixed price.');
  if (p.plans) return fail('A bundle can’t be sold as a subscription. Remove the subscription plans first (current subscribers must cancel or finish).');
  const within = await bundlesUsing(db, slug);
  if (within.length) return fail(`This product is part of ${bundleNames(within)}, and a bundle can’t contain a bundle.`);

  const wanted = new Map<string, number>();
  for (const i of input) wanted.set(i.key, (wanted.get(i.key) ?? 0) + i.quantity);
  if (wanted.size > MAX_BUNDLE_ITEMS) return fail(`A bundle holds at most ${MAX_BUNDLE_ITEMS} different items.`);
  for (const [key, quantity] of wanted) {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_BUNDLE_ITEM_QTY) return fail(`Each quantity is a whole number from 1 to ${MAX_BUNDLE_ITEM_QTY}.`);
    const [itemSlug, variantId] = key.split(':');
    if (itemSlug === slug) return fail('A bundle can’t contain itself.');
    const i = await db.prepare(
      `SELECT slug, name, status, kind, pwyw, preorder_note, addons,
         (SELECT COUNT(*) FROM product_variants WHERE product_slug = ?1) AS variants,
         (SELECT COUNT(*) FROM product_variants WHERE product_slug = ?1 AND id = ?2) AS hasVariant,
         (SELECT COUNT(*) FROM bundle_items WHERE bundle_slug = ?1) AS bundle
         FROM products WHERE slug = ?1`,
    ).bind(itemSlug, variantId ?? '').first<ItemRow>();
    if (!i || (variantId !== undefined ? !i.hasVariant : i.variants > 0)) return fail(`Unknown item: ${key}.`);
    if (i.bundle) return fail(`${i.name} is a bundle, and a bundle can’t contain a bundle.`);
    // The bundle's public page names its items, so an unpublished product can't be one.
    if (i.status !== 'active') return fail(`${i.name} is ${i.status === 'draft' ? 'a draft' : 'archived'}, so it can’t be in a bundle. Make it active first.`);
    if (i.kind === 'digital') return fail(`${i.name} is digital or a gift card, so it can’t be in a bundle.`);
    if (i.pwyw) return fail(`${i.name} is pay what you want, so it can’t be in a bundle.`);
    if (needsAddons({ addonsRaw: i.addons })) return fail(`${i.name} has an add-on the buyer has to fill in, which nobody can do inside a bundle. Make it optional, or put it on the bundle instead.`);
    if (i.preorder_note) return fail(`${i.name} is a pre-order, so it can’t be in a bundle. Put the pre-order note on the bundle instead.`);
  }

  const own = await db.prepare('SELECT qty FROM stock WHERE slug = ?1').bind(slug).first<{ qty: number }>();
  try {
    await db.batch([
      clear,
      ...[...wanted].map(([key, quantity], position) =>
        db.prepare('INSERT INTO bundle_items (bundle_slug, slug, quantity, position) VALUES (?1, ?2, ?3, ?4)').bind(slug, key, quantity, position)),
      db.prepare('UPDATE stock SET qty = 0, updated_at = ?2 WHERE slug = ?1').bind(slug, new Date().toISOString()),
      clearLevels(db, slug),
      touch,
      htmlCacheBump(db),
    ]);
  } catch (e) {
    const m = String(e instanceof Error ? e.message : e);
    if (m.includes('bundle_nested')) return fail('A bundle can’t contain a bundle.');
    if (m.includes('FOREIGN KEY')) return fail('One of the items changed meanwhile. Reload the page and try again.');
    throw e;
  }
  return { ok: true, droppedStock: own?.qty ?? 0 };
}

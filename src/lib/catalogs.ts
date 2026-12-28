// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Catalogs in the database: loading one for a company's buyers (core/catalogView.ts), and what the admin saves. */
import { loadProducts, splitKey, type Product } from '../core/catalog';
import { outsideCatalog, withCatalog, type CatalogItem, type CatalogView } from '../core/catalogView';
import { collectionProducts, loadCollections } from '../core/collections';
import type { Target } from '../core/discounts';
import { readAllStock } from '../core/stock';

export type Catalog = { id: number; title: string; targets: Target; percent: number; minOrderCents: number; allowDiscounts: boolean };
type Row = { id: number; title: string; targets: string; percent: number; min_order_cents: number; allow_discounts: number };
type ItemRow = { item_key: string; price: number | null; unit: 'fiat' | 'btc' | null; min_qty: number | null; qty_step: number | null; max_qty: number | null };

export const MAX_CATALOGS = 100;

export function rowToCatalog(r: Row): Catalog {
  let t: Partial<Target> | null = null;
  try { t = JSON.parse(r.targets); } catch { /* below */ }
  return {
    id: r.id, title: r.title, percent: r.percent, minOrderCents: r.min_order_cents, allowDiscounts: r.allow_discounts === 1,
    // Unreadable targets match nothing, never everything.
    targets: t && (t.kind === 'all' || t.kind === 'products' || t.kind === 'collections') ? { kind: t.kind, ids: Array.isArray(t.ids) ? t.ids.map(String) : [] } : { kind: 'products', ids: [] },
  };
}

export const listCatalogs = async (db: D1Database): Promise<(Catalog & { companies: number; own: number })[]> =>
  ((await db.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM companies x WHERE x.catalog_id = c.id) AS companies, (SELECT COUNT(*) FROM catalog_items i WHERE i.catalog_id = c.id) AS own FROM catalogs c ORDER BY c.title, c.id`,
  ).all<Row & { companies: number; own: number }>()).results ?? []).map((r) => ({ ...rowToCatalog(r), companies: r.companies, own: r.own }));

export async function getCatalog(db: D1Database, id: number): Promise<Catalog | null> {
  const r = await db.prepare('SELECT * FROM catalogs WHERE id = ?1').bind(id).first<Row>();
  return r ? rowToCatalog(r) : null;
}

export const itemsOf = async (db: D1Database, id: number): Promise<Map<string, CatalogItem>> =>
  new Map(((await db.prepare('SELECT item_key, price, unit, min_qty, qty_step, max_qty FROM catalog_items WHERE catalog_id = ?1').bind(id).all<ItemRow>()).results ?? [])
    .map((r) => [r.item_key, { price: r.price, unit: r.unit, minQty: r.min_qty, qtyStep: r.qty_step, maxQty: r.max_qty }]));

/** The slugs these targets name; null: every product. Draft collections count too, so a range can be for companies without showing in the shop. */
export async function targetSlugs(db: D1Database, targets: Target, products?: Product[]): Promise<ReadonlySet<string> | null> {
  if (targets.kind === 'all') return null;
  if (targets.kind === 'products') return new Set(targets.ids);
  return outsideCatalog(async () => {
    const [all, cols, stock] = await Promise.all([products ?? loadProducts(db), loadCollections(db), readAllStock(db)]);
    return new Set(cols.filter((c) => targets.ids.includes(c.handle)).flatMap((c) => collectionProducts(c, all, stock).map((p) => p.slug)));
  });
}

export async function catalogView(db: D1Database, id: number | null | undefined): Promise<CatalogView | null> {
  if (!id) return null;
  const c = await getCatalog(db, id);
  if (!c) return null;
  const [items, slugs] = await Promise.all([itemsOf(db, id), targetSlugs(db, c.targets)]);
  return { id: c.id, title: c.title, slugs, percent: c.percent, minOrderCents: c.minOrderCents, allowDiscounts: c.allowDiscounts, items };
}

const catalogOf = async (db: D1Database, companyId: string) => (await db.prepare('SELECT catalog_id AS id FROM companies WHERE id = ?1').bind(companyId).first<{ id: number | null }>())?.id;

/** Staff work on an order of this company: its prices, on every product. Without a company or a catalog, nothing changes. */
export async function asStaffFor<T>(db: D1Database, companyId: string | null | undefined, fn: () => T | Promise<T>): Promise<T> {
  const view = companyId ? await catalogView(db, await catalogOf(db, companyId)) : null;
  return view ? withCatalog({ ...view, staff: true }, fn) : fn();
}

/** What this customer would see in the shop, when they are not the one looking (a saved cart in the admin or in an email). */
export async function asCustomer<T>(db: D1Database, customerId: string | null | undefined, fn: () => T | Promise<T>): Promise<T> {
  const r = customerId ? await db.prepare('SELECT c.catalog_id AS id FROM company_members m JOIN companies c ON c.id = m.company_id JOIN cms_customers u ON u.id = m.customer_id WHERE m.customer_id = ?1 AND u.email_verified_at IS NOT NULL').bind(customerId).first<{ id: number | null }>() : null;
  return withCatalog(await catalogView(db, r?.id), fn);
}

export async function saveCatalog(db: D1Database, id: number | null, c: Omit<Catalog, 'id'>, now = Date.now()): Promise<number | null> {
  const binds = [c.title, JSON.stringify(c.targets), c.percent, c.minOrderCents, c.allowDiscounts ? 1 : 0, now];
  if (id) { await db.prepare('UPDATE catalogs SET title = ?1, targets = ?2, percent = ?3, min_order_cents = ?4, allow_discounts = ?5, updated_at = ?6 WHERE id = ?7').bind(...binds, id).run(); return id; }
  const r = await db.prepare(`INSERT INTO catalogs (title, targets, percent, min_order_cents, allow_discounts, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6 WHERE (SELECT COUNT(*) FROM catalogs) < ${MAX_CATALOGS}`).bind(...binds).run();
  return r.meta.changes ? r.meta.last_row_id : null;
}

/** False while a company uses it: its buyers would suddenly see the public shop and its prices. */
export async function deleteCatalog(db: D1Database, id: number): Promise<boolean> {
  return (await db.prepare('DELETE FROM catalogs WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM companies WHERE catalog_id = ?1)').bind(id).run()).meta.changes > 0;
}

/** Writes these items: what is empty is removed, items not named stay as they are. */
export async function saveItems(db: D1Database, id: number, items: ReadonlyMap<string, CatalogItem>): Promise<void> {
  const stmts = [...items].map(([key, i]) => (i.price === null && i.minQty === null && i.qtyStep === null && i.maxQty === null
    ? db.prepare('DELETE FROM catalog_items WHERE catalog_id = ?1 AND item_key = ?2').bind(id, key)
    : db.prepare(
      `INSERT INTO catalog_items (catalog_id, item_key, product_slug, price, unit, min_qty, qty_step, max_qty) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE EXISTS (SELECT 1 FROM products WHERE slug = ?3) AND EXISTS (SELECT 1 FROM catalogs WHERE id = ?1)
       ON CONFLICT (catalog_id, item_key) DO UPDATE SET price = excluded.price, unit = excluded.unit, min_qty = excluded.min_qty, qty_step = excluded.qty_step, max_qty = excluded.max_qty`,
    ).bind(id, key, splitKey(key).slug, i.price, i.price === null ? null : i.unit, i.minQty, i.qtyStep, i.maxQty)));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

export const setCompanyCatalog = (db: D1Database, companyId: string, id: number | null) =>
  db.prepare('UPDATE companies SET catalog_id = ?2 WHERE id = ?1 AND (?2 IS NULL OR EXISTS (SELECT 1 FROM catalogs WHERE id = ?2))').bind(companyId, id).run();


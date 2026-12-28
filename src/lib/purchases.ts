// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Suppliers and purchase orders (migrations/0092, docs/purchasing.md). Receiving goods is one transaction: the units
 * join the stock, each item's cost becomes the average of what was held and what came, waiting backorders are filled,
 * and the order closes when nothing is missing.
 */
import { fillStatement } from '../core/backorders';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import { landedCosts, type PurchaseStatus } from '../core/purchasing';
import { ensureStockRows } from '../core/stock';

export const MAX_LINES = 250;
export const MAX_UNITS = 100_000;
const LIMIT_SUPPLIERS = 500;

// ── Suppliers ───────────────────────────────────────────────────────────
export type Supplier = { id: number; name: string; contact: string; email: string; phone: string; address: string; note: string; currency: string; archived: boolean };
export type SupplierInput = Omit<Supplier, 'id' | 'archived'>;
type SupplierRow = Omit<Supplier, 'archived'> & { archived: number };
const toSupplier = (r: SupplierRow): Supplier => ({ ...r, archived: !!r.archived });
const SUPPLIER = 'SELECT id, name, contact, email, phone, address, note, currency, archived FROM suppliers';

export async function listSuppliers(db: D1Database): Promise<(Supplier & { open: number; orders: number })[]> {
  const { results } = await db.prepare(`${SUPPLIER.replace(' FROM', `, (SELECT COUNT(*) FROM purchase_orders p WHERE p.supplier_id = suppliers.id) AS orders,
    (SELECT COUNT(*) FROM purchase_orders p WHERE p.supplier_id = suppliers.id AND p.status IN ('draft', 'ordered')) AS open FROM`)} ORDER BY archived, name COLLATE NOCASE, id`).all<SupplierRow & { open: number; orders: number }>();
  return results.map((r) => ({ ...toSupplier(r), open: r.open, orders: r.orders }));
}
export async function getSupplier(db: D1Database, id: number): Promise<Supplier | null> {
  const r = await db.prepare(`${SUPPLIER} WHERE id = ?1`).bind(id).first<SupplierRow>();
  return r ? toSupplier(r) : null;
}
/** Returns its id, or null when the shop has as many as it can. */
export async function saveSupplier(db: D1Database, id: number | null, s: SupplierInput): Promise<number | null> {
  const v = [s.name, s.contact, s.email, s.phone, s.address, s.note, s.currency];
  if (id) { await db.prepare('UPDATE suppliers SET name = ?1, contact = ?2, email = ?3, phone = ?4, address = ?5, note = ?6, currency = ?7 WHERE id = ?8').bind(...v, id).run(); return id; }
  const r = await db.prepare(`INSERT INTO suppliers (name, contact, email, phone, address, note, currency, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE (SELECT COUNT(*) FROM suppliers) < ${LIMIT_SUPPLIERS} RETURNING id`).bind(...v, Date.now()).first<{ id: number }>();
  return r?.id ?? null;
}
export const archiveSupplier = (db: D1Database, id: number, archived: boolean) => db.prepare('UPDATE suppliers SET archived = ?2 WHERE id = ?1').bind(id, archived ? 1 : 0).run();
/** Only one that nothing was ever bought from: orders keep theirs. */
export const deleteSupplier = async (db: D1Database, id: number): Promise<boolean> =>
  !!(await db.prepare('DELETE FROM suppliers WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM purchase_orders WHERE supplier_id = ?1) RETURNING id').bind(id).first());

// ── Purchase orders ─────────────────────────────────────────────────────
export type Purchase = {
  id: number; supplier_id: number; supplier: string; status: PurchaseStatus; location_id: number | null; currency: string; rate: number | null;
  reference: string; deliver_to: string; message: string; note: string; tracking: string; expected_on: string | null;
  freight_cents: number; other_cents: number; created_at: number; ordered_at: number | null; emailed_at: number | null; closed_at: number | null;
};
export type PurchaseLine = { slug: string; title: string; supplier_sku: string; qty: number; unit_cents: number | null; received: number };
export type Receipt = { id: number; at: number; by: string; note: string; lines: { slug: string; title: string; qty: number; cost_cents: number | null }[] };
export type PurchaseDetails = Pick<Purchase, 'location_id' | 'rate' | 'reference' | 'deliver_to' | 'message' | 'note' | 'tracking' | 'expected_on' | 'freight_cents' | 'other_cents'>;

const PO = 'SELECT p.*, s.name AS supplier FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id';
export const getPurchase = (db: D1Database, id: number) => db.prepare(`${PO} WHERE p.id = ?1`).bind(id).first<Purchase>();
export const linesOf = async (db: D1Database, id: number): Promise<PurchaseLine[]> =>
  (await db.prepare('SELECT slug, title, supplier_sku, qty, unit_cents, received FROM purchase_lines WHERE po_id = ?1 ORDER BY position, title, slug').bind(id).all<PurchaseLine>()).results;

export async function receiptsOf(db: D1Database, id: number): Promise<Receipt[]> {
  const [heads, lines] = await db.batch<any>([
    db.prepare('SELECT id, at, by, note FROM purchase_receipts WHERE po_id = ?1 ORDER BY id DESC').bind(id),
    db.prepare(`SELECT x.receipt_id, x.slug, x.qty, x.cost_cents, COALESCE(l.title, x.slug) AS title FROM purchase_receipt_lines x JOIN purchase_receipts r ON r.id = x.receipt_id
      LEFT JOIN purchase_lines l ON l.po_id = r.po_id AND l.slug = x.slug WHERE r.po_id = ?1 ORDER BY l.position, title`).bind(id),
  ]);
  return heads.results.map((h: Receipt) => ({ ...h, lines: lines.results.filter((l: { receipt_id: number }) => l.receipt_id === h.id) }));
}

export type PurchaseRow = Purchase & { qty: number; received: number; goods: number };
export type PurchaseFilter = { status?: 'open' | 'draft' | 'closed'; supplier?: number };
export async function listPurchases(db: D1Database, f: PurchaseFilter, page: number, size: number): Promise<{ rows: PurchaseRow[]; more: boolean }> {
  const status = f.status === 'open' ? "p.status = 'ordered'" : f.status === 'draft' ? "p.status = 'draft'" : f.status === 'closed' ? "p.status IN ('closed', 'cancelled')" : '1';
  const { results } = await db.prepare(`SELECT x.*, COALESCE(SUM(l.qty), 0) AS qty, COALESCE(SUM(MIN(l.received, l.qty)), 0) AS received, COALESCE(SUM(l.qty * l.unit_cents), 0) AS goods
      FROM (${PO} WHERE ${status} AND (?1 = 0 OR p.supplier_id = ?1) ORDER BY p.id DESC LIMIT ?2 OFFSET ?3) x LEFT JOIN purchase_lines l ON l.po_id = x.id GROUP BY x.id ORDER BY x.id DESC`)
    .bind(f.supplier ?? 0, size + 1, (page - 1) * size).all<PurchaseRow>();
  return { rows: results.slice(0, size), more: results.length > size };
}

/** A new draft. The delivery address is the one of the last order: a shop rarely moves. */
export async function createPurchase(db: D1Database, v: { supplierId: number; locationId: number | null; currency: string; rate: number | null }): Promise<number> {
  const r = await db.prepare(`INSERT INTO purchase_orders (supplier_id, location_id, currency, rate, deliver_to, created_at)
    VALUES (?1, ?2, ?3, ?4, COALESCE((SELECT deliver_to FROM purchase_orders WHERE deliver_to <> '' AND location_id IS ?2 ORDER BY id DESC LIMIT 1), ''), ?5) RETURNING id`)
    .bind(v.supplierId, v.locationId, v.currency, v.rate, Date.now()).first<{ id: number }>();
  return r!.id;
}

const OPEN = "status IN ('draft', 'ordered')";
/** False: the order is closed. */
export const savePurchase = async (db: D1Database, id: number, d: PurchaseDetails): Promise<boolean> => !!(await db.prepare(
  `UPDATE purchase_orders SET location_id = ?2, rate = ?3, reference = ?4, deliver_to = ?5, message = ?6, note = ?7, tracking = ?8, expected_on = ?9, freight_cents = ?10, other_cents = ?11 WHERE id = ?1 AND ${OPEN} RETURNING id`,
).bind(id, d.location_id, d.rate, d.reference, d.deliver_to, d.message, d.note, d.tracking, d.expected_on, d.freight_cents, d.other_cents).first());

/** What was last ordered from a supplier, by item: the quantity, and the price if it was in this currency. */
export async function lastBought(db: D1Database, supplierId: number, currency: string): Promise<Map<string, { qty: number; unitCents: number | null; sku: string }>> {
  const { results } = await db.prepare(
    `SELECT l.slug, l.qty, l.supplier_sku AS sku, CASE WHEN p.currency = ?2 THEN l.unit_cents END AS unitCents FROM purchase_lines l JOIN purchase_orders p ON p.id = l.po_id
      WHERE p.supplier_id = ?1 AND p.status <> 'cancelled' ORDER BY p.id`,
  ).bind(supplierId, currency).all<{ slug: string; qty: number; unitCents: number | null; sku: string }>();
  return new Map(results.map((r) => [r.slug, r]));
}

/** Adds items that are not on it yet. Returns how many joined. */
export async function addLines(db: D1Database, id: number, items: readonly { slug: string; title: string; qty: number; unitCents: number | null; sku: string }[]): Promise<number> {
  const { results } = await db.prepare(
    `INSERT INTO purchase_lines (po_id, slug, title, supplier_sku, qty, unit_cents, position)
     SELECT ?1, json_extract(value, '$.slug'), json_extract(value, '$.title'), json_extract(value, '$.sku'), json_extract(value, '$.qty'), json_extract(value, '$.unitCents'),
            key + (SELECT COALESCE(MAX(position), 0) + 1 FROM purchase_lines WHERE po_id = ?1)
       FROM json_each(?2) WHERE EXISTS (SELECT 1 FROM purchase_orders WHERE id = ?1 AND ${OPEN})
        AND key < ${MAX_LINES} - (SELECT COUNT(*) FROM purchase_lines WHERE po_id = ?1)
     ON CONFLICT DO NOTHING RETURNING slug`,
  ).bind(id, JSON.stringify(items)).all();
  return results.length;
}

export type LineEdit = { slug: string; /** 0 takes the line off. */ qty: number; unitCents: number | null; sku: string };
/** Never below what already arrived; a line that got some stays. False: the order is closed. */
export async function saveLines(db: D1Database, id: number, edits: readonly LineEdit[]): Promise<boolean> {
  const j = JSON.stringify(edits), open = `EXISTS (SELECT 1 FROM purchase_orders WHERE id = ?1 AND ${OPEN})`;
  const res = await db.batch([
    db.prepare(`SELECT 1 WHERE ${open} AND json_valid(?2)`).bind(id, j),
    db.prepare(`DELETE FROM purchase_lines WHERE po_id = ?1 AND received = 0 AND ${open} AND slug IN (SELECT json_extract(value, '$.slug') FROM json_each(?2) WHERE json_extract(value, '$.qty') = 0)`).bind(id, j),
    db.prepare(`UPDATE purchase_lines SET qty = MAX(1, received, e.qty), unit_cents = e.unit, supplier_sku = e.sku
        FROM (SELECT json_extract(value, '$.slug') AS slug, json_extract(value, '$.qty') AS qty, json_extract(value, '$.unitCents') AS unit, json_extract(value, '$.sku') AS sku FROM json_each(?2)) AS e
       WHERE purchase_lines.po_id = ?1 AND purchase_lines.slug = e.slug AND ${open}`).bind(id, j),
  ]);
  return res[0].results.length > 0;
}

/** draft → ordered. False when it is no draft, has no items or no exchange rate. */
export const markOrdered = async (db: D1Database, id: number): Promise<boolean> => !!(await db.prepare(
  "UPDATE purchase_orders SET status = 'ordered', ordered_at = ?2 WHERE id = ?1 AND status = 'draft' AND rate IS NOT NULL AND EXISTS (SELECT 1 FROM purchase_lines WHERE po_id = ?1) RETURNING id").bind(id, Date.now()).first());
/**
 * Takes the turn to email an order to its supplier, before it is sent: two taps send one. So the shop's mail sender can't be
 * used to flood an address either: one order once in 10 minutes, and 30 orders an hour. False: not now.
 */
export const claimEmail = async (db: D1Database, id: number, now = Date.now()): Promise<boolean> => !!(await db.prepare(
  `UPDATE purchase_orders SET emailed_at = ?2 WHERE id = ?1 AND (emailed_at IS NULL OR emailed_at <= ?3)
     AND (SELECT COUNT(*) FROM purchase_orders WHERE emailed_at > ?4) < 30 RETURNING id`).bind(id, now, now - 600_000, now - 3_600_000).first());
/** It could not be sent: the turn is given back. */
export const releaseEmail = (db: D1Database, id: number, claimed: number, before: number | null) => db.prepare('UPDATE purchase_orders SET emailed_at = ?3 WHERE id = ?1 AND emailed_at = ?2').bind(id, claimed, before).run();
/** Nothing more comes. An order that never got anything is cancelled instead. */
export const closePurchase = async (db: D1Database, id: number): Promise<PurchaseStatus | null> => (await db.prepare(
  `UPDATE purchase_orders SET status = CASE WHEN EXISTS (SELECT 1 FROM purchase_receipts WHERE po_id = ?1) THEN 'closed' ELSE 'cancelled' END, closed_at = ?2 WHERE id = ?1 AND status = 'ordered' RETURNING status`,
).bind(id, Date.now()).first<{ status: PurchaseStatus }>())?.status ?? null;
export const reopenPurchase = async (db: D1Database, id: number): Promise<boolean> => !!(await db.prepare(
  "UPDATE purchase_orders SET status = 'ordered', closed_at = NULL WHERE id = ?1 AND status IN ('closed', 'cancelled') RETURNING id").bind(id).first());
export const deleteDraft = async (db: D1Database, id: number): Promise<boolean> => {
  const [, r] = await db.batch([
    db.prepare("DELETE FROM purchase_lines WHERE po_id = ?1 AND EXISTS (SELECT 1 FROM purchase_orders WHERE id = ?1 AND status = 'draft')").bind(id),
    db.prepare("DELETE FROM purchase_orders WHERE id = ?1 AND status = 'draft' RETURNING id").bind(id),
  ]);
  return !!r.results.length;
};

/** Units ordered and not here yet, by item. */
export async function incoming(db: D1Database): Promise<Map<string, number>> {
  const { results } = await db.prepare("SELECT l.slug, SUM(MAX(0, l.qty - l.received)) AS n FROM purchase_lines l JOIN purchase_orders p ON p.id = l.po_id WHERE p.status = 'ordered' GROUP BY l.slug HAVING n > 0").all<{ slug: string; n: number }>();
  return new Map(results.map((r) => [r.slug, r.n]));
}

/** `was` averaged with what came (core/purchasing.ts averageCost), `held` being the units from before. */
const AVERAGE = (was: string) => `CASE WHEN ${was} IS NULL OR j.held <= 0 THEN j.cost ELSE CAST(ROUND((j.held * ${was} + j.qty * j.cost) * 1.0 / (j.held + j.qty)) AS INTEGER) END`;

export type Received = { ok: true; units: number; filled: number; closed: boolean } | { ok: false; error: string };
/**
 * Takes in what arrived: `counts` by item. `known` are the items the shop still has. `locationId` is where they are now
 * (null in a shop without locations). The same `token` counts once.
 */
export async function receive(db: D1Database, po: Purchase, input: { token: string; counts: ReadonlyMap<string, number>; locationId: number | null; by: string; note: string; known: ReadonlySet<string> }): Promise<Received> {
  const lines = await linesOf(db, po.id);
  const came = lines.filter((l) => (input.counts.get(l.slug) ?? 0) > 0);
  if (!came.length) return { ok: false, error: 'Enter how many units arrived.' };
  const gone = came.find((l) => !input.known.has(l.slug));
  if (gone) return { ok: false, error: `${gone.title} is not in the shop any more, so it can’t be received. Nothing was saved.` };
  if (po.rate === null) return { ok: false, error: `Enter the exchange rate for ${po.currency} on the order first.` };
  const cost = landedCosts(lines.map((l) => ({ slug: l.slug, qty: l.qty, unitCents: l.unit_cents })), { rate: po.rate, freightCents: po.freight_cents, otherCents: po.other_cents });
  const rows = JSON.stringify(came.map((l) => ({ slug: l.slug, qty: input.counts.get(l.slug)!, cost: cost.get(l.slug) ?? null })));
  const J = "(SELECT json_extract(value, '$.slug') AS slug, json_extract(value, '$.qty') AS qty, json_extract(value, '$.cost') AS cost FROM json_each(?1))";
  const HELD = `(SELECT x.*, COALESCE((SELECT units FROM units_held WHERE slug = x.slug), 0) AS held FROM ${J} x WHERE x.cost IS NOT NULL)`;
  const now = Date.now();
  await ensureStockRows(db);
  try {
    const res = await db.batch<any>([
      // The costs above come from what was read before this transaction: when the order changed since, nothing happens.
      db.prepare(`INSERT INTO purchase_receipts (po_id, token, at, by, note) SELECT (SELECT id FROM purchase_orders WHERE id = ?1 AND rate = ?6 AND freight_cents = ?7 AND other_cents = ?8
           AND (SELECT json_group_array(json_array(slug, qty, unit_cents)) FROM (SELECT slug, qty, unit_cents FROM purchase_lines WHERE po_id = ?1 ORDER BY slug)) = ?9), ?2, ?3, ?4, ?5`)
        .bind(po.id, input.token, now, input.by, input.note, po.rate, po.freight_cents, po.other_cents, JSON.stringify([...lines].sort((a, b) => (a.slug < b.slug ? -1 : 1)).map((l) => [l.slug, l.qty, l.unit_cents]))),
      db.prepare(`INSERT INTO purchase_receipt_lines (receipt_id, slug, qty, cost_cents) SELECT (SELECT id FROM purchase_receipts WHERE token = ?2), slug, qty, cost FROM ${J}`).bind(rows, input.token),
      db.prepare(`UPDATE purchase_lines SET received = received + j.qty FROM ${J} AS j WHERE purchase_lines.po_id = ?2 AND purchase_lines.slug = j.slug`).bind(rows, po.id),
      // The cost first: it is averaged with the units held before these join them.
      db.prepare(`UPDATE products SET cost_cents = ${AVERAGE('products.cost_cents')}, updated_at = ?2 FROM ${HELD} AS j WHERE products.slug = j.slug`).bind(rows, now),
      db.prepare(`UPDATE product_variants SET cost_cents = ${AVERAGE('COALESCE(product_variants.cost_cents, (SELECT p.cost_cents FROM products p WHERE p.slug = product_variants.product_slug))')}
          FROM ${HELD} AS j WHERE product_variants.product_slug = substr(j.slug, 1, instr(j.slug || ':', ':') - 1) AND product_variants.id = substr(j.slug, instr(j.slug || ':', ':') + 1)`).bind(rows),
      input.locationId === null
        ? db.prepare(`UPDATE stock SET qty = stock.qty + j.qty, updated_at = ?2 FROM ${J} AS j WHERE stock.slug = j.slug`).bind(rows, new Date(now).toISOString())
        : db.prepare(`INSERT INTO stock_moves (slug, location_id, units) SELECT slug, ?2, qty FROM ${J}`).bind(rows, input.locationId),
      htmlCacheBump(db),
      fillStatement(db, now),
      db.prepare("UPDATE purchase_orders SET status = 'closed', closed_at = ?2 WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM purchase_lines WHERE po_id = ?1 AND received < qty) RETURNING id").bind(po.id, now),
    ]);
    return { ok: true, units: came.reduce((n, l) => n + input.counts.get(l.slug)!, 0), filled: (res[7].results as { quantity: number }[]).reduce((n, r) => n + r.quantity, 0), closed: !!res[8].results.length };
  } catch (e) {
    const m = String(e instanceof Error ? e.message : e);
    if (m.includes('purchase_not_open')) return { ok: false, error: 'This order was just changed, or isn’t waiting for goods. Nothing was saved: check it and try again.' };
    if (m.includes('purchase_receipts.token')) return { ok: false, error: 'These goods were already received: the form was sent twice.' };
    throw e;
  }
}

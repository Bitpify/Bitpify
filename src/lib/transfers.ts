// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Transfers between two stock locations (migrations/0093, docs/purchasing.md). The database moves the units in the same
 * statement that records the step, so a unit is always at one location or on the way, never both and never neither. A
 * move that takes no time needs none of this: lib/locations.ts moveStock.
 */
import { fillStatement } from '../core/backorders';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import { ensureStockRows } from '../core/stock';

export const MAX_LINES = 250;
export type TransferStatus = 'draft' | 'sent' | 'closed' | 'cancelled';
export type Transfer = { id: number; from_id: number; to_id: number; status: TransferStatus; tracking: string; expected_on: string | null; note: string; created_at: number; sent_at: number | null; closed_at: number | null; from_name: string; to_name: string };
export type TransferLine = { slug: string; title: string; qty: number; received: number; returned: number; /** Units at the location it leaves. */ there: number };
export type TransferReceipt = { id: number; at: number; by: string; note: string; items: { slug: string; qty: number }[] };

export const transferNumber = (id: number) => `T-${String(id).padStart(4, '0')}`;
export function transferState(status: TransferStatus, l: { qty: number; received: number; returned: number }): { text: string; tone: '' | 'b-ok' | 'b-info' | 'b-warn' | 'b-bad' } {
  if (status === 'draft') return { text: 'Draft', tone: 'b-info' };
  if (status === 'sent') return l.received ? { text: 'Partly received', tone: 'b-warn' } : { text: 'On the way', tone: 'b-warn' };
  if (l.received >= l.qty) return { text: 'Received', tone: 'b-ok' };
  if (status === 'cancelled') return l.received ? { text: 'Received, the rest went back', tone: 'b-ok' } : { text: 'Cancelled', tone: '' };
  return { text: 'Closed, units missing', tone: 'b-bad' };
}

const T = 'SELECT t.*, a.name AS from_name, b.name AS to_name FROM stock_transfers t JOIN stock_locations a ON a.id = t.from_id JOIN stock_locations b ON b.id = t.to_id';
export const getTransfer = (db: D1Database, id: number) => db.prepare(`${T} WHERE t.id = ?1`).bind(id).first<Transfer>();
export const linesOf = async (db: D1Database, t: Pick<Transfer, 'id' | 'from_id'>): Promise<TransferLine[]> => (await db.prepare(
  `SELECT l.slug, l.title, l.qty, l.received, l.returned, COALESCE(v.qty, 0) AS there FROM stock_transfer_lines l LEFT JOIN stock_levels v ON v.slug = l.slug AND v.location_id = ?2 WHERE l.transfer_id = ?1 ORDER BY l.position, l.title, l.slug`,
).bind(t.id, t.from_id).all<TransferLine>()).results;
export const receiptsOf = async (db: D1Database, id: number): Promise<TransferReceipt[]> =>
  (await db.prepare('SELECT id, at, by, note, items FROM stock_transfer_receipts WHERE transfer_id = ?1 ORDER BY id DESC').bind(id).all<Omit<TransferReceipt, 'items'> & { items: string }>()).results.map((r) => ({ ...r, items: JSON.parse(r.items) }));

export type TransferRow = Transfer & { qty: number; received: number; returned: number };
export async function listTransfers(db: D1Database, status: 'draft' | 'sent' | 'closed' | '', page: number, size: number): Promise<{ rows: TransferRow[]; more: boolean }> {
  const { results } = await db.prepare(`SELECT x.*, COALESCE(SUM(l.qty), 0) AS qty, COALESCE(SUM(l.received), 0) AS received, COALESCE(SUM(l.returned), 0) AS returned
      FROM (${T} WHERE ?3 = '' OR t.status = ?3 OR (?3 = 'closed' AND t.status = 'cancelled') ORDER BY t.id DESC LIMIT ?1 OFFSET ?2) x LEFT JOIN stock_transfer_lines l ON l.transfer_id = x.id GROUP BY x.id ORDER BY x.id DESC`).bind(size + 1, (page - 1) * size, status).all<TransferRow>();
  return { rows: results.slice(0, size), more: results.length > size };
}

export const createTransfer = async (db: D1Database, from: number, to: number): Promise<number> =>
  (await db.prepare('INSERT INTO stock_transfers (from_id, to_id, created_at) VALUES (?1, ?2, ?3) RETURNING id').bind(from, to, Date.now()).first<{ id: number }>())!.id;
export const saveDetails = (db: D1Database, id: number, d: Pick<Transfer, 'tracking' | 'expected_on' | 'note'>) =>
  db.prepare('UPDATE stock_transfers SET tracking = ?2, expected_on = ?3, note = ?4 WHERE id = ?1').bind(id, d.tracking, d.expected_on, d.note).run();

const DRAFT = "EXISTS (SELECT 1 FROM stock_transfers WHERE id = ?1 AND status = 'draft')";
/** Adds items to a draft, or changes how many of them. 0 takes one off. Items keep their place. */
export async function saveLines(db: D1Database, id: number, lines: readonly { slug: string; title: string; qty: number }[]): Promise<void> {
  const j = JSON.stringify(lines);
  await db.batch([
    db.prepare(`DELETE FROM stock_transfer_lines WHERE transfer_id = ?1 AND ${DRAFT} AND slug IN (SELECT json_extract(value, '$.slug') FROM json_each(?2) WHERE json_extract(value, '$.qty') = 0)`).bind(id, j),
    db.prepare(`INSERT INTO stock_transfer_lines (transfer_id, slug, title, qty, position)
      SELECT ?1, json_extract(value, '$.slug'), json_extract(value, '$.title'), json_extract(value, '$.qty'), key + (SELECT COALESCE(MAX(position), 0) + 1 FROM stock_transfer_lines WHERE transfer_id = ?1)
        FROM json_each(?2) WHERE json_extract(value, '$.qty') > 0 AND ${DRAFT} AND (key < ${MAX_LINES} - (SELECT COUNT(*) FROM stock_transfer_lines WHERE transfer_id = ?1)
          OR EXISTS (SELECT 1 FROM stock_transfer_lines WHERE transfer_id = ?1 AND slug = json_extract(value, '$.slug')))
      ON CONFLICT (transfer_id, slug) DO UPDATE SET qty = excluded.qty`).bind(id, j),
  ]);
}
export const deleteDraft = async (db: D1Database, id: number): Promise<boolean> => {
  const [, r] = await db.batch([
    db.prepare(`DELETE FROM stock_transfer_lines WHERE transfer_id = ?1 AND ${DRAFT}`).bind(id),
    db.prepare("DELETE FROM stock_transfers WHERE id = ?1 AND status = 'draft' RETURNING id").bind(id),
  ]);
  return !!r.results.length;
};

const failed = (e: unknown) => String(e instanceof Error ? e.message : e);
/** The units leave the first location: all of them, or none. Returns staff text on refusal. */
export async function send(db: D1Database, id: number): Promise<string | null> {
  try {
    const [r] = await db.batch([
      db.prepare("UPDATE stock_transfers SET status = 'sent', sent_at = ?2 WHERE id = ?1 AND status = 'draft' AND EXISTS (SELECT 1 FROM stock_transfer_lines WHERE transfer_id = ?1) RETURNING id").bind(id, Date.now()),
      htmlCacheBump(db),
    ]);
    return r.results.length ? null : 'Only a draft with items can be sent.';
  } catch (e) {
    const slug = /out_of_stock:([a-z0-9-]+(?::[a-f0-9]{8})?)/.exec(failed(e))?.[1];
    if (!slug) throw e;
    const t = await db.prepare('SELECT title FROM stock_transfer_lines WHERE transfer_id = ?1 AND slug = ?2').bind(id, slug).first<{ title: string }>();
    return `There are not that many of ${t?.title ?? slug} at the location any more. Nothing was sent.`;
  }
}

export type Arrived = { ok: true; units: number; filled: number; done: boolean } | { ok: false; error: string };
/** What arrived joins the second location. The same `token` counts once; when nothing is missing, the transfer is closed. */
export async function receive(db: D1Database, id: number, input: { token: string; items: readonly { slug: string; qty: number }[]; by: string; note: string }): Promise<Arrived> {
  if (!input.items.length) return { ok: false, error: 'Enter how many units arrived.' };
  await ensureStockRows(db);
  try {
    const now = Date.now(), res = await db.batch<any>([
      db.prepare('INSERT INTO stock_transfer_receipts (transfer_id, token, at, by, note, items) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, input.token, now, input.by, input.note, JSON.stringify(input.items)),
      htmlCacheBump(db),
      fillStatement(db, now),
      db.prepare("UPDATE stock_transfers SET status = 'closed', closed_at = ?2 WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM stock_transfer_lines WHERE transfer_id = ?1 AND received + returned < qty) RETURNING id").bind(id, now),
    ]);
    return { ok: true, units: input.items.reduce((n, x) => n + x.qty, 0), filled: (res[2].results as { quantity: number }[]).reduce((n, r) => n + r.quantity, 0), done: !!res[3].results.length };
  } catch (e) {
    const m = failed(e);
    if (m.includes('transfer_not_open')) return { ok: false, error: 'This transfer isn’t on the way. Nothing was saved.' };
    if (m.includes('transfer_too_many')) return { ok: false, error: 'More than was sent can’t arrive. If there is more, correct the stock in Inventory. Nothing was saved.' };
    if (m.includes('transfer_bad_item')) return { ok: false, error: 'One of these items is not on this transfer. Reload the page. Nothing was saved.' };
    if (m.includes('stock_transfer_receipts.token')) return { ok: false, error: 'These units were already received: the form was sent twice.' };
    if (m.includes('FOREIGN KEY')) return { ok: false, error: 'One of these items is not in the shop any more, so it can’t be received. Nothing was saved.' };
    throw e;
  }
}

/** Ends it with units still on the way: back to where they came from, or lost. Returns staff text on refusal. */
export async function finish(db: D1Database, id: number, rest: 'back' | 'lost'): Promise<string | null> {
  try {
    const [r] = await db.batch([
      db.prepare("UPDATE stock_transfers SET status = ?2, closed_at = ?3 WHERE id = ?1 AND status = 'sent' RETURNING id").bind(id, rest === 'back' ? 'cancelled' : 'closed', Date.now()),
      htmlCacheBump(db),
      fillStatement(db),
    ]);
    return r.results.length ? null : 'This transfer isn’t on the way.';
  } catch (e) {
    if (failed(e).includes('FOREIGN KEY')) return 'One of these items is not in the shop any more, so it can’t go back. Write the rest off as lost.';
    throw e;
  }
}

/** Units on the way between two locations, by item. */
export async function moving(db: D1Database): Promise<Map<string, number>> {
  const { results } = await db.prepare('SELECT slug, units FROM units_moving WHERE units > 0').all<{ slug: string; units: number }>();
  return new Map(results.map((r) => [r.slug, r.units]));
}

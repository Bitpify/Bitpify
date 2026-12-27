// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Label and invoice files of carriers that hand them out only once (migrations/0079). They show the buyer's name and
 * address, so they are kept sealed like every other buyer detail, for a short time, and never outlive an erase.
 */
import { openRow, sealRow } from '../pii';
import type { LabelDoc } from './types';

type D1Database = import('@cloudflare/workers-types').D1Database;
type D1PreparedStatement = import('@cloudflare/workers-types').D1PreparedStatement;

export const LABEL_FILE_DAYS = 30;
const TABLE = 'shipping_label_files';
/** Base64 characters in a part: sealed, it stays under D1's 2 MB for one value. */
const PART = 900_000;
const MIMES = new Set(['application/pdf', 'image/gif']);

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
/** Null for anything that isn't base64. */
export function fromBase64(v: unknown): Uint8Array | null {
  if (typeof v !== 'string' || !v) return null;
  try { return Uint8Array.from(atob(v.replace(/\s+/g, '')), (c) => c.charCodeAt(0)); } catch { return null; }
}

const rowId = (label: number, kind: string, part: number) => `${label}:${kind}:${part}`;

/** Keeps a label's files. An order that was erased meanwhile gets none. */
export async function keepFiles(db: D1Database, label: number, files: readonly LabelDoc[]): Promise<void> {
  const at = Date.now();
  const stmts: D1PreparedStatement[] = [];
  for (const f of files) {
    if (!MIMES.has(f.mime) || !f.bytes.length) continue;
    const text = toBase64(f.bytes);
    for (let part = 0; part * PART < text.length; part++) {
      const data = await sealRow(TABLE, rowId(label, f.kind, part), { d: text.slice(part * PART, (part + 1) * PART) });
      stmts.push(db.prepare(
        `INSERT INTO shipping_label_files (label_id, kind, part, mime, data, created_at)
         SELECT id, ?2, ?3, ?4, ?5, ?6 FROM shipping_labels l
          WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM cms_order_meta WHERE order_id = l.order_id AND pii_erased_at IS NOT NULL)
         ON CONFLICT DO NOTHING`,
      ).bind(label, f.kind, part, f.mime, data, at));
    }
  }
  if (stmts.length) await db.batch(stmts);
}

export async function keptFile(db: D1Database, label: number, kind: LabelDoc['kind']): Promise<LabelDoc | null> {
  const { results } = await db.prepare('SELECT part, mime, data FROM shipping_label_files WHERE label_id = ?1 AND kind = ?2 ORDER BY part').bind(label, kind).all<{ part: number; mime: string; data: string }>();
  if (!results.length) return null;
  let text = '';
  for (const r of results) text += (await openRow<{ d: string }>(TABLE, rowId(label, kind, r.part), r.data)).d;
  const bytes = fromBase64(text);
  return bytes ? { kind, mime: results[0].mime, bytes } : null;
}

/** Which files an order's labels have, as "<label id>:<kind>". */
export async function keptKinds(db: D1Database, orderId: string): Promise<Set<string>> {
  const { results } = await db.prepare('SELECT f.label_id, f.kind FROM shipping_label_files f JOIN shipping_labels l ON l.id = f.label_id WHERE l.order_id = ?1 AND f.part = 0').bind(orderId).all<{ label_id: number; kind: string }>();
  return new Set(results.map((r) => `${r.label_id}:${r.kind}`));
}

export const dropFilesOfOrder = (db: D1Database, orderId: string) => db.prepare('DELETE FROM shipping_label_files WHERE label_id IN (SELECT id FROM shipping_labels WHERE order_id = ?1)').bind(orderId);
export const pruneLabelFiles = (db: D1Database, at: number) => db.prepare('DELETE FROM shipping_label_files WHERE created_at < ?1').bind(at - LABEL_FILE_DAYS * 86_400_000).run();

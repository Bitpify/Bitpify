// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Digital products: files in R2, download access per paid order, license keys.
 * The pure rules (signing, terms, names, key parsing) are in core/digital.ts.
 *
 *   paid (markPaid) ──▶ grantAccess: one order_downloads row per digital product,
 *                       with the product's terms of that moment
 *                  ──▶ assignKeys: one key per unit from the product's pool;
 *                       an empty pool leaves the rest pending, and adding keys
 *                       later fills pending orders first (fillPendingKeys)
 *   refund / cancel ──▶ revokeAccess (staff can restore it on the order page)
 *
 * Files never pass through /media: their R2 keys are under digital/, which
 * lib/media.ts MEDIA_KEY_RE does not accept. The only way out is
 * GET /download/<order>/<file>?t=<signed token>, which checks the order's
 * access on every request.
 */
import { quotaRefusal } from './limits';
import type { Context } from 'hono';
import type { AppEnv, Env, OrderLine, OrderView, Settings } from '../types';
import {
  ACCESS_MESSAGE, accessState, accessTerms, checkDownloadToken, cleanFileName, contentDisposition, downloadToken, fileKey,
  FILE_ID_RE, keyHint, MAX_FILE_BYTES, MAX_FILES_PER_PRODUCT, randomId, type Access,
} from '../core/digital';
import { keySlugSql } from '../core/catalog';
import { notifyOwner } from '../core/notify';
import { eidx, openRow, sealRow } from './pii';
import { licenseKeysEmail, sendMail, type DigitalBlock } from './mail';
import { now } from './util';

export type ProductFile = { id: string; product_slug: string; r2_key: string; name: string; size: number; created_at: number };

const PAID = "('paid','shipped')";

export async function listFiles(db: D1Database, slug: string): Promise<ProductFile[]> {
  return (await db.prepare('SELECT * FROM product_files WHERE product_slug = ?1 ORDER BY created_at, id').bind(slug).all<ProductFile>()).results ?? [];
}

/**
 * Stores one file for a product. `body` is streamed straight to R2 when it is
 * a stream with a known length (the upload's own request body), so a large
 * file is never held in memory.
 */
export async function storeFile(
  env: Env, slug: string, name: string, body: ReadableStream | ArrayBuffer | Uint8Array, size: number,
): Promise<{ file: ProductFile } | { error: string }> {
  if (!env.MEDIA) return { error: 'File uploads need an R2 bucket bound as MEDIA (see wrangler.example.toml).' };
  if (!Number.isFinite(size) || size <= 0) return { error: 'The file is empty.' };
  if (size > MAX_FILE_BYTES) return { error: `A file can be up to ${MAX_FILE_BYTES / 1024 / 1024} MB.` };
  const full = await quotaRefusal(env, size);
  if (full) return { error: full };
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM product_files WHERE product_slug = ?1').bind(slug).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_FILES_PER_PRODUCT) return { error: `A product can have ${MAX_FILES_PER_PRODUCT} files.` };
  const id = randomId();
  const file: ProductFile = { id, product_slug: slug, r2_key: fileKey(slug, id), name: cleanFileName(name), size, created_at: now() };
  // Private: no cache headers, and the name lives in D1, not in a public URL.
  await env.MEDIA.put(file.r2_key, body as ReadableStream, { httpMetadata: { contentType: 'application/octet-stream' } });
  const stored = await env.MEDIA.head(file.r2_key);
  if (!stored) return { error: 'The upload did not finish. Try again.' };
  file.size = stored.size;
  await env.DB.prepare('INSERT INTO product_files (id, product_slug, r2_key, name, size, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(file.id, slug, file.r2_key, file.name, file.size, file.created_at).run();
  return { file };
}

export async function deleteFile(env: Env, slug: string, id: string): Promise<boolean> {
  if (!FILE_ID_RE.test(id)) return false;
  const row = await env.DB.prepare('SELECT r2_key FROM product_files WHERE id = ?1 AND product_slug = ?2').bind(id, slug).first<{ r2_key: string }>();
  if (!row) return false;
  await env.DB.prepare('DELETE FROM product_files WHERE id = ?1').bind(id).run();
  if (env.MEDIA && row.r2_key.startsWith('digital/')) await env.MEDIA.delete(row.r2_key);
  return true;
}

/** A never-ordered product being deleted: its files and unassigned keys go with it. */
export async function deleteProductDigital(env: Env, slug: string): Promise<void> {
  for (const f of await listFiles(env.DB, slug)) await deleteFile(env, slug, f.id);
  await env.DB.prepare('DELETE FROM license_keys WHERE product_slug = ?1 AND order_id IS NULL').bind(slug).run();
}

// ── License key pool ─────────────────────────────────────────────────────
export type PoolCounts = { available: number; assigned: number };

export async function poolCounts(db: D1Database, slug: string): Promise<PoolCounts> {
  const r = await db.prepare('SELECT SUM(order_id IS NULL) AS available, SUM(order_id IS NOT NULL) AS assigned FROM license_keys WHERE product_slug = ?1')
    .bind(slug).first<{ available: number | null; assigned: number | null }>();
  return { available: r?.available ?? 0, assigned: r?.assigned ?? 0 };
}

/**
 * Adds keys to a product's pool. A key already in the pool (assigned or not)
 * is skipped, by its keyed hash: the plain key is only ever stored sealed.
 */
export async function addKeys(db: D1Database, slug: string, keys: string[]): Promise<{ added: number; duplicates: number }> {
  if (!keys.length) return { added: 0, duplicates: 0 };
  const t = now();
  const rows = await Promise.all(keys.map(async (k, i) => {
    const id = randomId();
    return { id, k, idx: await eidx(`license:${slug}:${k}`), sealed: await sealRow('license_keys', id, { key: k }), at: t + i };
  }));
  let added = 0;
  // In chunks, so a paste of a thousand keys stays within D1's batch limits.
  for (let i = 0; i < rows.length; i += 50) {
    const res = await db.batch(rows.slice(i, i + 50).map((r) => db.prepare(
      'INSERT OR IGNORE INTO license_keys (id, product_slug, sealed, key_idx, hint, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
    ).bind(r.id, slug, r.sealed, r.idx, keyHint(r.k), r.at)));
    added += res.reduce((n, x) => n + (x.meta.changes ?? 0), 0);
  }
  return { added, duplicates: keys.length - added };
}

/** Removes keys nobody has been given yet. */
export async function removeUnassignedKeys(db: D1Database, slug: string, ids: string[] | 'all'): Promise<number> {
  if (ids === 'all') return (await db.prepare('DELETE FROM license_keys WHERE product_slug = ?1 AND order_id IS NULL').bind(slug).run()).meta.changes ?? 0;
  const ok = ids.filter((x) => FILE_ID_RE.test(x)).slice(0, 200);
  if (!ok.length) return 0;
  return (await db.prepare(`DELETE FROM license_keys WHERE product_slug = ?1 AND order_id IS NULL AND id IN (${ok.map((_, i) => `?${i + 2}`).join(',')})`).bind(slug, ...ok).run()).meta.changes ?? 0;
}

/** The pool's unassigned keys, for staff (hint only, never the key). */
export async function unassignedKeys(db: D1Database, slug: string, limit = 50): Promise<{ id: string; hint: string; created_at: number }[]> {
  return (await db.prepare('SELECT id, hint, created_at FROM license_keys WHERE product_slug = ?1 AND order_id IS NULL ORDER BY created_at, id LIMIT ?2').bind(slug, limit).all<{ id: string; hint: string; created_at: number }>()).results ?? [];
}

// ── What an order has ───────────────────────────────────────────────────
type DigitalProductRow = { slug: string; name: string; license_keys: number; download_days: number; download_limit: number; qty: number };

/** The digital products of an order, with how many units of each it bought. */
async function orderDigitalProducts(db: D1Database, orderId: string): Promise<DigitalProductRow[]> {
  return (await db.prepare(
    `SELECT p.slug, p.name, p.license_keys, p.download_days, p.download_limit, SUM(l.quantity) AS qty
       FROM order_lines l JOIN products p ON p.slug = ${keySlugSql('l.slug')}
      WHERE l.order_id = ?1 AND p.kind = 'digital' AND l.gift_card = 0
      GROUP BY p.slug ORDER BY p.name`,
  ).bind(orderId).all<DigitalProductRow>()).results ?? [];
}

/** True when the order has lines and every one of them is a digital product. */
export async function isDigitalOnly(db: D1Database, orderId: string): Promise<boolean> {
  const r = await db.prepare(
    `SELECT COUNT(*) AS n, SUM(COALESCE(p.kind, 'physical') = 'digital') AS d
       FROM order_lines l LEFT JOIN products p ON p.slug = ${keySlugSql('l.slug')} WHERE l.order_id = ?1`,
  ).bind(orderId).first<{ n: number; d: number | null }>();
  return !!r && r.n > 0 && r.d === r.n;
}

/**
 * Opens download access for a paid order: one row per digital product, with
 * the product's terms now. Idempotent (a second call changes nothing).
 */
export async function grantAccess(db: D1Database, orderId: string, paidAt = now()): Promise<number> {
  const products = await orderDigitalProducts(db, orderId);
  if (!products.length) return 0;
  await db.batch(products.map((p) => {
    const t = accessTerms({ downloadDays: p.download_days, downloadLimit: p.download_limit }, paidAt);
    return db.prepare('INSERT OR IGNORE INTO order_downloads (order_id, product_slug, expires_at, max_downloads, downloads, created_at) VALUES (?1, ?2, ?3, ?4, 0, ?5)')
      .bind(orderId, p.slug, t.expiresAt, t.maxDownloads, paidAt);
  }));
  return products.length;
}

/**
 * Gives the order one key per unit of each product that sells keys. Each
 * product's keys are claimed in one UPDATE, so two orders paid at the same
 * moment never get the same key. Returns how many are still missing.
 */
export async function assignKeys(env: Env, s: Settings | null, orderId: string): Promise<{ assigned: number; missing: number }> {
  const db = env.DB;
  const products = (await orderDigitalProducts(db, orderId)).filter((p) => p.license_keys === 1);
  let assigned = 0, missing = 0;
  for (const p of products) {
    const have = await db.prepare('SELECT COUNT(*) AS n FROM license_keys WHERE order_id = ?1 AND product_slug = ?2').bind(orderId, p.slug).first<{ n: number }>();
    const want = p.qty - (have?.n ?? 0);
    if (want <= 0) continue;
    const res = await db.prepare(
      `UPDATE license_keys SET order_id = ?1, assigned_at = ?2
        WHERE id IN (SELECT id FROM license_keys WHERE product_slug = ?3 AND order_id IS NULL ORDER BY created_at, id LIMIT ?4)`,
    ).bind(orderId, now(), p.slug, want).run();
    const got = res.meta.changes ?? 0;
    assigned += got;
    missing += want - got;
    const pool = await poolCounts(db, p.slug);
    const threshold = s?.low_stock_threshold ?? 5;
    if (want - got > 0) {
      await notifyOwner(env, { title: `🔑 Out of license keys: ${p.name}`, body: `Order ${orderId} is waiting for ${want - got} key${want - got === 1 ? '' : 's'}. Add keys on the product page; waiting orders get them first.` });
    } else if (got > 0 && pool.available <= threshold) {
      await notifyOwner(env, { title: `🔑 Low on license keys: ${p.name}`, body: `${pool.available} key${pool.available === 1 ? '' : 's'} left in the pool.` });
    }
  }
  return { assigned, missing };
}

/**
 * After keys are added: paid orders still waiting for keys of this product
 * get them, oldest first, and an email with their keys.
 */
export async function fillPendingKeys(env: Env, s: Settings, slug: string, link: (orderId: string) => Promise<string>): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT o.id FROM orders o JOIN order_lines l ON l.order_id = o.id
      WHERE o.status IN ${PAID} AND ${keySlugSql('l.slug')} = ?1
        AND NOT EXISTS (SELECT 1 FROM order_downloads d WHERE d.order_id = o.id AND d.product_slug = ?1 AND d.revoked_at IS NOT NULL)
      GROUP BY o.id
     HAVING SUM(l.quantity) > (SELECT COUNT(*) FROM license_keys k WHERE k.order_id = o.id AND k.product_slug = ?1)
      ORDER BY o.created_at LIMIT 100`,
  ).bind(slug).all<{ id: string }>();
  let filled = 0;
  const { getOrder, addEvent } = await import('./orders');
  for (const { id } of results ?? []) {
    const r = await assignKeys(env, s, id);
    if (!r.assigned) break; // the pool ran out again
    filled++;
    const o = await getOrder(env.DB, id);
    if (!o) continue;
    await addEvent(env.DB, id, 'digital', `${r.assigned} license key${r.assigned === 1 ? '' : 's'} assigned from the refilled pool`);
    if (o.pii_erased_at) continue;
    const d = await digitalBlock(env, id, 'email');
    const m = await sendMail(env, { to: o.buyer_email, ...licenseKeysEmail(s, o, d, await link(id)) });
    await addEvent(env.DB, id, 'email', m.ok ? 'License keys emailed to the buyer' : `License key email failed: ${m.error}`);
  }
  return filled;
}

export async function revokeAccess(db: D1Database, orderId: string): Promise<number> {
  return (await db.prepare('UPDATE order_downloads SET revoked_at = ?2 WHERE order_id = ?1 AND revoked_at IS NULL').bind(orderId, now()).run()).meta.changes ?? 0;
}

/** Staff "Reset access": un-revokes, resets the count, and restarts an ended window from today. */
export async function resetAccess(db: D1Database, orderId: string): Promise<number> {
  const t = now();
  return (await db.prepare(
    `UPDATE order_downloads SET revoked_at = NULL, downloads = 0,
        expires_at = CASE WHEN expires_at IS NULL THEN NULL
          ELSE ?2 + COALESCE((SELECT download_days FROM products p WHERE p.slug = order_downloads.product_slug), 30) * 86400000 END
      WHERE order_id = ?1`,
  ).bind(orderId, t).run()).meta.changes ?? 0;
}

// ── The digital part of an order, as pages and emails show it ───────────
export type AccessRow = Access & { product_slug: string };

/**
 * `email` and `owner` (the signed-in buyer) see every key in full. `guest`
 * (the emailed order link) sees each key in full once, then only its end:
 * a forwarded or leaked link doesn't keep handing keys out. `staff` sees ends only.
 */
export type KeyView = 'email' | 'owner' | 'guest' | 'staff';

export async function digitalBlock(env: Env, orderId: string, view: KeyView): Promise<DigitalBlock> {
  const db = env.DB;
  const products = await orderDigitalProducts(db, orderId);
  if (!products.length) return { items: [], pendingKeys: 0 };
  const [files, access, keys] = await db.batch<any>([
    db.prepare(`SELECT * FROM product_files WHERE product_slug IN (SELECT ${keySlugSql('slug')} FROM order_lines WHERE order_id = ?1) ORDER BY created_at, id`).bind(orderId),
    db.prepare('SELECT * FROM order_downloads WHERE order_id = ?1').bind(orderId),
    db.prepare('SELECT id, product_slug, sealed, hint, revealed_at, assigned_at FROM license_keys WHERE order_id = ?1 ORDER BY assigned_at, id').bind(orderId),
  ]);
  const base = (env.PUBLIC_URL || '').replace(/\/$/, '');
  const at = now();
  const reveal: string[] = [];
  let pendingKeys = 0;
  const items: DigitalBlock['items'] = [];
  for (const p of products) {
    const a = (access.results as AccessRow[]).find((x) => x.product_slug === p.slug) ?? null;
    const state = a ? accessState(a, at) : null;
    const fs = (files.results as ProductFile[]).filter((f) => f.product_slug === p.slug);
    const linkFiles = await Promise.all(fs.map(async (f) => ({
      name: f.name, size: f.size,
      url: a && state === 'ok' ? `${base}/download/${orderId}/${f.id}?t=${await downloadToken(env.ORDER_LINK_SECRET, orderId, f.id)}` : null,
    })));
    const ks = (keys.results as { id: string; product_slug: string; sealed: string; hint: string; revealed_at: number | null }[]).filter((k) => k.product_slug === p.slug);
    const shownKeys = await Promise.all(ks.map(async (k) => {
      const full = view === 'email' || view === 'owner' || (view === 'guest' && k.revealed_at == null);
      if (full && view === 'guest') reveal.push(k.id);
      return { hint: k.hint, key: full ? (await openRow<{ key: string }>('license_keys', k.id, k.sealed)).key : null };
    }));
    if (p.license_keys === 1) pendingKeys += Math.max(0, p.qty - ks.length);
    items.push({
      slug: p.slug, name: p.name, files: linkFiles, keys: shownKeys,
      access: a ? { state: state!, expiresAt: a.expires_at, downloads: a.downloads, maxDownloads: a.max_downloads } : null,
    });
  }
  if (reveal.length) {
    await db.prepare(`UPDATE license_keys SET revealed_at = ?1 WHERE revealed_at IS NULL AND id IN (${reveal.map((_, i) => `?${i + 2}`).join(',')})`).bind(at, ...reveal).run();
  }
  return { items, pendingKeys };
}

// ── GET /download/<order>/<file>?t= ──────────────────────────────────────
const SECURE_HEADERS = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
};

function refusal(c: Context<AppEnv>, status: number, message: string) {
  const s = c.var.settings;
  return c.text(`${message}\n\nQuestions? Write to ${s?.contact_email || 'the shop'}.`, status as 404, SECURE_HEADERS);
}

export async function serveDownload(c: Context<AppEnv>): Promise<Response> {
  const orderId = c.req.param('order') ?? '';
  const fileId = c.req.param('file') ?? '';
  if (!(await checkDownloadToken(c.env.ORDER_LINK_SECRET, orderId, fileId, c.req.query('t')))) return refusal(c, 404, 'This download link is not valid.');
  const db = c.env.DB;
  const file = await db.prepare('SELECT * FROM product_files WHERE id = ?1').bind(fileId).first<ProductFile>();
  if (!file || !c.env.MEDIA) return refusal(c, 404, 'This file is no longer available.');
  const head = c.req.method === 'HEAD';
  // One statement: paid, not revoked, not expired, under the limit, and count it.
  // Two requests at once can't both take the last download.
  const at = now();
  const counted = head ? 1 : (await db.prepare(
    `UPDATE order_downloads SET downloads = downloads + 1
      WHERE order_id = ?1 AND product_slug = ?2 AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ?3) AND (max_downloads = 0 OR downloads < max_downloads)
        AND EXISTS (SELECT 1 FROM orders o WHERE o.id = ?1 AND o.status IN ${PAID})`,
  ).bind(orderId, file.product_slug, at).run()).meta.changes ?? 0;
  const a = await db.prepare('SELECT * FROM order_downloads WHERE order_id = ?1 AND product_slug = ?2').bind(orderId, file.product_slug).first<AccessRow>();
  const paid = await db.prepare(`SELECT 1 AS x FROM orders WHERE id = ?1 AND status IN ${PAID}`).bind(orderId).first();
  if (!a || !paid) return refusal(c, 404, 'This order has no downloads yet. They open once the payment confirms.');
  if (head) {
    const state = accessState(a, at);
    if (state !== 'ok') return refusal(c, 410, ACCESS_MESSAGE[state]);
    return new Response(null, { headers: { ...SECURE_HEADERS, 'content-type': 'application/octet-stream', 'content-length': String(file.size), 'content-disposition': contentDisposition(file.name) } });
  }
  if (!counted) {
    const state = accessState(a, at);
    return refusal(c, 410, state === 'ok' ? ACCESS_MESSAGE.used_up : ACCESS_MESSAGE[state]);
  }
  const obj = await c.env.MEDIA.get(file.r2_key);
  if (!obj) {
    // Give the count back: the buyer got nothing.
    await db.prepare('UPDATE order_downloads SET downloads = MAX(0, downloads - 1) WHERE order_id = ?1 AND product_slug = ?2').bind(orderId, file.product_slug).run();
    return refusal(c, 404, 'This file is no longer available.');
  }
  const { addEvent } = await import('./orders');
  await addEvent(db, orderId, 'digital', `Downloaded ${file.name} (${a.downloads}${a.max_downloads ? ` of ${a.max_downloads}` : ''})`);
  return new Response(obj.body, {
    headers: { ...SECURE_HEADERS, 'content-type': 'application/octet-stream', 'content-length': String(obj.size), 'content-disposition': contentDisposition(file.name) },
  });
}

/**
 * The paid transition's digital part (lib/orders.ts markPaid): open access,
 * assign keys, and for an order with nothing to ship, mark it delivered.
 * Never throws: a failure here must not undo the payment.
 */
export async function onPaidDigital(env: Env, s: Settings, o: Pick<OrderView, 'id'>, lines: OrderLine[]): Promise<{ digitalOnly: boolean; has: boolean }> {
  try {
    const granted = await grantAccess(env.DB, o.id);
    const keyed = await assignKeys(env, s, o.id);
    const digitalOnly = lines.length > 0 && (await isDigitalOnly(env.DB, o.id));
    const { addEvent, updateMeta } = await import('./orders');
    if (granted) await addEvent(env.DB, o.id, 'digital', `Downloads opened${keyed.assigned ? ` · ${keyed.assigned} license key${keyed.assigned === 1 ? '' : 's'} assigned` : ''}${keyed.missing ? ` · ${keyed.missing} key${keyed.missing === 1 ? '' : 's'} waiting: the pool is empty` : ''}`);
    if (digitalOnly) {
      const iso = new Date().toISOString();
      const res = await env.DB.prepare("UPDATE orders SET status = 'shipped', updated_at = ?2 WHERE id = ?1 AND status = 'paid'").bind(o.id, iso).run();
      if (res.meta.changes) {
        const t = now();
        await updateMeta(env.DB, o.id, { delivery: 'digital', shipped_at: t, delivered_at: t });
        await addEvent(env.DB, o.id, 'fulfillment', 'Delivered digitally: nothing to ship');
      }
    }
    return { digitalOnly, has: granted > 0 };
  } catch (e) {
    console.error('digital delivery', o.id, e instanceof Error ? e.message : 'Error');
    return { digitalOnly: false, has: false };
  }
}

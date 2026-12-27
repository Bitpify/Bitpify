// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Copies the product images an import found (import_images, migration 0077), a few per request.
 *
 * The addresses come from a file, so each one, and every redirect it answers with, must be https on the default
 * port to a public host name: no IP literals, no localhost or internal names. The body is read with a size cap and
 * accepted by its first bytes only (lib/media.ts), inside the shop's storage quota.
 */
import { IMAGE_REF_RE, getProduct } from '../core/catalog.ts';
import { MAX_IMAGES } from '../core/productCsv.ts';
import { imageMaxBytes, formatMb } from './limits.ts';
import { deleteMedia, MAX_IMAGE_BYTES, sniffImage, storeImage } from './media.ts';
import type { ImageWanted } from '../core/shopImport.ts';
import type { Env } from '../types';

export const IMAGES_PER_STEP = 3;
const TIMEOUT_MS = 10_000;
const MAX_HOPS = 3;
/** A row left in "fetching" by a request that died is taken up again after this. */
const CLAIM_MS = 2 * 60_000;

const INTERNAL = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|private|arpa|test|invalid|onion)$/;

/** The URL when it is safe to ask for, else why not. */
export function safeImageUrl(raw: string): { url: URL } | { error: string } {
  let url: URL;
  try { url = new URL(raw); } catch { return { error: 'Not a web address.' }; }
  if (url.protocol !== 'https:') return { error: 'Only https:// addresses are copied.' };
  if (url.username || url.password) return { error: 'The address carries a user name or password.' };
  if (url.port) return { error: 'The address uses a port of its own.' };
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  // The URL parser writes every form of IPv4 (decimal, hex, short) as dotted numbers, and IPv6 in brackets.
  if (host.startsWith('[') || /^[0-9.]+$/.test(host)) return { error: 'IP addresses are not allowed.' };
  if (!/\.([a-z]{2,}|xn--[a-z0-9-]+)$/.test(host) || INTERNAL.test(host)) return { error: 'Not a public host name.' };
  return { url };
}

export async function fetchImage(raw: string, maxBytes: number, fetchImpl: typeof fetch): Promise<{ bytes: Uint8Array } | { error: string }> {
  let next = raw;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const safe = safeImageUrl(next);
      if ('error' in safe) return { error: hop ? `Redirected to an address that is not allowed. ${safe.error}` : safe.error };
      const res = await fetchImpl(safe.url.toString(), { redirect: 'manual', signal, headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif' } });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const to = res.headers.get('location');
        if (!to) return { error: 'The server redirected without saying where.' };
        next = new URL(to, safe.url).toString();
        continue;
      }
      if (!res.ok) { await res.body?.cancel(); return { error: `The server answered ${res.status}.` }; }
      const tooBig = { error: `The image is over ${formatMb(maxBytes)}.` };
      if (Number(res.headers.get('content-length') ?? 0) > maxBytes) { await res.body?.cancel(); return tooBig; }
      const reader = res.body?.getReader();
      if (!reader) return { error: 'The answer was empty.' };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel(); return tooBig; }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
      return sniffImage(bytes) ? { bytes } : { error: 'Not a PNG, JPEG, WebP, GIF or AVIF image.' };
    }
    return { error: 'Too many redirects.' };
  } catch {
    return { error: 'Could not be downloaded (no answer in time, or the connection failed).' };
  }
}

/** Queues images for a product; an address already queued or copied for it is left alone. */
export async function queueImages(db: D1Database, slug: string, images: readonly ImageWanted[], now = Date.now()): Promise<void> {
  if (!images.length) return;
  await db.batch(images.map((i) => db.prepare('INSERT OR IGNORE INTO import_images (product_slug, url, variant_options, created_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(slug, i.url, JSON.stringify(i.variants), now)));
}

export async function imageCounts(db: D1Database): Promise<{ pending: number; done: number; failed: number }> {
  const out = { pending: 0, done: 0, failed: 0 };
  const { results } = await db.prepare('SELECT status, COUNT(*) AS n FROM import_images GROUP BY status').all<{ status: string; n: number }>();
  for (const r of results) out[r.status === 'done' ? 'done' : r.status === 'failed' ? 'failed' : 'pending'] += r.n;
  return out;
}

export const failedImages = async (db: D1Database) => (await db.prepare("SELECT product_slug, url, error FROM import_images WHERE status = 'failed' ORDER BY id LIMIT 100").all<{ product_slug: string; url: string; error: string }>()).results;
export const retryFailed = async (db: D1Database) => (await db.prepare("UPDATE import_images SET status = 'pending', error = '' WHERE status = 'failed'").run()).meta.changes;
export const dropFailed = async (db: D1Database) => (await db.prepare("DELETE FROM import_images WHERE status = 'failed'").run()).meta.changes;

type Row = { id: number; product_slug: string; url: string; variant_options: string };

/** Copies up to `limit` waiting images. Safe to repeat and to run twice at once. */
export async function imageStep(env: Env, fetchImpl: typeof fetch, limit = IMAGES_PER_STEP, now = Date.now()): Promise<{ copied: number; failed: number }> {
  const db = env.DB;
  const out = { copied: 0, failed: 0 };
  const waiting = "(status = 'pending' OR (status = 'fetching' AND claimed_at < ?1))";
  const { results } = await db.prepare(`SELECT id, product_slug, url, variant_options FROM import_images WHERE ${waiting} ORDER BY id LIMIT ?2`)
    .bind(now - CLAIM_MS, limit).all<Row>();
  for (const row of results) {
    const claim = await db.prepare(`UPDATE import_images SET status = 'fetching', claimed_at = ?2 WHERE id = ?3 AND ${waiting}`).bind(now - CLAIM_MS, now, row.id).run();
    if (!claim.meta.changes) continue;
    const fail = async (error: string) => {
      out.failed++;
      await db.prepare("UPDATE import_images SET status = 'failed', error = ?1 WHERE id = ?2").bind(error.slice(0, 200), row.id).run();
    };
    const product = await getProduct(db, row.product_slug);
    if (!product) { await db.prepare('DELETE FROM import_images WHERE id = ?1').bind(row.id).run(); continue; }
    if (!env.MEDIA) { await fail('Photo uploads need an R2 bucket bound as MEDIA.'); continue; }
    if (product.images.length >= MAX_IMAGES) { await fail(`The product already has ${MAX_IMAGES} images.`); continue; }
    const got = await fetchImage(row.url, imageMaxBytes(env, MAX_IMAGE_BYTES), fetchImpl);
    if ('error' in got) { await fail(got.error); continue; }
    const stored = await storeImage(env, `products/${row.product_slug}`, new File([got.bytes], 'The image'));
    if ('error' in stored) { await fail(stored.error); continue; }
    if (!IMAGE_REF_RE.test(stored.ref)) { await deleteMedia(env, stored.ref); await fail('The product’s URL name can’t hold images.'); continue; }
    // Added in one statement to whatever the list is now, so an edit made meanwhile is kept.
    const added = await db.prepare("UPDATE products SET images = json_insert(images, '$[#]', ?1), updated_at = ?2 WHERE slug = ?3 AND json_array_length(images) < ?4")
      .bind(stored.ref, now, row.product_slug, MAX_IMAGES).run();
    if (!added.meta.changes) { await deleteMedia(env, stored.ref); await fail('The product changed while the image was downloading.'); continue; }
    let tuples: string[][] = [];
    try { tuples = JSON.parse(row.variant_options) as string[][]; } catch { /* none */ }
    const wanted = new Set(tuples.map((t) => JSON.stringify(t)));
    const stmts = product.variants.filter((v) => wanted.has(JSON.stringify(v.options)))
      .map((v) => db.prepare('UPDATE product_variants SET image = ?1 WHERE product_slug = ?2 AND id = ?3 AND image IS NULL').bind(stored.ref, row.product_slug, v.id));
    stmts.push(db.prepare("UPDATE import_images SET status = 'done', error = '' WHERE id = ?1").bind(row.id));
    await db.batch(stmts);
    out.copied++;
  }
  return out;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Digital products: the pure parts (signing, terms, names, keys). The D1 and
 * R2 work is in lib/digital.ts.
 *
 * A buyer downloads a file through /download/<order id>/<file id>?t=<token>.
 * The token is an HMAC with ORDER_LINK_SECRET over the order and the file, so
 * a link can't be made for another order or file. Whether it still works is
 * decided on every request from the order's access row (order_downloads):
 * paid, not revoked, not expired, under the download limit.
 */
import { hmacSha256Hex, timingSafeEqual } from '../lib/crypto.ts';

export type ProductKind = 'physical' | 'digital';
export const PRODUCT_KINDS: readonly ProductKind[] = ['physical', 'digital'];

/** One upload through the Worker. Cloudflare refuses request bodies over 100 MB on most plans. */
export const MAX_FILE_BYTES = 90 * 1024 * 1024;
export const MAX_FILES_PER_PRODUCT = 10;
export const MAX_DOWNLOAD_DAYS = 3650;
export const MAX_DOWNLOAD_LIMIT = 1000;
/** Keys added in one go, and the longest key. */
export const MAX_KEYS_PER_ADD = 1000;
export const MAX_KEY_LENGTH = 200;

export const FILE_ID_RE = /^[a-f0-9]{16}$/;
export const DOWNLOAD_TOKEN_RE = /^[a-f0-9]{32}$/;

export const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, '0')).join('');

/** The R2 key of a product file. Never under a prefix that /media serves (lib/media.ts MEDIA_KEY_RE). */
export const fileKey = (slug: string, id: string) => `digital/${slug}/${id}`;

export async function downloadToken(secret: string, orderId: string, fileId: string): Promise<string> {
  if (!secret) throw new Error('ORDER_LINK_SECRET not set');
  return (await hmacSha256Hex(secret, `download:${orderId}:${fileId}`)).slice(0, 32);
}

export async function checkDownloadToken(secret: string, orderId: string, fileId: string, t: string | undefined | null): Promise<boolean> {
  if (!secret || !t || !DOWNLOAD_TOKEN_RE.test(t) || !FILE_ID_RE.test(fileId)) return false;
  return timingSafeEqual(await downloadToken(secret, orderId, fileId), t);
}

/** What an order gets when it is paid: the product's terms at that moment. */
export function accessTerms(p: { downloadDays: number; downloadLimit: number }, paidAt: number): { expiresAt: number | null; maxDownloads: number } {
  return { expiresAt: p.downloadDays > 0 ? paidAt + p.downloadDays * 86_400_000 : null, maxDownloads: p.downloadLimit };
}

export type Access = { expires_at: number | null; max_downloads: number; downloads: number; revoked_at: number | null };
export type AccessState = 'ok' | 'revoked' | 'expired' | 'used_up';

export function accessState(a: Access, at: number): AccessState {
  if (a.revoked_at != null) return 'revoked';
  if (a.expires_at != null && a.expires_at <= at) return 'expired';
  if (a.max_downloads > 0 && a.downloads >= a.max_downloads) return 'used_up';
  return 'ok';
}

export const ACCESS_MESSAGE: Record<Exclude<AccessState, 'ok'>, string> = {
  revoked: 'This download is no longer available for this order.',
  expired: 'This download link has expired.',
  used_up: 'This order has used all its downloads.',
};

/**
 * A file name to keep and send: no folders, no control characters, no quotes
 * or backslashes (it goes in a header), at most 150 characters.
 */
export function cleanFileName(name: string): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const out = base.replace(/[\u0000-\u001F\u007F"\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 150);
  return out && out !== '.' && out !== '..' ? out : 'download';
}

/** Content-Disposition for a download: an ASCII fallback, and the real name in RFC 5987 form. */
export function contentDisposition(name: string): string {
  const clean = cleanFileName(name);
  const ascii = clean.replace(/[^\x20-\x7E]/g, '_').replace(/[%;]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

/**
 * License keys pasted one per line. Blank lines are skipped and repeats in the
 * paste are dropped; a key with control characters or over the length limit
 * is an error, so nothing half-valid goes into the pool.
 */
export function parseKeys(text: string): { keys: string[]; error: string | null } {
  const keys: string[] = [];
  const seen = new Set<string>();
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const k = lines[i].trim();
    if (!k) continue;
    if (k.length > MAX_KEY_LENGTH) return { keys: [], error: `Line ${i + 1}: a key can be up to ${MAX_KEY_LENGTH} characters.` };
    if (/[\u0000-\u001F\u007F]/.test(k)) return { keys: [], error: `Line ${i + 1}: the key has a character that can't be shown.` };
    if (seen.has(k)) continue;
    seen.add(k);
    keys.push(k);
  }
  if (keys.length > MAX_KEYS_PER_ADD) return { keys: [], error: `Add up to ${MAX_KEYS_PER_ADD} keys at a time.` };
  return { keys, error: null };
}

/** The last characters of a key, for staff lists: "…7Q2X". */
export const keyHint = (key: string) => key.slice(-4);

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Digital-only: every line of the cart or order is a digital product. */
export const allDigital = (kinds: readonly (ProductKind | undefined)[]) => kinds.length > 0 && kinds.every((k) => k === 'digital');

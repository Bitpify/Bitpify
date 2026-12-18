// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Product photos: uploaded in Admin → Products, stored in R2 (binding MEDIA),
 * served from /media/<key>. Only raster images are accepted, checked by their
 * first bytes rather than the browser's claimed type, so an upload can never be
 * HTML or SVG served from the shop's own origin.
 */
import type { Context } from 'hono';
import type { AppEnv } from '../types';
import { pickFormat, snapWidth } from '../core/images';
import { formatMb, imageMaxBytes, quotaRefusal, resizeOnServe, uploadMaxPx } from './limits';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGES_PER_PRODUCT = 12;
/** One upload request (several photos), checked before the body is read. */
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

/** R2 keys: products/<slug>/<16 hex>.<ext>, theme/<16 hex>.<ext> (theme editor images), fonts/<16 hex>.woff2 (uploaded fonts). */
export const MEDIA_KEY_RE = /^(?:(?:products\/[a-z0-9-]{1,80}|theme)\/[a-f0-9]{16}\.(?:png|jpg|webp|gif|avif)|fonts\/[a-f0-9]{16}\.woff2)$/;
export const MAX_FONT_BYTES = 2 * 1024 * 1024;

const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', woff2: 'font/woff2' } as const;
type Ext = keyof typeof TYPES;
type ImageExt = Exclude<Ext, 'woff2'>;
const randomHex = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, '0')).join('');

/** The image type from the file's first bytes, or null when it is not one we accept. */
export function sniffImage(bytes: Uint8Array): ImageExt | null {
  const b = (i: number) => bytes[i];
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (bytes.length < 12) return null;
  if (b(0) === 0x89 && ascii(1, 4) === 'PNG') return 'png';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'jpg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'gif';
  if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return 'avif';
  return null;
}

export const mediaConfigured = (env: AppEnv['Bindings']) => !!env.MEDIA;

/**
 * Stores one uploaded image under `prefix` (products/<slug> or theme).
 * Returns its image reference (`media:<key>`) or an error message for the admin.
 */
export async function storeImage(env: AppEnv['Bindings'], prefix: string, file: File): Promise<{ ref: string } | { error: string }> {
  if (!env.MEDIA) return { error: 'Photo uploads need an R2 bucket bound as MEDIA (see wrangler.example.toml).' };
  const maxBytes = imageMaxBytes(env, MAX_IMAGE_BYTES);
  if (file.size > maxBytes) return { error: `${file.name || 'A file'} is over ${formatMb(maxBytes)}.` };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = sniffImage(bytes);
  if (!ext) return { error: `${file.name || 'A file'} is not a PNG, JPEG, WebP, GIF or AVIF image.` };
  const shrunk = await shrinkOnUpload(env, bytes, ext);
  const out = shrunk ?? { bytes, ext };
  const full = await quotaRefusal(env, out.bytes.byteLength);
  if (full) return { error: full };
  const key = `${prefix}/${randomHex()}.${out.ext}`;
  await env.MEDIA.put(key, out.bytes, { httpMetadata: { contentType: TYPES[out.ext], cacheControl: 'public, max-age=31536000, immutable' } });
  return { ref: `media:${key}` };
}

/** An animated GIF, WebP (an ANIM chunk) or AVIF sequence (brand avis): resizing would keep only its first frame. */
function animated(bytes: Uint8Array, ext: ImageExt): boolean {
  if (ext === 'gif') return true;
  const head = String.fromCharCode(...bytes.subarray(0, Math.min(bytes.length, 4096)));
  if (ext === 'webp') return head.includes('ANIM');
  if (ext === 'avif') return head.slice(8, 12) === 'avis';
  return false;
}

/**
 * With IMAGE_UPLOAD_MAX_PX set and an IMAGES binding, a photo is resized once, here, to that longest side and kept
 * as WebP: one transformation per upload instead of one per size and format each month at view time. Animated
 * images keep their animation and are stored as sent. Null when nothing was done (off, no binding, failed, or no smaller).
 */
async function shrinkOnUpload(env: AppEnv['Bindings'], bytes: Uint8Array, ext: ImageExt): Promise<{ bytes: Uint8Array; ext: ImageExt } | null> {
  const px = uploadMaxPx(env);
  if (!px || !env.IMAGES || animated(bytes, ext)) return null;
  try {
    const result = await env.IMAGES.input(new Blob([bytes]).stream()).transform({ width: px, height: px, fit: 'scale-down' }).output({ format: 'image/webp', quality: 82 });
    const out = new Uint8Array(await new Response(result.image()).arrayBuffer());
    return out.byteLength > 0 && out.byteLength < bytes.byteLength ? { bytes: out, ext: 'webp' } : null;
  } catch (e) {
    // Odd file or Images allowance used up: keep the original, within the size cap.
    console.warn('photo resize at upload failed; the original is kept', e instanceof Error ? e.message.slice(0, 120) : 'error');
    return null;
  }
}

export const storeProductImage = (env: AppEnv['Bindings'], slug: string, file: File) => storeImage(env, `products/${slug}`, file);

/** A WOFF2 font, checked by its signature ("wOF2"). */
export async function storeFont(env: AppEnv['Bindings'], file: File): Promise<{ ref: string } | { error: string }> {
  if (!env.MEDIA) return { error: 'Font uploads need an R2 bucket bound as MEDIA (see wrangler.example.toml).' };
  if (file.size > MAX_FONT_BYTES) return { error: `${file.name || 'The font'} is over 2 MB.` };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length < 48 || String.fromCharCode(...bytes.slice(0, 4)) !== 'wOF2') return { error: `${file.name || 'The file'} is not a WOFF2 font.` };
  const full = await quotaRefusal(env, bytes.byteLength);
  if (full) return { error: full };
  const key = `fonts/${randomHex()}.woff2`;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: TYPES.woff2, cacheControl: 'public, max-age=31536000, immutable' } });
  return { ref: `media:${key}` };
}

/** Theme images already uploaded, newest first (for the editor's image picker). */
export async function listThemeImages(env: AppEnv['Bindings']): Promise<string[]> {
  if (!env.MEDIA) return [];
  const res = await env.MEDIA.list({ prefix: 'theme/', limit: 200 });
  return res.objects
    .filter((o) => MEDIA_KEY_RE.test(o.key))
    .sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime())
    .map((o) => `media:${o.key}`);
}

export async function deleteMedia(env: AppEnv['Bindings'], ref: string): Promise<void> {
  const key = ref.startsWith('media:') ? ref.slice(6) : '';
  if (env.MEDIA && MEDIA_KEY_RE.test(key)) await env.MEDIA.delete(key);
}
export const deleteProductImage = deleteMedia;

/** GET /media/<key>[?w=<width>] */
export async function serveMedia(c: Context<AppEnv>): Promise<Response> {
  const key = c.req.path.replace(/^\/media\//, '');
  if (!c.env.MEDIA || !MEDIA_KEY_RE.test(key)) return c.notFound();
  const ext = key.split('.').pop() as Ext;
  const headers = {
    'cache-control': 'public, max-age=31536000, immutable',
    'content-security-policy': "default-src 'none'; sandbox",
    'x-content-type-options': 'nosniff',
  };
  const width = ext === 'woff2' ? null : snapWidth(c.req.query('w'));
  if (width && c.env.IMAGES && resizeOnServe(c.env)) {
    const format = pickFormat(c.req.header('accept'), ext);
    const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    const cacheKey = new Request(`${new URL(c.req.url).origin}/media/${key}?w=${width}&f=${format === 'original' ? ext : format.slice(6)}`);
    const hit = await cache?.match(cacheKey);
    if (hit) return hit;
    const obj = await c.env.MEDIA.get(key);
    if (!obj) return c.notFound();
    try {
      const out = await c.env.IMAGES.input(obj.body).transform({ width, fit: 'scale-down' }).output({ format: format === 'original' ? (TYPES[ext] as 'image/png') : format, quality: 82 });
      const res = new Response(out.image(), { headers: { ...headers, 'content-type': out.contentType(), vary: 'Accept' } });
      if (cache) { try { c.executionCtx.waitUntil(cache.put(cacheKey, res.clone())); } catch { /* no ctx in tests */ } }
      return res;
    } catch {
      // A transform that fails (odd file, quota) falls through to the original below.
    }
  }
  const obj = await c.env.MEDIA.get(key);
  if (!obj) return c.notFound();
  return new Response(obj.body, { headers: { ...headers, 'content-type': TYPES[ext], etag: obj.httpEtag } });
}

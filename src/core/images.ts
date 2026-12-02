// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Responsive image helpers (pure). Uploads are stored as the original bytes in
 * R2; /media/<key>?w=<width> serves a resized copy when the optional IMAGES
 * binding is present. Widths snap to a short list so the cache stays small and
 * nobody can ask for thousands of different sizes.
 */
export const IMAGE_WIDTHS = [320, 640, 960, 1280] as const;

/** The smallest allowed width that is at least `w`, or null when `w` is not a usable number. */
export function snapWidth(w: unknown): number | null {
  const n = typeof w === 'string' && /^\d{1,5}$/.test(w) ? Number(w) : NaN;
  if (!Number.isFinite(n) || n < 1) return null;
  return IMAGE_WIDTHS.find((x) => x >= n) ?? IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1];
}

/** The best output format the browser accepts. GIFs are never converted (they may animate). */
export function pickFormat(accept: string | null | undefined, ext: string): 'image/avif' | 'image/webp' | 'original' {
  if (ext === 'gif') return 'original';
  const a = accept ?? '';
  if (/image\/avif/.test(a)) return 'image/avif';
  if (/image\/webp/.test(a)) return 'image/webp';
  return 'original';
}

/** `srcset` for a /media/ URL; empty for anything else (site paths, GIFs), which stay a plain `src`. */
export function imageSrcSet(url: string): string {
  if (!/^\/media\/products\/|^\/media\/theme\//.test(url) || /\.gif$/.test(url)) return '';
  return IMAGE_WIDTHS.map((w) => `${url}?w=${w} ${w}w`).join(', ');
}

/**
 * `sizes` for each layout, matching the CSS: the theme's mobile cutoff is 860px, product grids are 2 columns below it
 * and up to 4 above, and the page is at most 1600px wide (so a card is never wider than about 400px).
 */
export const SIZES = {
  card: '(min-width: 1600px) 400px, (min-width: 860px) 25vw, 50vw',
  gallery: '(min-width: 1600px) 800px, (min-width: 860px) 50vw, 100vw',
  half: '(min-width: 1600px) 800px, (min-width: 860px) 50vw, 100vw',
  column: '(min-width: 1600px) 530px, (min-width: 860px) 33vw, 100vw',
  thumb: '96px',
  logo: '240px',
  hero: '100vw',
} as const;

/** How many cards at the top of a grid load at once (above the fold); the rest load lazily. */
export const EAGER_CARDS = 4;

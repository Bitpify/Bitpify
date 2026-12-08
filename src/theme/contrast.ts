// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Colour contrast for theme schemes (WCAG 2.x), computed the way the browser mixes the derived colours: css.ts writes
 * `color-mix(in oklab, …)`, so the mix here is in OKLab too. Used to pick muted-text shades that stay readable, and by
 * test/contrast.test.ts to hold the built-in schemes to WCAG AA.
 */
type Rgb = [number, number, number];

const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c: number) => Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));

const lum = (c: Rgb) => { const [r, g, b] = c.map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

function toLab(c: Rgb): Rgb {
  const [r, g, b] = c.map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromLab([L, A, B]: Rgb): Rgb {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960761 * l - 0.7034186147 * m + 1.707614701 * s].map(gam) as Rgb;
}

/** `color-mix(in oklab, a pct%, b)` as RGB. */
export function mixOklab(a: string | Rgb, pct: number, b: string | Rgb): Rgb {
  const x = toLab(typeof a === 'string' ? hex(a) : a), y = toLab(typeof b === 'string' ? hex(b) : b);
  return fromLab(x.map((v, i) => v * (pct / 100) + y[i] * (1 - pct / 100)) as Rgb);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string | Rgb, b: string | Rgb): number {
  const [hi, lo] = [lum(typeof a === 'string' ? hex(a) : a), lum(typeof b === 'string' ? hex(b) : b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG AA for normal text. */
export const AA = 4.5;
/**
 * The panel colours css.ts derives (`--surface`, `--surface-2`, `--surface-3`: this much background, the rest text).
 * Muted text is checked on all of them; the last is the one furthest from the background.
 */
export const SURFACE_PCTS = [95, 92.5, 89.5] as const;

/**
 * How much text colour the muted shades mix in (`--text-2`, `--text-3`): the defaults, raised in steps of 2 until the
 * shade reaches AA on the background and on every panel colour. A scheme whose own text can't reach AA gets plain text (100).
 */
export function mutedMix(s: { background: string; text: string }): { text2: number; text3: number } {
  const panels = SURFACE_PCTS.map((p) => mixOklab(s.background, p, s.text));
  const ok = (p: number) => { const c = mixOklab(s.text, p, s.background); return contrast(c, s.background) >= AA && panels.every((x) => contrast(c, x) >= AA); };
  let text3 = 62;
  while (text3 < 100 && !ok(text3)) text3 += 2;
  let text2 = Math.max(76, text3 + 10);
  while (text2 < 100 && !ok(text2)) text2 += 2;
  return { text2: Math.min(100, text2), text3: Math.min(100, text3) };
}

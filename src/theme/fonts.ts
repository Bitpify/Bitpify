// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The self-hosted font library: variable fonts from Fontsource (all SIL Open
 * Font License 1.1, licence next to each font in public/fonts/<id>/LICENSE),
 * served from the shop's own origin. Visitors' browsers never contact a font
 * CDN, and the CSP keeps font-src 'self'.
 *
 * Each font ships the latin, latin-ext and (where the font has it) cyrillic
 * subsets; unicode-range makes browsers download only what a page uses.
 */
export type FontCategory = 'sans-serif' | 'serif' | 'monospace';
export type LibraryFont = { id: string; name: string; category: FontCategory; weights: [number, number]; subsets: string[] };

export const FONT_LIBRARY: readonly LibraryFont[] = [
  { id: 'inter', name: 'Inter', category: 'sans-serif', weights: [100, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'manrope', name: 'Manrope', category: 'sans-serif', weights: [200, 800], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'dm-sans', name: 'DM Sans', category: 'sans-serif', weights: [100, 1000], subsets: ["latin", "latin-ext"] },
  { id: 'plus-jakarta-sans', name: 'Plus Jakarta Sans', category: 'sans-serif', weights: [200, 800], subsets: ["latin", "latin-ext"] },
  { id: 'space-grotesk', name: 'Space Grotesk', category: 'sans-serif', weights: [300, 700], subsets: ["latin", "latin-ext"] },
  { id: 'outfit', name: 'Outfit', category: 'sans-serif', weights: [100, 900], subsets: ["latin", "latin-ext"] },
  { id: 'sora', name: 'Sora', category: 'sans-serif', weights: [100, 800], subsets: ["latin", "latin-ext"] },
  { id: 'work-sans', name: 'Work Sans', category: 'sans-serif', weights: [100, 900], subsets: ["latin", "latin-ext"] },
  { id: 'rubik', name: 'Rubik', category: 'sans-serif', weights: [300, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'montserrat', name: 'Montserrat', category: 'sans-serif', weights: [100, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'roboto', name: 'Roboto', category: 'sans-serif', weights: [100, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'open-sans', name: 'Open Sans', category: 'sans-serif', weights: [300, 800], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'nunito', name: 'Nunito', category: 'sans-serif', weights: [200, 1000], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'raleway', name: 'Raleway', category: 'sans-serif', weights: [100, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'onest', name: 'Onest', category: 'sans-serif', weights: [100, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'unbounded', name: 'Unbounded', category: 'sans-serif', weights: [200, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'bricolage-grotesque', name: 'Bricolage Grotesque', category: 'sans-serif', weights: [200, 800], subsets: ["latin", "latin-ext"] },
  { id: 'archivo', name: 'Archivo', category: 'sans-serif', weights: [100, 900], subsets: ["latin", "latin-ext"] },
  { id: 'lora', name: 'Lora', category: 'serif', weights: [400, 700], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'playfair-display', name: 'Playfair Display', category: 'serif', weights: [400, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'fraunces', name: 'Fraunces', category: 'serif', weights: [100, 900], subsets: ["latin", "latin-ext"] },
  { id: 'source-serif-4', name: 'Source Serif 4', category: 'serif', weights: [200, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'eb-garamond', name: 'EB Garamond', category: 'serif', weights: [400, 800], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'literata', name: 'Literata', category: 'serif', weights: [200, 900], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'jetbrains-mono', name: 'JetBrains Mono', category: 'monospace', weights: [100, 800], subsets: ["latin", "latin-ext", "cyrillic"] },
  { id: 'roboto-mono', name: 'Roboto Mono', category: 'monospace', weights: [100, 700], subsets: ["latin", "latin-ext", "cyrillic"] },
];

export const UNICODE_RANGES: Record<string, string> = {
  "latin": "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
  "latin-ext": "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF",
  "cyrillic": "U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116"
};

export const FALLBACKS: Record<FontCategory, string> = {
  "sans-serif": "ui-sans-serif, system-ui, sans-serif",
  "serif": "ui-serif, Georgia, serif",
  "monospace": "ui-monospace, Menlo, Consolas, monospace"
};

/** "system" uses the visitor's own UI font: nothing to download. */
export const SYSTEM_FONT = { id: 'system', name: 'System UI', stack: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' };

export const libraryFont = (id: string) => FONT_LIBRARY.find((f) => f.id === id) ?? null;

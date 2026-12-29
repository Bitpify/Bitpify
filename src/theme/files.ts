// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Theme files: a theme with its pictures, fonts and pages in one file, to keep, move to another shop or share.
 * A file is JSON: { format, version, name, about, author, made_with, theme, assets: { "<key>": "<base64>" }, pages }.
 *
 * A file may come from a stranger, so nothing in it is taken as it is. The theme goes through normalizeTheme like one from the
 * editor (unknown sections, settings and unsafe links are dropped), every picture and font is checked by its first bytes and
 * stored under a new name (lib/themeLibrary.ts), and custom CSS and the code of Custom HTML sections stay out unless the owner
 * asks for them. What is left can still say anything and link anywhere: `linksOut` names the other sites for the person to see.
 */
import { RESERVED_HANDLES } from '../core/content';
import { isValidSlug } from '../core/catalog';
import { groupKind, normalizeTheme, SECTIONS, SOCIAL, THEME_SETTINGS, type Node, type Setting, type Theme } from './schema';
import type { PresetPage } from './presets';

export const FORMAT = 'bitpify-theme';
export const FILE_VERSION = 1;
export const FILE_LIMITS = { bytes: 15 * 1024 * 1024, assets: 40, assetBytes: 10 * 1024 * 1024, pages: 20, body: 100_000, pageJson: 500_000, name: 60, about: 300, author: 80 };
/** A picture or font this shop holds, by its key in storage. */
export const ASSET_KEY = /(?:products\/[a-z0-9-]{1,80}|theme)\/[a-f0-9]{16}\.(?:png|jpg|webp|gif|avif)|fonts\/[a-f0-9]{16}\.woff2/g;

export type ThemeFile = { name: string; about: string; author: string; madeWith: string; theme: unknown; assets: Record<string, string>; pages: PresetPage[] };
/** One line of text, cut to a length. */
export const line = (v: unknown, max: number) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Every setting of a theme with its schema. `set` changes it. */
function eachSetting(theme: Theme, see: (s: Setting, value: unknown, set: (v: unknown) => void) => void): void {
  const of = (defs: readonly Setting[], values: Record<string, any>) => { for (const d of defs) if (d.type !== 'header') see(d, values[d.id], (v) => { values[d.id] = v; }); };
  for (const cat of THEME_SETTINGS) of(cat.settings, theme.settings);
  const node = (n: Node, blocks: { type: string; settings: Setting[] }[] | undefined, defs: readonly Setting[]) => {
    of(defs, n.settings);
    for (const b of n.blocks ?? []) of(blocks?.find((x) => x.type === b.type)?.settings ?? [], b.settings);
  };
  for (const nodes of Object.values(theme.groups)) for (const n of nodes) { const s = SECTIONS[n.type]; if (s) node(n, s.blocks, s.settings); }
}

const isCode = (n: Node) => n.type === 'html' && String(n.settings.code ?? '').trim() !== '';
export const hasCode = (t: Theme): boolean => !!String(t.settings.custom_css ?? '').trim() || Object.values(t.groups).some((nodes) => nodes.some(isCode));
/** Without custom CSS, and without Custom HTML sections: an empty one would draw nothing. */
export const withoutCode = (t: Theme): Theme => ({ ...t, settings: { ...t.settings, custom_css: '' }, groups: Object.fromEntries(Object.entries(t.groups).map(([g, nodes]) => [g, nodes.filter((n) => n.type !== 'html')])) as Theme['groups'] });

/**
 * A theme to give away: without the logo, the favicon, the social links and what only this shop has (its products,
 * collections, blogs, fields). Texts stay as they are.
 */
export function forSharing(theme: Theme): Theme {
  const t = structuredClone(theme);
  eachSetting(t, (s, value, set) => {
    if (s.type === 'products' || s.type === 'collections') set([]);
    else if (s.type === 'collection' || s.type === 'blog' || s.type === 'custom_field' || s.type === 'content_type') set('');
    // A picture of the deployment ("/site/hero.webp") is not in the file.
    else if (s.type === 'image' && typeof value === 'string' && value.startsWith('/')) set('');
  });
  for (const id of ['logo', 'favicon', ...SOCIAL.map(([k]) => k)]) t.settings[id] = '';
  return t;
}

/** What someone should look at before sharing: email addresses in the texts, and whether the shop's name is there. */
export function mentions(theme: Theme, pages: readonly PresetPage[], storeName: string): { emails: string[]; name: boolean } {
  const text = JSON.stringify([theme, pages]);
  return { emails: [...new Set(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [])].slice(0, 10), name: !!storeName.trim() && text.toLowerCase().includes(JSON.stringify(storeName.trim()).slice(1, -1).toLowerCase()) };
}
/** The other sites a theme and its pages link to. */
export function linksOut(theme: Theme, pages: readonly PresetPage[] = []): string[] {
  const out = new Set<string>();
  for (const m of JSON.stringify([theme, pages]).matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) out.add(m[1]!.toLowerCase().replace(/^www\./, ''));
  return [...out].sort();
}
/** The pictures and fonts a theme and its pages use. */
export const assetsOf = (theme: Theme, pages: readonly PresetPage[]): string[] => [...new Set(JSON.stringify([theme, pages]).match(ASSET_KEY) ?? [])];
/** The page addresses a theme links to. */
export const pagesLinked = (theme: Theme): string[] => [...new Set([...JSON.stringify(theme).matchAll(/"\/pages\/([a-z0-9-]{1,80})["#?]/g)].map((m) => m[1]!))];

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(v: string): Uint8Array | null {
  try { const s = atob(v), out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; } catch { return null; }
}

export const writeFile = (f: Omit<ThemeFile, 'theme'> & { theme: Theme }): string =>
  JSON.stringify({ format: FORMAT, version: FILE_VERSION, name: f.name, about: f.about, author: f.author, made_with: f.madeWith, theme: f.theme, pages: f.pages.map((p) => ({ handle: p.handle, title: p.title, template: p.template, body: p.body, seo_description: p.seoDescription })), assets: f.assets });
export const fileName = (name: string) => `${name.normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 50) || 'theme'}.bitpify-theme.json`;

export function readFile(text: string): { ok: true; file: ThemeFile } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  let raw: any;
  try { raw = JSON.parse(text); } catch { return no('That is not a theme file.'); }
  if (!raw || typeof raw !== 'object' || raw.format !== FORMAT || !raw.theme || typeof raw.theme !== 'object') return no('That is not a theme file.');
  if (!Number.isInteger(raw.version) || raw.version < 1) return no('That is not a theme file.');
  if (raw.version > FILE_VERSION) return no('This theme file was made with a newer Bitpify. Update your shop first.');
  const assets: Record<string, string> = {}, whole = new RegExp(`^(?:${ASSET_KEY.source})$`);
  for (const [k, v] of Object.entries(raw.assets && typeof raw.assets === 'object' ? raw.assets : {})) {
    if (!whole.test(k) || typeof v !== 'string') return no('A picture or font in the file has no name that fits. Nothing was added.');
    assets[k] = v;
  }
  if (Object.keys(assets).length > FILE_LIMITS.assets) return no(`A theme file can hold up to ${FILE_LIMITS.assets} pictures and fonts.`);
  return { ok: true, file: { name: line(raw.name, FILE_LIMITS.name) || 'Theme from a file', about: line(raw.about, FILE_LIMITS.about), author: line(raw.author, FILE_LIMITS.author), madeWith: line(raw.made_with, 20), theme: raw.theme, assets, pages: readPages(raw.pages) } };
}

/** The pages of a file or of the library; ones that don't fit are left out. */
export function readPages(raw: unknown): PresetPage[] {
  const out: PresetPage[] = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    const handle = typeof p?.handle === 'string' ? p.handle : '', title = line(p?.title, 120);
    if (!isValidSlug(handle) || handle.length > 80 || RESERVED_HANDLES.has(handle) || !title || out.some((x) => x.handle === handle) || out.length >= FILE_LIMITS.pages) continue;
    out.push({ handle, label: title, title, template: typeof p.template === 'string' && /^[a-z0-9-]{1,24}$/.test(p.template) ? p.template : '', body: (typeof p.body === 'string' ? p.body : '').replace(/\r\n?/g, '\n').slice(0, FILE_LIMITS.body), seoDescription: line(p.seo_description ?? p.seoDescription, 320) });
  }
  return out;
}

/** The names of the sections a file has and this version of Bitpify doesn't. */
export function unknownSections(raw: unknown): string[] {
  const groups = (raw as { groups?: unknown } | null)?.groups, out = new Set<string>();
  for (const [g, nodes] of Object.entries(groups && typeof groups === 'object' ? groups : {})) for (const n of Array.isArray(nodes) ? nodes : []) {
    const type = n && typeof n === 'object' ? (n as { type?: unknown }).type : null;
    if (typeof type === 'string' && !(Object.hasOwn(SECTIONS, type) && SECTIONS[type]!.groups.includes(groupKind(g)))) out.add(line(type, 40));
  }
  return [...out].slice(0, 10);
}

/** A picture or font of this shop named in the text of a page. */
const LOCAL_FILE = new RegExp(`(?:/media/|media:)(${ASSET_KEY.source})`, 'g');
/** A file's theme and pages made fit for this shop: `renamed` gives the new key of each stored asset; pictures without one are taken out, also from the pages. */
export function fit(file: Pick<ThemeFile, 'theme' | 'pages'>, renamed: ReadonlyMap<string, string>, base: Theme): { theme: Theme; pages: PresetPage[] } {
  const swap = (s: string) => s.replace(ASSET_KEY, (k) => renamed.get(k) ?? k);
  const theme = normalizeTheme(JSON.parse(swap(JSON.stringify(file.theme))), base), known = new Set(renamed.values());
  eachSetting(theme, (s, value, set) => { if (s.type === 'image' && typeof value === 'string' && value.startsWith('media:') && !known.has(value.slice(6))) set(''); });
  // Text set in a font that isn't there falls back to the one the setting starts with.
  const fonts = theme.fonts.filter((f) => known.has(f.ref.slice(6)));
  const clean = fonts.length === theme.fonts.length ? theme : normalizeTheme({ ...theme, fonts }, base);
  const templates = new Set(clean.pageTemplates.map((t) => t.id));
  return { theme: clean, pages: file.pages.map((p) => ({ ...p, body: swap(p.body).replace(LOCAL_FILE, (all, k: string) => (known.has(k) ? all : '')), template: templates.has(p.template) ? p.template : '' })) };
}

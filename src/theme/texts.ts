// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The texts of a theme that visitors read, and the theme with them translated (core/textTranslations.ts). */
import type { D1Database } from '@cloudflare/workers-types';
import { hasWords, readTexts, type TextDef } from '../core/textTranslations.ts';
import { contentLang, contentShowsMachine } from '../i18n/index.ts';
import { groupKind, SECTIONS, THEME_SETTINGS, type Group, type Link, type Node, type Setting, type Theme } from './schema.ts';

const GROUP_NAMES: Record<string, string> = {
  header: 'Header', home: 'Home page', product: 'Product pages', collection: 'Collection pages', page: 'Pages', footer: 'Footer', password: 'Password page',
};

/** Read by people and written by the shop. Code, commands and tags mean the same in every language. */
const translatable = (d: Setting): d is Extract<Setting, { type: 'text' | 'textarea' }> => (d.type === 'text' || d.type === 'textarea') && !d.same;

/** Calls `each` for every text of a node's settings; what it returns takes the text's place. */
function mapSettings(defs: readonly Setting[], settings: Record<string, any>, each: (text: string, d: { label: string; max: number; multiline: boolean; ownerOnly: boolean }) => string): Record<string, any> {
  let out = settings;
  const set = (id: string, v: unknown) => { if (out === settings) out = { ...settings }; out[id] = v; };
  for (const d of defs) {
    const v = settings[d.id];
    if (translatable(d)) {
      if (typeof v !== 'string' || !v.trim()) continue;
      const to = each(v, { label: d.label, max: d.max ?? 2000, multiline: d.type === 'textarea', ownerOnly: d.type === 'textarea' && !!d.ownerOnly });
      if (to !== v) set(d.id, to);
    } else if (d.type === 'links' && Array.isArray(v)) {
      const walk = (list: Link[]): Link[] => list.map((l) => {
        const label = each(l.label, { label: `${d.label}: link`, max: 60, multiline: false, ownerOnly: false });
        return { ...l, label, ...(l.links ? { links: walk(l.links) } : {}) };
      });
      set(d.id, walk(v));
    }
  }
  return out;
}

type Each = (text: string, d: { where: string; label: string; max: number; multiline: boolean; ownerOnly: boolean }) => string;

function mapTheme(theme: Theme, each: Each): Theme {
  const node = (n: Node, where: string): Node => {
    const schema = SECTIONS[n.type];
    if (!schema) return n;
    return {
      ...n,
      settings: mapSettings(schema.settings, n.settings, (x, d) => each(x, { ...d, where: `${where}: ${schema.name}` })),
      ...(n.blocks ? { blocks: n.blocks.map((b) => {
        const s = schema.blocks?.find((x) => x.type === b.type);
        return s ? { ...b, settings: mapSettings(s.settings, b.settings, (x, d) => each(x, { ...d, where: `${where}: ${schema.name}`, label: d.label === s.name ? d.label : `${s.name}: ${d.label}` })) } : b;
      }) } : {}),
    };
  };
  const name = (g: string) => (g.startsWith('page-') ? theme.pageTemplates.find((x) => `page-${x.id}` === g)?.name ?? 'Pages' : GROUP_NAMES[groupKind(g as Group)]);
  return {
    ...theme,
    settings: THEME_SETTINGS.reduce((s, part) => mapSettings(part.settings, s, (x, d) => each(x, { ...d, where: `Theme settings: ${part.name}` })), theme.settings),
    groups: Object.fromEntries(Object.entries(theme.groups).map(([g, list]) => [g, list.map((n) => node(n, name(g)))])),
  };
}

/** Every text of these themes once, in page order. The live theme and its draft share most of theirs. */
export function themeTexts(...themes: readonly Theme[]): TextDef[] {
  const out = new Map<string, TextDef>();
  for (const t of themes) mapTheme(t, (text, d) => { if (hasWords(text) && !out.has(text)) out.set(text, { text, ...d }); return text; });
  return [...out.values()];
}

/** The theme and the store description in the page's language; as they are on the default language and outside the storefront. */
export async function localizeTheme(db: D1Database, theme: Theme, description: string): Promise<{ theme: Theme; description: string }> {
  const lang = contentLang();
  if (!lang) return { theme, description };
  const tr = await readTexts(db, 'theme', [...themeTexts(theme).map((x) => x.text), description], lang, { manualOnly: !contentShowsMachine() });
  return { theme: tr.size ? mapTheme(theme, (text) => tr.get(text) ?? text) : theme, description: tr.get(description) ?? description };
}

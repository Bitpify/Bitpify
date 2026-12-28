// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Translations of the shop's short texts (migrations/0083, docs/i18n.md): product options and values (and so variant
 * names), add-ons, product details, and the text of the theme and its menus. core/translations.ts has the long ones.
 *
 * - Kept by the text, not by where it stands: "Large" is translated once for the whole shop. A text that changes has no
 *   translation until someone gives it one, and gets its old one back when it is changed back.
 * - Only what is shown is translated. Option values are what a variant is found by, so they stay as they are and carry a
 *   label next to them; add-ons and choices are found by their id. Orders keep the default language's words.
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import type { Product } from './catalog.ts';
import type { StoredTranslation } from './translations.ts';
import type { Lang } from '../i18n/languages.ts';

export type TextScope = 'catalog' | 'theme';
/** One text to translate. `where` heads its group on the Translate page, `label` says what it is there. */
export type TextDef = { text: string; where: string; label: string; max: number; multiline?: boolean; ownerOnly?: boolean };

/** Ids bound per query: D1 takes at most 100 parameters. */
const CHUNK = 90;

export async function textHash(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...d.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A figure, a price or a symbol reads the same in every language. */
export const hasWords = (s: string) => /\p{L}/u.test(s);

type Row = { hash: string; text: string; value: string; source: 'manual' | 'machine'; updated_at: number };

async function rowsOf(db: D1Database, scope: TextScope, texts: readonly string[], lang: Lang, manualOnly: boolean): Promise<Row[]> {
  const hashes = await Promise.all([...new Set(texts)].filter(hasWords).map(textHash));
  if (!hashes.length) return [];
  const parts: string[][] = [];
  for (let i = 0; i < hashes.length; i += CHUNK) parts.push(hashes.slice(i, i + CHUNK));
  const res = await db.batch<Row>(parts.map((p) => db.prepare(
    `SELECT hash, text, value, source, updated_at FROM text_translations WHERE scope = ?1 AND lang = ?2${manualOnly ? " AND source = 'manual'" : ''} AND hash IN (${p.map((_, i) => `?${i + 3}`).join(', ')})`,
  ).bind(scope, lang, ...p)));
  return res.flatMap((x) => x.results ?? []);
}

/** text → its translation in `lang`, for the ones that have one. */
export async function readTexts(db: D1Database, scope: TextScope, texts: readonly string[], lang: Lang, opts: { manualOnly?: boolean } = {}): Promise<Map<string, string>> {
  return new Map((await rowsOf(db, scope, texts, lang, !!opts.manualOnly)).map((r) => [r.text, r.value]));
}

// ── Products ─────────────────────────────────────────────────────────────

/** The short texts of a product, each once, in the order the page shows them. */
export function catalogTexts(p: Pick<Product, 'options' | 'addons' | 'specs'>): TextDef[] {
  const out = new Map<string, TextDef>();
  const add = (text: string, where: string, label: string, max = 120) => { if (hasWords(text) && !out.has(text)) out.set(text, { text, where, label, max }); };
  for (const o of p.options) {
    add(o.name, 'Options', 'Option');
    for (const v of o.values) add(v, 'Options', `Value of ${o.name}`);
  }
  for (const a of p.addons ?? []) {
    add(a.name, 'Add-ons', 'Add-on');
    add(a.help, 'Add-ons', `Help text of ${a.name}`, 300);
    for (const c of a.choices) add(c.label, 'Add-ons', `Choice of ${a.name}`);
  }
  for (const s of p.specs) {
    add(s.label, 'Details', 'Detail', 200);
    add(s.value, 'Details', s.label, 400);
  }
  return [...out.values()];
}

/** The product with its short texts in the page's language. What options, variants and add-ons are found by stays. */
export function withCatalogTexts<T extends Product>(p: T, tr: ReadonlyMap<string, string>): T {
  const of = (s: string) => tr.get(s) ?? s;
  if (!catalogTexts(p).some((x) => tr.has(x.text))) return p;
  return {
    ...p,
    options: p.options.map((o) => ({ ...o, label: of(o.name), valueLabels: o.values.map(of) })),
    variants: p.variants.map((v) => ({ ...v, title: v.options.map(of).join(' / ') })),
    specs: p.specs.map((s) => ({ label: of(s.label), value: of(s.value) })),
    ...(p.addons ? { addons: p.addons.map((a) => ({ ...a, name: of(a.name), help: of(a.help), choices: a.choices.map((c) => ({ ...c, label: of(c.label) })) })) } : {}),
  };
}

export async function localizeCatalogTexts(db: D1Database, products: Product[], lang: Lang, manualOnly: boolean): Promise<Product[]> {
  const texts = products.flatMap((p) => catalogTexts(p).map((x) => x.text));
  if (!texts.length) return products;
  const tr = await readTexts(db, 'catalog', texts, lang, { manualOnly });
  return tr.size ? products.map((p) => withCatalogTexts(p, tr)) : products;
}

/** "Proof / 1 oz" as an order recorded it. A value that no longer splits the same way stays as it is. */
export const titleTexts = (title: string | null | undefined): string[] => (title ? title.split(' / ') : []);
export const translateTitle = (title: string, tr: ReadonlyMap<string, string>): string => titleTexts(title).map((x) => tr.get(x) ?? x).join(' / ');

// ── Admin ────────────────────────────────────────────────────────────────

/** What is stored for these texts in one language, by text. */
export async function storedTexts(db: D1Database, scope: TextScope, texts: readonly string[], lang: Lang): Promise<Record<string, StoredTranslation>> {
  return Object.fromEntries((await rowsOf(db, scope, texts, lang, false)).map((r) => [r.text, { value: r.value, source: r.source, updatedAt: r.updated_at }]));
}

/** Everything stored in one scope and language, for Translate missing text. */
export async function allTexts(db: D1Database, scope: TextScope, lang: Lang): Promise<Record<string, StoredTranslation>> {
  const { results } = await db.prepare('SELECT hash, text, value, source, updated_at FROM text_translations WHERE scope = ?1 AND lang = ?2').bind(scope, lang).all<Row>();
  return Object.fromEntries((results ?? []).map((r) => [r.text, { value: r.value, source: r.source, updatedAt: r.updated_at }]));
}

/** Saves what someone wrote; an empty value removes the translation. */
export async function saveTextStatements(db: D1Database, scope: TextScope, lang: Lang, values: ReadonlyMap<string, string>, now = Date.now()): Promise<D1PreparedStatement[]> {
  return Promise.all([...values].map(async ([text, value]) => (value
    ? db.prepare(`INSERT INTO text_translations (scope, lang, hash, text, value, source, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'manual', ?6)
        ON CONFLICT (scope, lang, hash) DO UPDATE SET value = excluded.value, source = 'manual', updated_at = excluded.updated_at`).bind(scope, lang, await textHash(text), text, value, now)
    : db.prepare('DELETE FROM text_translations WHERE scope = ?1 AND lang = ?2 AND hash = ?3').bind(scope, lang, await textHash(text)))));
}

/** Saves machine drafts. One that someone wrote or approved meanwhile is kept. */
export async function machineTextStatements(db: D1Database, scope: TextScope, lang: Lang, values: ReadonlyMap<string, string>, now = Date.now()): Promise<D1PreparedStatement[]> {
  return Promise.all([...values].filter(([, v]) => v).map(async ([text, value]) => db.prepare(
    `INSERT INTO text_translations (scope, lang, hash, text, value, source, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'machine', ?6)
     ON CONFLICT (scope, lang, hash) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE text_translations.source = 'machine'`,
  ).bind(scope, lang, await textHash(text), text, value, now)));
}

export async function approveTextStatements(db: D1Database, scope: TextScope, lang: Lang, texts: readonly string[], now = Date.now()): Promise<D1PreparedStatement[]> {
  return Promise.all(texts.map(async (text) => db.prepare(
    "UPDATE text_translations SET source = 'manual', updated_at = ?4 WHERE scope = ?1 AND lang = ?2 AND hash = ?3 AND source = 'machine'",
  ).bind(scope, lang, await textHash(text), now)));
}

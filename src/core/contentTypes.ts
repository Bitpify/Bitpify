// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Content types (Content → Content types, migrations/0099): content written once and used in many places, such as size guides,
 * makers or ingredients. A type has fields; its entries fill them in. A custom field of a product or collection points to entries
 * (core/customFields.ts), the theme's Content section lists them, and a type can give every entry a page, /info/<type>/<entry>.
 * Every value goes through `parseEntryValue`; the storefront draws it as text, or through the Markdown renderer, never as HTML.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { contentLang, contentShowsMachine, type Lang } from '../i18n/index.ts';
import { FIELD_KEY_RE, FIELD_MAX, keyFromLabel, parseFieldValue, type FieldType, type ParsedValue } from './customFields.ts';
import { hasWords, readTexts, type TextDef } from './textTranslations.ts';

// Written out: customFields.ts reads this file too, so nothing of it can be used before both are loaded.
export const ENTRY_TYPES = [['text', 'Text'], ['long_text', 'Long text'], ['markdown', 'Formatted text'], ['table', 'Table'], ['number', 'Number'], ['yes_no', 'Yes / no'], ['date', 'Date'], ['url', 'Web address']] as const;
export type EntryFieldType = Exclude<FieldType, 'entries'> | 'markdown' | 'table';
export const isEntryType = (v: unknown): v is EntryFieldType => ENTRY_TYPES.some(([x]) => x === v);
export const entryTypeLabel = (t: string) => ENTRY_TYPES.find(([v]) => v === t)?.[1] ?? t;

export type EntryField = { key: string; label: string; type: EntryFieldType };
export type ContentType = { handle: string; name: string; description: string; fields: EntryField[]; pages: boolean; updatedAt: number };
export type Entry = { type: string; handle: string; title: string; image: string | null; fields: Record<string, string>; status: 'published' | 'hidden'; position: number; seoDescription: string; updatedAt: number };

export const CONTENT_LIMITS = { types: 50, fields: 20, entries: 500, name: 60, title: 120, description: 1000, markdown: 20_000, rows: 100, columns: 12, table: 10_000, typeHandle: 40, handle: 60, searched: 1000 };
/** Paths under a type in the admin and on the storefront that are not entries. */
export const RESERVED = new Set(['new', 'edit', 'delete', 'translate', 'all', 'feed']);
const HANDLE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const validHandle = (h: string, max: number) => h.length <= max && HANDLE_RE.test(h) && !RESERVED.has(h);

export const typePath = (type: string) => `/info/${type}`;
export const entryPath = (type: string, handle: string) => `/info/${type}/${handle}`;

// ── Values ───────────────────────────────────────────────────────────────
/** A table as typed or pasted from a spreadsheet: a line per row, tabs or | between cells. The first row heads the columns. */
export function tableRows(v: string): string[][] {
  return v.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (l.includes('\t') ? l.split('\t') : l.replace(/^\||\|$/g, '').split('|')).map((x) => x.replace(/\s+/g, ' ').trim()))
    // The line under the heading that Markdown tables have.
    .filter((r) => !r.every((x) => /^:?-{2,}:?$/.test(x)));
}

export function parseEntryValue(type: EntryFieldType, input: unknown): ParsedValue {
  if (type !== 'markdown' && type !== 'table') return parseFieldValue(type, input);
  // Control characters have no place in either; tabs and line breaks do.
  const v = (typeof input === 'string' ? input : '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n?/g, '\n').trim();
  if (!v) return { ok: true, value: null };
  if (type === 'markdown') return v.length <= CONTENT_LIMITS.markdown ? { ok: true, value: v } : { ok: false, error: `is limited to ${CONTENT_LIMITS.markdown} characters` };
  const rows = tableRows(v), wide = Math.max(0, ...rows.map((r) => r.length));
  if (rows.length < 2) return { ok: false, error: 'needs a first line with the column names and at least one line under it' };
  if (rows.length > CONTENT_LIMITS.rows || wide > CONTENT_LIMITS.columns) return { ok: false, error: `can have up to ${CONTENT_LIMITS.rows} rows and ${CONTENT_LIMITS.columns} columns` };
  const text = rows.map((r) => r.join(' | ')).join('\n');
  return text.length <= CONTENT_LIMITS.table ? { ok: true, value: text } : { ok: false, error: `is limited to ${CONTENT_LIMITS.table} characters` };
}

/** The fields of a type, read back or sent by the form. Ones that make no sense are left out. */
export function readFields(raw: unknown): EntryField[] {
  const out: EntryField[] = [];
  for (const x of Array.isArray(raw) ? raw : []) {
    if (!x || typeof x !== 'object') continue;
    const { key, label, type } = x as Record<string, unknown>, name = typeof label === 'string' ? label.replace(/\s+/g, ' ').trim().slice(0, FIELD_MAX.label) : '';
    if (!name || !isEntryType(type) || out.length >= CONTENT_LIMITS.fields) continue;
    // A key of its own, taken from the name when there is none yet.
    const base = typeof key === 'string' && FIELD_KEY_RE.test(key) ? key : keyFromLabel(name) || 'field';
    let k = base;
    for (let i = 2; out.some((o) => o.key === k); i++) k = `${base.slice(0, 36)}_${i}`;
    out.push({ key: k, label: name, type });
  }
  return out;
}

// ── Database ─────────────────────────────────────────────────────────────
type TypeRow = { handle: string; name: string; description: string; fields: string; pages: number; updated_at: number };
type EntryRow = { type: string; handle: string; title: string; image: string | null; fields: string; status: 'published' | 'hidden'; position: number; seo_description: string; updated_at: number };
const json = (s: string): unknown => { try { return JSON.parse(s); } catch { return null; } };
const toType = (r: TypeRow): ContentType => ({ handle: r.handle, name: r.name, description: r.description, fields: readFields(json(r.fields)), pages: !!r.pages, updatedAt: r.updated_at });
/** Values by field key, with nothing inherited: a field may be called "constructor". */
const own = (list: [string, string][]): Record<string, string> => Object.assign(Object.create(null), Object.fromEntries(list));
const toEntry = (r: EntryRow): Entry => {
  const f = json(r.fields);
  return { type: r.type, handle: r.handle, title: r.title, image: r.image, fields: own(f && typeof f === 'object' ? Object.entries(f).filter((x): x is [string, string] => typeof x[1] === 'string') : []), status: r.status, position: r.position, seoDescription: r.seo_description, updatedAt: r.updated_at };
};
const rows = async <T>(db: D1Database, sql: string, ...args: unknown[]) => (await db.prepare(sql).bind(...args).all<T>()).results ?? [];

export const loadTypes = async (db: D1Database): Promise<ContentType[]> => (await rows<TypeRow>(db, 'SELECT * FROM content_types ORDER BY name COLLATE NOCASE, handle')).map(toType);
export const getType = async (db: D1Database, handle: string): Promise<ContentType | null> => { const r = await db.prepare('SELECT * FROM content_types WHERE handle = ?1').bind(handle).first<TypeRow>(); return r ? toType(r) : null; };
const ORDER = 'ORDER BY position, title COLLATE NOCASE, handle';
/** Entries as the admin edits them. */
export const loadEntries = async (db: D1Database, type?: string): Promise<Entry[]> =>
  (await (type === undefined ? rows<EntryRow>(db, `SELECT * FROM content_entries ${ORDER}`) : rows<EntryRow>(db, `SELECT * FROM content_entries WHERE type = ?1 ${ORDER}`, type))).map(toEntry);
export const getEntry = async (db: D1Database, type: string, handle: string): Promise<Entry | null> => { const r = await db.prepare('SELECT * FROM content_entries WHERE type = ?1 AND handle = ?2').bind(type, handle).first<EntryRow>(); return r ? toEntry(r) : null; };

/** Handle and title of every entry, for the choices of a custom field. */
export const entryChoices = async (db: D1Database, types: readonly string[]): Promise<Map<string, { handle: string; title: string; hidden: boolean }[]>> => {
  const out = new Map<string, { handle: string; title: string; hidden: boolean }[]>(types.map((t) => [t, []]));
  for (const r of await rows<{ type: string; handle: string; title: string; status: string }>(db, `SELECT type, handle, title, status FROM content_entries WHERE type IN (SELECT value FROM json_each(?1)) ${ORDER}`, JSON.stringify([...new Set(types)]))) out.get(r.type)?.push({ handle: r.handle, title: r.title, hidden: r.status === 'hidden' });
  return out;
};

// ── Storefront ───────────────────────────────────────────────────────────
export type ShownEntry = Entry & { of: ContentType };

/** What of a type and its entries can be translated (each text once for the whole shop, core/textTranslations.ts). */
export function typeTexts(t: ContentType): TextDef[] {
  return [{ text: t.name, where: 'Content type', label: 'Name', max: 60 }, { text: t.description, where: 'Content type', label: 'Description', max: CONTENT_LIMITS.description, multiline: true },
    ...t.fields.map((f) => ({ text: f.label, where: 'Content type', label: 'Field', max: 60 }))].filter((x) => hasWords(x.text));
}
const TRANSLATED = new Set<EntryFieldType>(['text', 'long_text', 'markdown', 'table']);
export function entryTexts(e: Entry, t: ContentType): TextDef[] {
  return [{ text: e.title, where: 'Entry', label: 'Title', max: CONTENT_LIMITS.title }, { text: e.seoDescription, where: 'Entry', label: 'Search description', max: 320, multiline: true },
    ...t.fields.filter((f) => TRANSLATED.has(f.type) && e.fields[f.key]).map((f) => ({ text: e.fields[f.key]!, where: 'Entry', label: f.label, max: f.type === 'markdown' ? CONTENT_LIMITS.markdown : f.type === 'table' ? CONTENT_LIMITS.table : FIELD_MAX[f.type as 'text' | 'long_text'], multiline: f.type !== 'text' }))]
    .filter((x) => hasWords(x.text));
}

/** The same types and entries with their texts in the page's language. */
async function inLanguage(db: D1Database, types: ContentType[], entries: Entry[], lang: Lang | null = contentLang()): Promise<{ types: ContentType[]; entries: Entry[] }> {
  if (!lang) return { types, entries };
  const by = new Map(types.map((t) => [t.handle, t])), tr = await readTexts(db, 'catalog', [...types.flatMap(typeTexts), ...entries.flatMap((e) => (by.get(e.type) ? entryTexts(e, by.get(e.type)!) : []))].map((x) => x.text), lang, { manualOnly: !contentShowsMachine() });
  if (!tr.size) return { types, entries };
  const of = (s: string) => tr.get(s) ?? s;
  return {
    types: types.map((t) => ({ ...t, name: of(t.name), description: of(t.description), fields: t.fields.map((f) => ({ ...f, label: of(f.label) })) })),
    entries: entries.map((e) => ({ ...e, title: of(e.title), seoDescription: of(e.seoDescription), fields: own(Object.entries(e.fields).map(([k, v]) => [k, TRANSLATED.has(by.get(e.type)?.fields.find((f) => f.key === k)?.type ?? 'number') ? of(v) : v])) })),
  };
}

const WITH_PAGES = 'AND type IN (SELECT handle FROM content_types WHERE pages = 1)';
/** Type, handle and title of every entry with a page of its own, without its text: for lists of links. */
export const linkedEntries = (db: D1Database): Promise<{ type: string; handle: string; title: string }[]> =>
  rows(db, `SELECT type, handle, title FROM content_entries WHERE status = 'published' ${WITH_PAGES} ${ORDER}`);

/** Published entries with their type, in the page's language: of `type`, or the ones named by `wanted`, or all; with `limit`, the ones changed last. */
export async function shownEntries(db: D1Database, q: { type?: string; wanted?: readonly { type: string; handle: string }[]; withPages?: boolean; limit?: number }): Promise<ShownEntry[]> {
  if (q.wanted && !q.wanted.length) return [];
  const paged = q.withPages ? WITH_PAGES : '';
  const found = (await (q.wanted
    ? rows<EntryRow>(db, `SELECT e.* FROM content_entries e JOIN json_each(?1) j ON e.type = json_extract(j.value, '$.type') AND e.handle = json_extract(j.value, '$.handle') WHERE e.status = 'published'`, JSON.stringify(q.wanted.map(({ type, handle }) => ({ type, handle }))))
    : rows<EntryRow>(db, `SELECT * FROM content_entries WHERE status = 'published' ${paged} ${q.type === undefined ? '' : 'AND type = ?1'} ${q.limit ? 'ORDER BY updated_at DESC, handle' : ORDER} LIMIT ${q.limit ?? CONTENT_LIMITS.types * CONTENT_LIMITS.entries}`, ...(q.type === undefined ? [] : [q.type])))).map(toEntry);
  if (!found.length) return [];
  const used = new Set(found.map((e) => e.type)), types = (await loadTypes(db)).filter((t) => used.has(t.handle) && (!q.withPages || t.pages));
  const l = await inLanguage(db, types, found.filter((e) => types.some((t) => t.handle === e.type))), by = new Map(l.types.map((t) => [t.handle, t]));
  return l.entries.map((e) => ({ ...e, of: by.get(e.type)! }));
}
/** A type that has pages, in the page's language. */
export async function shownType(db: D1Database, handle: string): Promise<ContentType | null> {
  const t = await getType(db, handle);
  return t?.pages ? (await inLanguage(db, [t], [])).types[0]! : null;
}

/** The products or collections whose custom fields point to this entry. */
export async function usersOf(db: D1Database, type: string, handle: string): Promise<{ resource: 'product' | 'collection'; id: string }[]> {
  return rows<{ resource: 'product' | 'collection'; id: string }>(db, `SELECT DISTINCT v.resource, v.entity_id AS id FROM custom_field_defs d JOIN custom_field_values v ON v.resource = d.resource AND v.key = d.key
    WHERE d.content_type = ?1 AND instr(',' || v.value || ',', ',' || ?2 || ',') > 0 ORDER BY 1 DESC, 2`, type, handle);
}
/** Plain words of an entry, for search and descriptions. */
export const entryText = (e: Entry, t: ContentType): string => t.fields.filter((f) => TRANSLATED.has(f.type)).map((f) => e.fields[f.key] ?? '').filter(Boolean).join('\n');

/** Where to start: types filled in, to change and save. */
export const TYPE_STARTS: Record<string, { label: string; type: Pick<ContentType, 'name' | 'description' | 'pages' | 'fields'> }> = {
  sizes: { label: 'Size guides', type: { name: 'Size guides', description: '', pages: false, fields: [{ key: 'intro', label: 'How to measure', type: 'long_text' }, { key: 'sizes', label: 'Sizes', type: 'table' }] } },
  makers: { label: 'Makers', type: { name: 'Makers', description: 'The people behind our products.', pages: true, fields: [{ key: 'place', label: 'Place', type: 'text' }, { key: 'story', label: 'Story', type: 'markdown' }, { key: 'website', label: 'Website', type: 'url' }] } },
  materials: { label: 'Ingredients or materials', type: { name: 'Materials', description: '', pages: true, fields: [{ key: 'about', label: 'About', type: 'long_text' }, { key: 'care', label: 'Care', type: 'long_text' }, { key: 'origin', label: 'Origin', type: 'text' }] } },
  faq: { label: 'Questions and answers', type: { name: 'Questions', description: '', pages: false, fields: [{ key: 'answer', label: 'Answer', type: 'markdown' }] } },
};

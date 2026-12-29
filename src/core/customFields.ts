// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Custom fields (migrations/0065_custom_fields.sql): extra typed fields the owner defines for products and
 * collections. `parseFieldValue` is the only way a value gets into the database (the product and collection forms and
 * the CSV import all go through it); the storefront renders values as text and checks a web address again before
 * making it a link (views/customFields.tsx).
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { contentLang, contentShowsMachine } from '../i18n/index.ts';
import { hasWords, readTexts, type TextDef } from './textTranslations.ts';
import { entryChoices, shownEntries, type ShownEntry } from './contentTypes.ts';

export type FieldResource = 'product' | 'collection';
export const FIELD_RESOURCES: readonly FieldResource[] = ['product', 'collection'];
export const FIELD_TYPES = [
  ['text', 'Text'], ['long_text', 'Long text'], ['number', 'Number'], ['yes_no', 'Yes / no'], ['date', 'Date'], ['url', 'Web address'], ['entries', 'Content entries'],
] as const;
export type FieldType = (typeof FIELD_TYPES)[number][0];
export const fieldTypeLabel = (type: string) => FIELD_TYPES.find(([v]) => v === type)?.[1] ?? type;

export const MAX_FIELDS_PER_RESOURCE = 30;
export const FIELD_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const FIELD_MAX = { label: 60, text: 200, long_text: 5000, url: 500 } as const;
/** Entries one field can point to. */
export const MAX_ENTRIES = 20;

/** `content`: of an 'entries' field, the content type it points to (core/contentTypes.ts) and what can be chosen. */
export type FieldDef = { resource: FieldResource; key: string; label: string; type: FieldType; show: boolean; position: number; content?: { type: string; choices: { handle: string; title: string; hidden: boolean }[] } };
/** `entries`: of an 'entries' field, the published ones, in the order they were chosen. */
export type FieldValue = Omit<FieldDef, 'content'> & { value: string; entries?: ShownEntry[] };

export const isFieldType = (v: unknown): v is FieldType => FIELD_TYPES.some(([x]) => x === v);
export const isFieldResource = (v: unknown): v is FieldResource => v === 'product' || v === 'collection';

/** "Metal purity (%)" → "metal_purity"; '' when nothing usable is left. */
export function keyFromLabel(label: string): string {
  return label.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+/, '').slice(0, 40).replace(/_+$/, '');
}

// ── Values ───────────────────────────────────────────────────────────────

/**
 * A web address a visitor may be sent to, or null. http and https with a real host and no user name or password, or a
 * path of this shop ("/pages/care"). Everything else (javascript:, data:, //other.example, backslashes, spaces and
 * control characters, which browsers strip or rewrite) is refused.
 */
export function safeFieldUrl(v: string): string | null {
  if (!v || v.length > FIELD_MAX.url || /[\u0000- \u007f-\u009f\\\u2028\u2029]/.test(v)) return null;
  if (v.startsWith('/')) return v.startsWith('//') ? null : v;
  if (!/^https?:\/\/[^/]/i.test(v)) return null;
  try {
    const u = new URL(v);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname || u.username || u.password) return null;
    return u.href.length <= FIELD_MAX.url ? u.href : null;
  } catch {
    return null;
  }
}

const isDate = (v: string) => {
  const m = v.match(/^([1-9]\d{3})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
};

export type ParsedValue = { ok: true; value: string | null } | { ok: false; error: string };

/** What was typed (or read from a file) → the value to store. Empty → null (the field is cleared). Too long is refused, never cut. */
export function parseFieldValue(type: FieldType, input: unknown, choices?: readonly { handle: string }[]): ParsedValue {
  const raw = typeof input === 'string' ? input : '';
  // Control characters have no place in any field; tabs and line breaks are handled per type.
  const clean = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  const v = type === 'long_text' ? clean.replace(/\r\n?/g, '\n').trim() : clean.replace(/\s+/g, ' ').trim();
  if (!v) return { ok: true, value: null };
  const ok = (value: string): ParsedValue => ({ ok: true, value });
  const no = (error: string): ParsedValue => ({ ok: false, error });
  switch (type) {
    case 'entries': {
      const list = [...new Set(v.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))];
      if (!list.length) return { ok: true, value: null };
      const bad = list.find((x) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x) || (choices && !choices.some((k) => k.handle === x)));
      if (bad) return no(`has no entry “${bad.slice(0, 60)}”. Write the last part of the entry’s address, with commas between several`);
      return list.length <= MAX_ENTRIES ? ok(list.join(',')) : no(`can hold up to ${MAX_ENTRIES} entries`);
    }
    case 'text': return v.length <= FIELD_MAX.text ? ok(v) : no(`is limited to ${FIELD_MAX.text} characters`);
    case 'long_text': return v.length <= FIELD_MAX.long_text ? ok(v) : no(`is limited to ${FIELD_MAX.long_text} characters`);
    case 'number': {
      const m = v.match(/^(-?)(\d{1,15})(?:\.(\d{1,6}))?$/);
      const whole = m ? m[2].replace(/^0+(?=\d)/, '') : '';
      const frac = (m?.[3] ?? '').replace(/0+$/, '');
      // 15 digits is what a number keeps exactly.
      if (!m || whole.length + frac.length > 15) return no('must be a number like 12 or 0.5 (a dot for decimals, at most 15 digits)');
      const n = frac ? `${whole}.${frac}` : whole;
      return ok(m[1] && n !== '0' ? `-${n}` : n);
    }
    case 'yes_no': {
      const x = v.toLowerCase();
      if (x === 'yes' || x === 'true' || x === '1') return ok('1');
      if (x === 'no' || x === 'false' || x === '0') return ok('0');
      return no('must be yes or no');
    }
    case 'date': return isDate(v) ? ok(v) : no('must be a date like 2027-03-31');
    case 'url': {
      // The raw text, so a space or line break inside the address is refused rather than tidied away.
      const u = safeFieldUrl(raw.trim());
      return u ? ok(u) : no('must be a web address starting with https:// or http://, or a path of this shop like /pages/care');
    }
  }
}

/** A stored value as it is written in a CSV file or an admin input. */
export const fieldInputValue = (type: FieldType, value: string | undefined): string =>
  value === undefined ? '' : type === 'yes_no' ? (value === '1' ? 'yes' : 'no') : type === 'entries' ? value.replaceAll(',', ', ') : value;

/**
 * The custom fields of a submitted product or collection form (inputs named cf_<key>). Only the inputs that were sent
 * are applied, so a field added after the page was opened is left alone.
 */
export function parseFieldForm(defs: readonly FieldDef[], body: Record<string, unknown>): { ok: true; values: Record<string, string | null> } | { ok: false; error: string } {
  const values: Record<string, string | null> = {};
  for (const d of defs) {
    const sent = body[`cf_${d.key}`];
    if (typeof sent !== 'string') continue;
    const r = parseFieldValue(d.type, sent, d.content?.choices);
    if (!r.ok) return { ok: false, error: `“${d.label}” ${r.error}.` };
    values[d.key] = r.value;
  }
  return { ok: true, values };
}

// ── Database ─────────────────────────────────────────────────────────────
// An 'entries' field is stored as text with the type it points to: the table's CHECK has the older types only.
type DefRow = { resource: FieldResource; key: string; label: string; type: FieldType; show_on_page: number; position: number; content_type: string | null };
const toDef = (r: DefRow): FieldDef => ({ resource: r.resource, key: r.key, label: r.label, type: r.content_type ? 'entries' : r.type, show: !!r.show_on_page, position: r.position });

export async function loadFieldDefs(db: D1Database, resource?: FieldResource): Promise<FieldDef[]> {
  const stmt = resource
    ? db.prepare('SELECT * FROM custom_field_defs WHERE resource = ?1 ORDER BY position, created_at, key').bind(resource)
    : db.prepare('SELECT * FROM custom_field_defs ORDER BY resource DESC, position, created_at, key');
  const rows = (await stmt.all<DefRow>()).results ?? [], types = rows.flatMap((r) => (r.content_type ? [r.content_type] : []));
  const choices = types.length ? await entryChoices(db, types) : null;
  return rows.map((r) => ({ ...toDef(r), ...(r.content_type ? { content: { type: r.content_type, choices: choices!.get(r.content_type) ?? [] } } : {}) }));
}

const WORDS: readonly FieldType[] = ['text', 'long_text'];
/** The names of fields and what they say, each translated once for the whole shop (core/textTranslations.ts). */
export function fieldTexts(fields: readonly Pick<FieldValue, 'label' | 'type' | 'value'>[]): TextDef[] {
  return fields.flatMap((f) => [{ text: f.label, where: 'Custom fields', label: 'Name of the field', max: FIELD_MAX.label },
    ...(WORDS.includes(f.type) ? [{ text: f.value, where: 'Custom fields', label: f.label, max: f.type === 'text' ? FIELD_MAX.text : FIELD_MAX.long_text, multiline: f.type === 'long_text' }] : [])]).filter((x) => hasWords(x.text));
}
async function inLanguage(db: D1Database, fields: FieldValue[], lang = contentLang()): Promise<FieldValue[]> {
  if (!lang || !fields.length) return fields;
  const tr = await readTexts(db, 'catalog', fieldTexts(fields).map((x) => x.text), lang, { manualOnly: !contentShowsMachine() }), of = (s: string) => tr.get(s) ?? s;
  return tr.size ? fields.map((f) => ({ ...f, label: of(f.label), value: WORDS.includes(f.type) ? of(f.value) : f.value })) : fields;
}
/** Every field filled in on products and collections, for the texts to translate. */
export async function allFieldTexts(db: D1Database): Promise<TextDef[]> {
  const { results } = await db.prepare('SELECT d.label, d.type, v.value FROM custom_field_values v JOIN custom_field_defs d ON d.resource = v.resource AND d.key = v.key WHERE d.content_type IS NULL UNION SELECT label, \'number\', \'\' FROM custom_field_defs').all<{ label: string; type: FieldType; value: string }>();
  return fieldTexts(results ?? []);
}

/** One entity's filled fields, in the owner's order: what a product or collection page shows. */
export async function entityFields(db: D1Database, resource: FieldResource, id: string): Promise<FieldValue[]> {
  const { results } = await db.prepare(
    `SELECT d.resource, d.key, d.label, d.type, d.show_on_page, d.position, d.content_type, v.value FROM custom_field_values v
       JOIN custom_field_defs d ON d.resource = v.resource AND d.key = v.key
      WHERE v.resource = ?1 AND v.entity_id = ?2 ORDER BY d.position, d.created_at, d.key`,
  ).bind(resource, id).all<DefRow & { value: string }>();
  const rows = results ?? [], wanted = rows.flatMap((r) => (r.content_type ? r.value.split(',').map((handle) => ({ type: r.content_type!, handle })) : []));
  const entries = new Map((await shownEntries(db, { wanted })).map((e) => [`${e.type}/${e.handle}`, e]));
  return inLanguage(db, rows.map((r) => ({ ...toDef(r), value: r.value, ...(r.content_type ? { entries: r.value.split(',').flatMap((h) => entries.get(`${r.content_type}/${h}`) ?? []) } : {}) }))
    // Nothing published in it: the page doesn't show an empty field.
    .filter((f) => !f.entries || f.entries.length > 0));
}

export async function fieldValuesOf(db: D1Database, resource: FieldResource, id: string): Promise<Record<string, string>> {
  const { results } = await db.prepare('SELECT v.key, v.value FROM custom_field_values v JOIN custom_field_defs d ON d.resource = v.resource AND d.key = v.key WHERE v.resource = ?1 AND v.entity_id = ?2').bind(resource, id).all<{ key: string; value: string }>();
  return Object.fromEntries((results ?? []).map((r) => [r.key, r.value]));
}

/** Every value of one kind of entity: id → key → value (CSV export). */
export async function allFieldValues(db: D1Database, resource: FieldResource): Promise<Map<string, Record<string, string>>> {
  const { results } = await db.prepare('SELECT entity_id, key, value FROM custom_field_values WHERE resource = ?1')
    .bind(resource).all<{ entity_id: string; key: string; value: string }>();
  const out = new Map<string, Record<string, string>>();
  for (const r of results ?? []) {
    const row = out.get(r.entity_id) ?? {};
    row[r.key] = r.value;
    out.set(r.entity_id, row);
  }
  return out;
}

/** Statements that save these values (null clears one). A field deleted meanwhile is skipped, not recreated. */
export function fieldStatements(db: D1Database, resource: FieldResource, id: string, values: Record<string, string | null>, now = Date.now()): D1PreparedStatement[] {
  return Object.entries(values).map(([key, value]) => value === null
    ? db.prepare('DELETE FROM custom_field_values WHERE resource = ?1 AND entity_id = ?2 AND key = ?3').bind(resource, id, key)
    : db.prepare(`INSERT INTO custom_field_values (resource, entity_id, key, value, updated_at)
        SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM custom_field_defs WHERE resource = ?1 AND key = ?3)
        ON CONFLICT (resource, entity_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(resource, id, key, value, now));
}

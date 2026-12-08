// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Content translations (migrations/0056_translations.sql, docs/i18n.md): the shop's own text (products, collections,
 * pages, blogs and posts, policies) in the languages other than the default. The default language's text stays in each
 * entity's own table. On a storefront page in another language the content loaders lay the translated fields over the
 * stored ones (`localize`); a field with no translation shows the default language's text.
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { contentLang, contentShowsMachine, isLang, type Lang } from '../i18n/index.ts';

export type Entity = 'product' | 'collection' | 'page' | 'blog' | 'article' | 'policy';
export type FieldDef = { field: string; label: string; max: number; multiline?: boolean; markdown?: boolean };

/**
 * What can be translated, per entity. `field` is the property name on the loaded object (Product, Collection, Page…),
 * and the `field` column of a translation row. Limits match the admin's own for each field.
 */
export const TRANSLATABLE: Record<Entity, readonly FieldDef[]> = {
  product: [
    { field: 'name', label: 'Name', max: 120 },
    { field: 'description', label: 'Description', max: 5000, multiline: true },
    { field: 'preorderNote', label: 'Pre-order note', max: 120 },
    { field: 'seoTitle', label: 'Search title', max: 70 },
    { field: 'seoDescription', label: 'Search description', max: 320, multiline: true },
  ],
  collection: [
    { field: 'title', label: 'Title', max: 120 },
    { field: 'description', label: 'Description', max: 5000, multiline: true },
    { field: 'seoTitle', label: 'Search title', max: 70 },
    { field: 'seoDescription', label: 'Search description', max: 320, multiline: true },
  ],
  page: [
    { field: 'title', label: 'Title', max: 120 },
    { field: 'body', label: 'Text', max: 100_000, multiline: true, markdown: true },
    { field: 'seoTitle', label: 'Search title', max: 120 },
    { field: 'seoDescription', label: 'Search description', max: 400, multiline: true },
  ],
  blog: [{ field: 'title', label: 'Title', max: 120 }],
  article: [
    { field: 'title', label: 'Title', max: 160 },
    { field: 'excerpt', label: 'Excerpt', max: 1000, multiline: true },
    { field: 'body', label: 'Text', max: 100_000, multiline: true, markdown: true },
    { field: 'seoTitle', label: 'Search title', max: 120 },
    { field: 'seoDescription', label: 'Search description', max: 400, multiline: true },
  ],
  policy: [{ field: 'body', label: 'Text', max: 100_000, multiline: true, markdown: true }],
};

/** A translation row's id is at most 80 characters: slugs and handles are capped at 80 by their tables' CHECKs (0006, 0009, 0011). */
const validId = (id: string) => id.length >= 1 && id.length <= 80;

/** Ids bound per query (D1 caps bound parameters at 100): a long list is read in chunks, in one batch. */
const CHUNK = 90;

/**
 * Translations of `ids` in `lang`: id → field → value. Empty values are never stored, so every value here is shown.
 * `manualOnly` leaves out machine translations nobody has approved (the machine_translation_approval setting).
 */
export async function readTranslations(db: D1Database, entity: Entity, ids: readonly string[], lang: Lang, opts: { manualOnly?: boolean } = {}): Promise<Map<string, Record<string, string>>> {
  const wanted = [...new Set(ids)].filter(validId);
  const out = new Map<string, Record<string, string>>();
  if (!wanted.length) return out;
  const chunks: string[][] = [];
  for (let i = 0; i < wanted.length; i += CHUNK) chunks.push(wanted.slice(i, i + CHUNK));
  const read = await db.batch<{ entity_id: string; field: string; value: string }>(chunks.map((ids) =>
    db.prepare(`SELECT entity_id, field, value FROM translations WHERE entity = ?1 AND lang = ?2${opts.manualOnly ? " AND source = 'manual'" : ''} AND entity_id IN (${ids.map((_, i) => `?${i + 3}`).join(', ')})`)
      .bind(entity, lang, ...ids)));
  const fields = new Set(TRANSLATABLE[entity].map((f) => f.field));
  for (const r of read.flatMap((x) => x.results ?? [])) {
    if (!fields.has(r.field) || !r.value.trim()) continue;
    const row = out.get(r.entity_id) ?? {};
    row[r.field] = r.value;
    out.set(r.entity_id, row);
  }
  return out;
}

/**
 * `items` with their translated fields in `lang` (by default the page's content language, null on the default
 * language and outside the storefront, which returns `items` untouched). Never changes ids, prices, statuses or any
 * field that is not translatable. A product whose name is translated keeps its own name in `sourceName`.
 */
export async function localize<T extends object>(db: D1Database, entity: Entity, items: T[], idOf: (x: T) => string, lang: Lang | null = contentLang()): Promise<T[]> {
  if (!lang || !items.length) return items;
  const tr = await readTranslations(db, entity, items.map(idOf), lang, { manualOnly: !contentShowsMachine() });
  if (!tr.size) return items;
  return items.map((x) => {
    const values = tr.get(idOf(x));
    if (!values) return x;
    const out = { ...x } as Record<string, unknown>;
    for (const { field } of TRANSLATABLE[entity]) if (field in values && typeof out[field] === 'string') out[field] = values[field];
    if (entity === 'product' && values.name !== undefined) out.sourceName = (x as { name?: string }).name;
    return out as T;
  });
}

/** One item, or null. */
export async function localizeOne<T extends object>(db: D1Database, entity: Entity, item: T | null, idOf: (x: T) => string): Promise<T | null> {
  return item ? (await localize(db, entity, [item], idOf))[0] : null;
}

// ── Admin ────────────────────────────────────────────────────────────────

export type StoredTranslation = { value: string; source: 'manual' | 'machine'; updatedAt: number };

/** Every translation of one entity: lang → field → stored value. */
export async function entityTranslations(db: D1Database, entity: Entity, id: string): Promise<Partial<Record<Lang, Record<string, StoredTranslation>>>> {
  const out: Partial<Record<Lang, Record<string, StoredTranslation>>> = {};
  if (!validId(id)) return out;
  const { results } = await db.prepare('SELECT lang, field, value, source, updated_at FROM translations WHERE entity = ?1 AND entity_id = ?2')
    .bind(entity, id).all<{ lang: string; field: string; value: string; source: 'manual' | 'machine'; updated_at: number }>();
  for (const r of results ?? []) {
    if (!isLang(r.lang)) continue;
    (out[r.lang] ??= {})[r.field] = { value: r.value, source: r.source, updatedAt: r.updated_at };
  }
  return out;
}

/** How many of each language's fields are filled, for the list badges and the Translate tab. */
export const filledCount = (stored: Record<string, StoredTranslation> | undefined) => Object.values(stored ?? {}).filter((v) => v.value.trim()).length;

/** A submitted field value, cleaned the way the admin cleans the default language's: one line unless multiline, trimmed, capped. */
export function cleanValue(def: FieldDef, raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  const v = def.multiline ? s.replace(/\r\n/g, '\n').trim() : s.replace(/\s+/g, ' ').trim();
  // By code point, so a cut never splits an emoji or other character outside the BMP.
  if (v.length <= def.max) return v;
  let out = '';
  for (const ch of v) { if (out.length + ch.length > def.max) break; out += ch; }
  return out;
}

/**
 * Statements that save one language's fields for one entity, as written by someone in the admin: a value is upserted
 * as 'manual', an empty value deletes the row (the field falls back to the default language). Fields that are not in
 * `values` are left as they are.
 */
export function saveStatements(db: D1Database, entity: Entity, id: string, lang: Lang, values: Record<string, unknown>, now = Date.now()): D1PreparedStatement[] {
  if (!validId(id)) return [];
  const out: D1PreparedStatement[] = [];
  for (const def of TRANSLATABLE[entity]) {
    if (!(def.field in values)) continue;
    const v = cleanValue(def, values[def.field]);
    out.push(v
      ? db.prepare(`INSERT INTO translations (entity, entity_id, field, lang, value, source, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'manual', ?6)
          ON CONFLICT (entity, entity_id, lang, field) DO UPDATE SET value = excluded.value, source = 'manual', updated_at = excluded.updated_at`)
        .bind(entity, id, def.field, lang, v, now)
      : db.prepare('DELETE FROM translations WHERE entity = ?1 AND entity_id = ?2 AND lang = ?3 AND field = ?4').bind(entity, id, lang, def.field));
  }
  return out;
}


// ── Machine translations (lib/machineTranslate.ts) ───────────────────────

/** An entity's default-language text, by translatable field (the loaded object's own properties). */
export function sourceValues(entity: Entity, item: object): Record<string, string> {
  const o = item as Record<string, unknown>;
  return Object.fromEntries(TRANSLATABLE[entity].map(({ field }) => [field, typeof o[field] === 'string' ? o[field] as string : '']));
}

/**
 * The fields a machine translation would fill: those with text in the default language and nothing in `lang`, plus,
 * with `redo`, those holding a machine translation. A translation someone wrote or approved is never replaced.
 */
export function fieldsToTranslate(entity: Entity, source: Record<string, string>, stored: Record<string, StoredTranslation> | undefined, redo = false): FieldDef[] {
  return TRANSLATABLE[entity].filter((f) => {
    if (!(source[f.field] ?? '').trim()) return false;
    const cur = stored?.[f.field];
    return !cur || (redo && cur.source === 'machine');
  });
}

/**
 * Statements that save machine translations, as `source = 'machine'`. The upsert changes only a row that is still a
 * machine translation: a translation someone saved meanwhile is kept.
 */
export function machineStatements(db: D1Database, entity: Entity, id: string, lang: Lang, values: Record<string, string>, now = Date.now()): D1PreparedStatement[] {
  if (!validId(id)) return [];
  const out: D1PreparedStatement[] = [];
  for (const def of TRANSLATABLE[entity]) {
    if (!(def.field in values)) continue;
    const v = cleanValue(def, values[def.field]);
    if (!v) continue;
    out.push(db.prepare(`INSERT INTO translations (entity, entity_id, field, lang, value, source, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'machine', ?6)
        ON CONFLICT (entity, entity_id, lang, field) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE translations.source = 'machine'`)
      .bind(entity, id, def.field, lang, v, now));
  }
  return out;
}

/** Marks machine translations of these fields as approved: they then show even when approval is required. */
export function approveStatements(db: D1Database, entity: Entity, id: string, lang: Lang, fields: readonly string[], now = Date.now()): D1PreparedStatement[] {
  if (!validId(id)) return [];
  const known = new Set(TRANSLATABLE[entity].map((f) => f.field));
  return fields.filter((f) => known.has(f)).map((f) =>
    db.prepare("UPDATE translations SET source = 'manual', updated_at = ?5 WHERE entity = ?1 AND entity_id = ?2 AND lang = ?3 AND field = ?4 AND source = 'machine'")
      .bind(entity, id, lang, f, now));
}

/** Every stored translation in `lang`: "entity:id" → field → stored value. */
export async function langTranslations(db: D1Database, lang: Lang): Promise<Map<string, Record<string, StoredTranslation>>> {
  const { results } = await db.prepare('SELECT entity, entity_id, field, value, source, updated_at FROM translations WHERE lang = ?1')
    .bind(lang).all<{ entity: string; entity_id: string; field: string; value: string; source: 'manual' | 'machine'; updated_at: number }>();
  const out = new Map<string, Record<string, StoredTranslation>>();
  for (const r of results ?? []) {
    const k = `${r.entity}:${r.entity_id}`;
    (out.get(k) ?? out.set(k, {}).get(k)!)[r.field] = { value: r.value, source: r.source, updatedAt: r.updated_at };
  }
  return out;
}

// ── Machine translation budget (migrations/0057) ─────────────────────────

/** The usage row's key: the calendar month in UTC, 'YYYY-MM'. */
export const usageMonth = (at = Date.now()) => new Date(at).toISOString().slice(0, 7);

/** Characters sent to the provider this month. */
export async function machineUsage(db: D1Database, month = usageMonth()): Promise<number> {
  return (await db.prepare('SELECT chars FROM machine_translation_usage WHERE month = ?1').bind(month).first<{ chars: number }>())?.chars ?? 0;
}

/**
 * Reserves `n` characters of this month's budget before a request is sent: false (nothing reserved) when that would
 * pass `budget`. One conditional UPDATE, so two presses at once can never both squeeze past the limit. `budget` 0 or
 * less means no limit; the characters are still counted.
 */
export async function reserveMachineChars(db: D1Database, n: number, budget: number, month = usageMonth()): Promise<boolean> {
  if (!(n > 0)) return true;
  const res = await db.batch([
    db.prepare('INSERT INTO machine_translation_usage (month, chars) VALUES (?1, 0) ON CONFLICT (month) DO NOTHING').bind(month),
    db.prepare('UPDATE machine_translation_usage SET chars = chars + ?2 WHERE month = ?1 AND (?3 <= 0 OR chars + ?2 <= ?3)').bind(month, n, budget),
  ]);
  return (res[1]?.meta?.changes ?? 0) === 1;
}

/** Gives back characters reserved for a request that failed (the provider bills only what it translated). */
export async function releaseMachineChars(db: D1Database, n: number, month: string): Promise<void> {
  if (!(n > 0)) return;
  await db.prepare('UPDATE machine_translation_usage SET chars = MAX(0, chars - ?2) WHERE month = ?1').bind(month, n).run();
}

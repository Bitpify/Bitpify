// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Where the theme lives: D1 table `theme` (slots draft and live) and
 * `theme_history` (every published version). The live theme is cached per
 * Worker instance and re-read only when its updated_at changes.
 */
import type { Settings } from '../types';
import { defaultTheme } from './defaults';
import { LIMITS, normalizeTheme, type Theme } from './schema';

const HISTORY_KEEP = 30;

let cache: { key: string; updatedAt: number; theme: Theme } | null = null;
let defaults: { key: string; theme: Theme } | null = null;

export function baseTheme(s: Pick<Settings, 'store_name' | 'announcement' | 'contact_email'>): Theme {
  const key = JSON.stringify([s.store_name, s.announcement, s.contact_email]);
  if (defaults?.key !== key) defaults = { key, theme: defaultTheme(s) };
  return defaults.theme;
}

const parse = (json: string, base: Theme): Theme => {
  try { return normalizeTheme(JSON.parse(json), base); } catch { return base; }
};

/** The published theme, or the default one until something is published. */
export async function loadLiveTheme(db: D1Database, s: Settings): Promise<Theme> {
  const base = baseTheme(s);
  const key = defaults!.key;
  const known = cache?.key === key ? cache.updatedAt : -1;
  let row: { updated_at: number; json: string | null } | null = null;
  try {
    row = await db.prepare("SELECT updated_at, CASE WHEN updated_at = ?1 THEN NULL ELSE json END AS json FROM theme WHERE slot = 'live'")
      .bind(known).first();
  } catch (e) {
    console.error('theme unavailable (migrations applied?)', e);
    return base;
  }
  if (!row) return base;
  if (row.json === null && cache) return cache.theme;
  const theme = parse(row.json ?? '', base);
  cache = { key, updatedAt: row.updated_at, theme };
  return theme;
}

export type DraftState = { theme: Theme; hasDraft: boolean; updatedAt: number | null; updatedBy: string | null; liveAt: number | null };

export async function loadDraft(db: D1Database, s: Settings): Promise<DraftState> {
  const base = baseTheme(s);
  const { results } = await db.prepare('SELECT slot, json, updated_at, updated_by FROM theme').all<{ slot: string; json: string; updated_at: number; updated_by: string | null }>();
  const draft = results.find((r) => r.slot === 'draft');
  const live = results.find((r) => r.slot === 'live');
  const src = draft ?? live;
  return {
    theme: src ? parse(src.json, base) : base,
    hasDraft: !!draft,
    updatedAt: draft?.updated_at ?? null,
    updatedBy: draft?.updated_by ?? null,
    liveAt: live?.updated_at ?? null,
  };
}

/** Validates and stores the draft. Returns the normalized theme. */
export async function saveDraft(db: D1Database, s: Settings, input: unknown, by: string): Promise<Theme> {
  const theme = normalizeTheme(input, baseTheme(s));
  const json = JSON.stringify(theme);
  if (json.length > LIMITS.json) throw new RangeError('theme too large');
  await db.prepare(
    "INSERT INTO theme (slot, json, updated_at, updated_by) VALUES ('draft', ?1, ?2, ?3) ON CONFLICT(slot) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
  ).bind(json, Date.now(), by).run();
  return theme;
}

/** Makes the draft live, records it in the history and clears the draft. */
export async function publishDraft(db: D1Database, s: Settings, by: string): Promise<boolean> {
  const row = await db.prepare("SELECT json FROM theme WHERE slot = 'draft'").first<{ json: string }>();
  if (!row) return false;
  const json = JSON.stringify(parse(row.json, baseTheme(s)));
  const t = Date.now();
  await db.batch([
    db.prepare("INSERT INTO theme (slot, json, updated_at, updated_by) VALUES ('live', ?1, ?2, ?3) ON CONFLICT(slot) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(json, t, by),
    db.prepare('INSERT INTO theme_history (json, published_at, published_by) VALUES (?1, ?2, ?3)').bind(json, t, by),
    db.prepare("DELETE FROM theme WHERE slot = 'draft'"),
    db.prepare(`DELETE FROM theme_history WHERE id NOT IN (SELECT id FROM theme_history ORDER BY id DESC LIMIT ${HISTORY_KEEP})`),
  ]);
  return true;
}

export const discardDraft = (db: D1Database) => db.prepare("DELETE FROM theme WHERE slot = 'draft'").run();

export async function listHistory(db: D1Database) {
  const { results } = await db.prepare('SELECT id, published_at, published_by FROM theme_history ORDER BY id DESC LIMIT ?1').bind(HISTORY_KEEP)
    .all<{ id: number; published_at: number; published_by: string | null }>();
  return results;
}

/** Copies a published version into the draft (publish it to go live). */
export async function restoreToDraft(db: D1Database, s: Settings, id: number, by: string): Promise<Theme | null> {
  const row = await db.prepare('SELECT json FROM theme_history WHERE id = ?1').bind(id).first<{ json: string }>();
  if (!row) return null;
  return saveDraft(db, s, JSON.parse(row.json), by);
}

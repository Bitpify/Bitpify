// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Themes kept in the shop (Online store → Themes → Theme library): saved from the draft, or added from a theme file
 * (theme/files.ts has the format and what is checked). Keeping one changes nothing on the live store: it is loaded into the
 * draft by hand and published like any other theme.
 */
import type { AppEnv, Settings } from '../types';
import { baseTheme } from '../theme/store';
import { LIMITS, normalizeTheme, type Theme } from '../theme/schema';
import type { PresetPage } from '../theme/presets';
import { assetsOf, FILE_LIMITS, fit, fromBase64, readFile, readPages, toBase64, unknownSections, writeFile } from '../theme/files';
import { deleteMedia, storeFont, storeImage } from './media';
import { formatMb } from './limits';
import { fetchCapped } from './fetchCapped';
import { checkAppUrl } from '../core/apps';
import { hex } from '../core/webhooks';

export const MAX_KEPT = 30;
export type KeptTheme = { id: number; name: string; about: string; author: string; source: 'saved' | 'file'; /** Not from this computer: 'directory <host>', or the host of a link. */ origin: string; theme: Theme; pages: PresetPage[]; createdBy: string; createdAt: number };
type Meta = Pick<KeptTheme, 'name' | 'about' | 'author' | 'source'> & { origin?: string };

const toKept = (r: any, s: Settings): KeptTheme => {
  const parse = (v: string) => { try { return JSON.parse(v); } catch { return null; } };
  return { id: r.id, name: r.name, about: r.about, author: r.author, source: r.source, origin: r.origin, theme: normalizeTheme(parse(r.json), baseTheme(s)), pages: readPages(parse(r.pages)), createdBy: r.created_by, createdAt: r.created_at };
};
export type KeptRow = Omit<KeptTheme, 'theme' | 'pages' | 'createdBy'>;
/** The list, without the themes themselves. */
export const listKept = async (db: D1Database): Promise<KeptRow[]> =>
  (await db.prepare(`SELECT id, name, about, author, source, origin, created_at AS createdAt FROM theme_library ORDER BY id DESC LIMIT ${MAX_KEPT}`).all<KeptRow>()).results;
export async function getKept(db: D1Database, s: Settings, id: number): Promise<KeptTheme | null> {
  const r = await db.prepare('SELECT * FROM theme_library WHERE id = ?1').bind(id).first();
  return r ? toKept(r, s) : null;
}
export const renameKept = (db: D1Database, id: number, m: Omit<Meta, 'source' | 'origin'>) => db.prepare('UPDATE theme_library SET name = ?2, about = ?3, author = ?4 WHERE id = ?1').bind(id, m.name, m.about, m.author).run();
export const deleteKept = async (db: D1Database, id: number) => (await db.prepare('DELETE FROM theme_library WHERE id = ?1').bind(id).run()).meta.changes > 0;

const FULL = `The library holds up to ${MAX_KEPT} of your own themes. Delete one first.`;
/** Keeps a theme. The count is part of the insert, so two people adding at once can't pass the limit. */
export async function keepTheme(db: D1Database, meta: Meta, theme: Theme, pages: PresetPage[], by: string, now = Date.now()): Promise<{ id: number } | { error: string }> {
  const json = JSON.stringify(theme), pageJson = JSON.stringify(pages);
  if (json.length > LIMITS.json) return { error: 'This theme is too large to keep.' };
  if (pageJson.length > FILE_LIMITS.pageJson) return { error: 'The pages of this theme are too long to keep together. Choose fewer.' };
  const row = await db.prepare(`INSERT INTO theme_library (name, about, author, source, json, pages, created_by, created_at, origin)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE (SELECT COUNT(*) FROM theme_library) < ${MAX_KEPT} RETURNING id`)
    .bind(meta.name, meta.about, meta.author, meta.source, json, pageJson, by, now, meta.origin ?? '').first<{ id: number }>();
  return row ? { id: row.id } : { error: FULL };
}

/** A kept theme as a file, with its pictures and fonts. */
export async function exportKept(env: AppEnv['Bindings'], k: KeptTheme): Promise<{ text: string } | { error: string }> {
  const keys = assetsOf(k.theme, k.pages), assets: Record<string, string> = {};
  if (keys.length > FILE_LIMITS.assets) return { error: `This theme uses ${keys.length} pictures and fonts. A file holds up to ${FILE_LIMITS.assets}.` };
  let size = 0;
  for (const key of keys) {
    const obj = await env.MEDIA?.get(key);
    // Gone from storage: the file goes without it, and the shop that adds it leaves the picture out.
    if (!obj) { console.warn('theme file: a picture is no longer in storage', key); continue; }
    size += obj.size;
    if (size > FILE_LIMITS.assetBytes) { await obj.body.cancel(); return { error: `The pictures and fonts of this theme are over ${formatMb(FILE_LIMITS.assetBytes)} together. Use smaller pictures, save it again and download it.` }; }
    assets[key] = toBase64(new Uint8Array(await obj.arrayBuffer()));
  }
  return { text: writeFile({ name: k.name, about: k.about, author: k.author, madeWith: env.CORE_VERSION ?? '', theme: k.theme, pages: k.pages, assets }) };
}

/**
 * Adds a theme file to the library. Every picture and font is checked and stored under a new name first; if anything is wrong,
 * what was stored is removed again and nothing is added.
 */
export async function addFromFile(env: AppEnv['Bindings'], s: Settings, file: File, by: string, origin = ''): Promise<{ id: number; name: string; unknown: string[] } | { error: string }> {
  if (file.size > FILE_LIMITS.bytes) return { error: `That file is over ${formatMb(FILE_LIMITS.bytes)}.` };
  const read = readFile(await file.text());
  if (!read.ok) return read;
  const f = read.file;
  if (JSON.stringify(f.theme).length > 2 * LIMITS.json) return { error: 'This theme is too large to keep.' };
  // Asked first, so a full library doesn't store pictures for nothing. keepTheme has the last word.
  if (((await env.DB.prepare('SELECT COUNT(*) AS n FROM theme_library').first<{ n: number }>())?.n ?? 0) >= MAX_KEPT) return { error: FULL };
  const used = new Set(assetsOf(f.theme as Theme, f.pages)), wanted = Object.entries(f.assets).filter(([k]) => used.has(k));
  if (wanted.length && !env.MEDIA) return { error: 'This theme comes with pictures or fonts, and uploads need an R2 bucket bound as MEDIA (see wrangler.example.toml).' };
  const renamed = new Map<string, string>(), stored: string[] = [];
  const undo = async (error: string) => { for (const ref of stored) await deleteMedia(env, ref).catch(() => {}); return { error }; };
  try {
    let size = 0;
    for (const [key, data] of wanted) {
      const bytes = fromBase64(data), name = key.slice(key.lastIndexOf('/') + 1);
      if (!bytes) return undo(`${name} in the file can't be read. Nothing was added.`);
      size += bytes.length;
      if (size > FILE_LIMITS.assetBytes) return undo(`The pictures and fonts in the file are over ${formatMb(FILE_LIMITS.assetBytes)} together. Nothing was added.`);
      const one = new File([bytes], name), r = key.startsWith('fonts/') ? await storeFont(env, one) : await storeImage(env, 'theme', one);
      if ('error' in r) return undo(`${r.error} Nothing was added.`);
      stored.push(r.ref);
      renamed.set(key, r.ref.slice('media:'.length));
    }
    const { theme, pages } = fit(f, renamed, baseTheme(s));
    const kept = await keepTheme(env.DB, { name: f.name, about: f.about, author: f.author, source: 'file', origin }, theme, pages, by);
    return 'error' in kept ? undo(kept.error) : { id: kept.id, name: f.name, unknown: unknownSections(f.theme) };
  } catch (e) {
    console.error('theme file not added', e instanceof Error ? e.message : e);
    return undo('The theme could not be added. Nothing was changed.');
  }
}

/**
 * Adds a theme file from an address: a link someone was given, or an entry of the directory, whose file has to be the very one
 * that was looked at (`sha256`). What is in it is checked as for a file from the computer.
 */
export async function addFromLink(env: AppEnv['Bindings'], s: Settings, url: string, by: string, opts: { sha256?: string; local?: boolean; fetchImpl?: typeof fetch } = {}): ReturnType<typeof addFromFile> {
  const bad = checkAppUrl(url, opts.local);
  if (bad) return { error: bad };
  const got = await fetchCapped(url, { max: FILE_LIMITS.bytes, tooBig: `That file is over ${formatMb(FILE_LIMITS.bytes)}.`, agent: 'Bitpify-Themes', timeout: 20_000, fetchImpl: opts.fetchImpl });
  if (!got.ok) return { error: got.error };
  if (opts.sha256 && hex(await crypto.subtle.digest('SHA-256', got.bytes)) !== opts.sha256) return { error: 'This is not the file that was reviewed. Nothing was added. Tell whoever keeps the directory.' };
  return addFromFile(env, s, new File([got.bytes], 'theme.json'), by, `${opts.sha256 ? 'directory ' : ''}${new URL(url).host}`);
}

/** The pages a theme comes with: made when missing, rewritten only with `replace` (pages have no draft, so that is live at once). */
export async function addPages(db: D1Database, pages: readonly PresetPage[], replace: boolean, now = Date.now()): Promise<{ made: number; replaced: number }> {
  if (!pages.length) return { made: 0, replaced: 0 };
  const had = (await db.prepare('SELECT COUNT(*) AS n FROM pages WHERE handle IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(pages.map((p) => p.handle))).first<{ n: number }>())?.n ?? 0;
  await db.batch(pages.map((p) => db.prepare(
    "INSERT INTO pages (handle, title, body, status, seo_title, seo_description, template, created_at, updated_at) VALUES (?1, ?2, ?3, 'published', '', ?4, ?5, ?6, ?6) ON CONFLICT(handle) DO "
    + (replace ? 'UPDATE SET title = excluded.title, body = excluded.body, seo_description = excluded.seo_description, template = excluded.template, updated_at = excluded.updated_at' : 'NOTHING'),
  ).bind(p.handle, p.title, p.body, p.seoDescription, p.template, now)));
  return { made: pages.length - had, replaced: replace ? had : 0 };
}

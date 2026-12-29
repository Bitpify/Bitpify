// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Fetches the directory of apps and themes (core/directory.ts), its pictures and its theme files, and looks once a day whether an app the shop uses was taken out of it. */
import type { D1Database } from '@cloudflare/workers-types';
import { checkAppUrl } from '../core/apps.ts';
import { DIRECTORY_LIMITS, isWithdrawn, OFFICIAL_DIRECTORY, readDirectory, type Directory, type DirectoryTheme } from '../core/directory.ts';
import { notifyOwner } from '../core/notify.ts';
import { listApps } from './apps.ts';
import { fetchCapped } from './fetchCapped.ts';

export type DirectoryEnv = { /** Another directory's address, or "off". Left out: bitpify.com's. */ DIRECTORY_URL?: string };
export const directoryUrl = (env: DirectoryEnv): string | null => { const v = env.DIRECTORY_URL?.trim() || OFFICIAL_DIRECTORY; return /^off$/i.test(v) ? null : v; };

const AGENT = 'Bitpify-Directory', FRESH = 10 * 60_000, RETRY = 60_000;
let kept: { url: string; until: number; got: Got } | null = null;
export type Got = { ok: true; dir: Directory } | { ok: false; error: string };
export const forgetDirectory = () => { kept = null; };

/** The directory, kept for ten minutes (not while developing). The request says nothing about the shop itself; Cloudflare adds the domain of the Worker that sends it (`CF-Worker`). */
export async function loadDirectory(env: DirectoryEnv, opts: { local?: boolean; fetchImpl?: typeof fetch; now?: number } = {}): Promise<Got> {
  const url = directoryUrl(env), now = opts.now ?? Date.now();
  if (!url) return { ok: false, error: 'The directory is turned off for this shop (DIRECTORY_URL).' };
  if (!opts.local && kept?.url === url && kept.until > now) return kept.got;
  const bad = checkAppUrl(url, opts.local);
  let got: Got = { ok: false, error: bad ?? '' };
  if (!bad) {
    const r = await fetchCapped(url, { max: DIRECTORY_LIMITS.bytes, tooBig: 'The directory is too large to read.', agent: AGENT, fetchImpl: opts.fetchImpl });
    let dir: Directory | null = null;
    if (r.ok) try { dir = readDirectory(JSON.parse(new TextDecoder().decode(r.bytes)), url, opts.local); } catch { /* not JSON */ }
    got = dir ? { ok: true, dir } : { ok: false, error: r.ok ? 'What is at the directory’s address can’t be read. Your Bitpify may be too old for it.' : 'The directory can’t be reached right now. Try again in a minute.' };
  }
  kept = { url, until: now + (got.ok ? FRESH : RETRY), got };
  return got;
}

/** A theme's picture, through the shop: the page loads nothing from elsewhere, and the directory does not see who looks. */
export async function themePicture(t: DirectoryTheme, fetchImpl?: typeof fetch): Promise<Uint8Array | null> {
  const r = await fetchCapped(t.picture, { max: DIRECTORY_LIMITS.picture, tooBig: '', agent: AGENT, accept: 'image/*', fetchImpl });
  return r.ok ? r.bytes : null;
}

/**
 * Cron, once a day and only for a shop with apps: was one taken out? The owner is told once. Nothing is paused or removed: whoever
 * keeps the directory has no say over a shop.
 */
export async function checkWithdrawn(env: DirectoryEnv & Parameters<typeof notifyOwner>[0] & { DB: D1Database }, opts: { local?: boolean; fetchImpl?: typeof fetch; now?: number } = {}): Promise<number> {
  if (!directoryUrl(env)) return 0;
  const apps = await listApps(env.DB);
  if (!apps.length) return 0;
  const got = await loadDirectory(env, opts);
  if (!got.ok) return 0;
  let told = 0;
  for (const a of apps) {
    const reason = isWithdrawn(got.dir, a.manifest.handle, a.manifestUrl)?.reason ?? '';
    if (reason === a.withdrawn) continue;
    // One run says it, also when two overlap.
    const first = (await env.DB.prepare('UPDATE apps SET withdrawn = ?2 WHERE id = ?1 AND withdrawn = ?3').bind(a.id, reason, a.withdrawn).run()).meta.changes === 1;
    if (!first || !reason || a.withdrawn) continue;
    told++;
    // The reason is the directory's own words, and reads as such.
    await notifyOwner(env, { title: `App “${a.manifest.name}” was taken out of the directory`, body: `The directory at ${new URL(directoryUrl(env)!).host} gives this reason: “${reason}” It still works in your shop. Pause or remove it under Settings → Apps.` }).catch(() => undefined);
  }
  return told;
}

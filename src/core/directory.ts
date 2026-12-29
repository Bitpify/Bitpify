// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * A directory of apps and themes (docs/directory.md): one JSON file at an address of its own, by default the one of
 * bitpify.com. Whoever keeps it has looked at each entry. The shop reads it only when someone opens it in the admin, and once
 * a day when it has apps. Pure; lib/directory.ts fetches it. Nothing in it is trusted: every field is read again here, an app is
 * asked for its manifest again, and a theme file has to be byte for byte the one that was looked at.
 */
import { checkAppUrl, line, manifestChanges, readManifest, type AppManifest } from './apps.ts';

export const DIRECTORY_FORMAT = 'bitpify-directory';
export const OFFICIAL_DIRECTORY = 'https://bitpify.com/directory/v1/index.json';
export const DIRECTORY_LIMITS = { bytes: 3 * 1024 * 1024, entries: 500, reason: 300, picture: 1024 * 1024 } as const;

export type DirectoryApp = { url: string; reviewed: string; app: AppManifest };
export type DirectoryTheme = { id: string; name: string; about: string; author: string; website: string; license: string; url: string; sha256: string; bytes: number; picture: string; code: boolean; reviewed: string };
/** An app that is no longer in the directory, and why. */
export type Withdrawn = { id: string; host: string; reason: string; at: string };
export type Directory = { name: string; site: string; apps: DirectoryApp[]; themes: DirectoryTheme[]; withdrawn: Withdrawn[]; /** Entries that need a newer Bitpify. */ newer: number };

const list = (v: unknown): any[] => (Array.isArray(v) ? v.slice(0, DIRECTORY_LIMITS.entries) : []);
const day = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const ID = /^[a-z0-9](?:[a-z0-9-]{0,38})[a-z0-9]$/;

export function readDirectory(raw: unknown, from: string, local = false): Directory | null {
  const d = raw as Record<string, unknown> | null;
  if (!d || typeof d !== 'object' || d.format !== DIRECTORY_FORMAT || d.version !== 1) return null;
  const host = new URL(from).host, out: Directory = { name: line(d.name, 60) || host, site: '', apps: [], themes: [], withdrawn: [], newer: 0 };
  /** An address on the directory's own host: what it lists is served from there, not from somewhere that could change it. */
  const here = (v: unknown): string | null => (typeof v === 'string' && v.length <= 400 && !checkAppUrl(v, local) && new URL(v).host === host ? v : null);
  out.site = here(d.site) ?? '';
  for (const w of list(d.withdrawn)) {
    const reason = line(w?.reason, DIRECTORY_LIMITS.reason), at = day(w?.at);
    if (typeof w?.id === 'string' && ID.test(w.id) && typeof w.host === 'string' && w.host.length <= 253 && reason && at) out.withdrawn.push({ id: w.id, host: w.host.toLowerCase(), reason, at });
  }
  for (const a of list(d.apps)) {
    const reviewed = day(a?.reviewed);
    if (typeof a?.url !== 'string' || a.url.length > 400 || checkAppUrl(a.url, local) || !reviewed) continue;
    const read = readManifest(a.manifest, a.url, local);
    if (!read.ok) { out.newer++; continue; }
    if (!isWithdrawn(out, read.app.handle, a.url) && !out.apps.some((x) => x.app.handle === read.app.handle)) out.apps.push({ url: a.url, reviewed, app: read.app });
  }
  for (const t of list(d.themes)) {
    const reviewed = day(t?.reviewed), url = here(t?.url), picture = here(t?.picture), name = line(t?.name, 60);
    if (typeof t?.id !== 'string' || !ID.test(t.id) || !reviewed || !url || !picture || !name || typeof t.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(t.sha256) || out.themes.some((x) => x.id === t.id)) continue;
    out.themes.push({
      id: t.id, name, about: line(t.about, 300), author: line(t.author, 80), website: typeof t.website === 'string' && t.website.length <= 400 && !checkAppUrl(t.website) ? t.website : '', license: line(t.license, 60),
      url, picture, sha256: t.sha256, bytes: Number.isSafeInteger(t.bytes) && t.bytes > 0 ? t.bytes : 0, code: t.code === true, reviewed,
    });
  }
  return out;
}

export const isWithdrawn = (d: Pick<Directory, 'withdrawn'>, handle: string, url: string): Withdrawn | null =>
  d.withdrawn.find((w) => w.id === handle && w.host === new URL(url).host.toLowerCase()) ?? null;

/** What the directory says about an app at this address, before an owner lets it in. */
export type Standing =
  | { is: 'reviewed'; at: string } /** It is listed, and asks for something else now. */ | { is: 'changed'; at: string; changes: string[] }
  | { is: 'withdrawn'; reason: string; at: string } /** Listed under this id is an app at another address. */ | { is: 'other'; name: string; host: string } | { is: 'unlisted' } /** The directory did not answer, so nothing can be said. */ | { is: 'unknown' };
export function standingOf(d: Directory, url: string, app: AppManifest): Standing {
  const gone = isWithdrawn(d, app.handle, url), listed = d.apps.find((x) => x.app.handle === app.handle);
  if (gone) return { is: 'withdrawn', reason: gone.reason, at: gone.at };
  if (!listed) return { is: 'unlisted' };
  if (listed.url !== url) return { is: 'other', name: listed.app.name, host: new URL(listed.url).host };
  const changes = manifestChanges(listed.app, app);
  return changes.length ? { is: 'changed', at: listed.reviewed, changes } : { is: 'reviewed', at: listed.reviewed };
}

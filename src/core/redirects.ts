// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Redirects: an old URL that now lives somewhere else (a product that was
 * renamed, a page from a previous shop). They are looked up only when a
 * request would otherwise be a 404, so they can never shadow a real page.
 */
export const MAX_REDIRECTS = 1000;

export type RedirectInput = { from: string; to: string; status: string };
export type RedirectOk = { ok: true; from: string; to: string; status: 301 | 302 };

/** `/a/b/` and `/a/b` are the same page; the root stays `/`. */
export const normalizePath = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p) || '/';

const RESERVED = /^\/(admin|api|account|js|brand|fonts|media)(\/|$)/i;

export function validateRedirect(i: RedirectInput): RedirectOk | { ok: false; error: string } {
  const from = i.from.trim();
  const to = i.to.trim();
  if (!from.startsWith('/') || from.startsWith('//') || /[?#\s]/.test(from)) return { ok: false, error: 'The old URL is a path on this shop, like /shop/old-name. It must start with / and have no spaces, ? or #.' };
  if (from.length > 200 || to.length > 500) return { ok: false, error: 'That URL is too long.' };
  if (RESERVED.test(from) || from === '/') return { ok: false, error: 'That path belongs to the shop itself and cannot be redirected.' };
  let target = to;
  if (/^https?:\/\//i.test(to)) {
    try { target = new URL(to).toString(); } catch { return { ok: false, error: 'The new URL is not a valid address.' }; }
    if (!/^https:/i.test(target)) return { ok: false, error: 'Use an https:// address for the new URL.' };
  } else if (!to.startsWith('/') || to.startsWith('//') || /\s/.test(to)) {
    return { ok: false, error: 'The new URL is a path on this shop (/shop/new-name) or a full https:// address.' };
  }
  const f = normalizePath(from);
  if (target.startsWith('/') && normalizePath(target.split(/[?#]/)[0]) === f) return { ok: false, error: 'The old and new URL are the same.' };
  return { ok: true, from: f, to: target, status: i.status === '302' ? 302 : 301 };
}

export async function findRedirect(db: D1Database, path: string): Promise<{ to: string; status: 301 | 302 } | null> {
  const row = await db.prepare('SELECT to_url, status FROM redirects WHERE from_path = ?1').bind(normalizePath(path)).first<{ to_url: string; status: number }>();
  return row ? { to: row.to_url, status: row.status === 302 ? 302 : 301 } : null;
}

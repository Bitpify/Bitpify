// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Context, MiddlewareHandler } from 'hono';
import { invitesFor, membershipOf } from './companies';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Admin, AppEnv, Customer } from '../types';
import { randomToken, sha256Hex } from './crypto';
import { eidx, openCustomer } from './pii';
import { skipTurnstile, useInsecureCookies } from './devmode';
import { clientIp, now } from './util';
import { isTurnstileToken, verifyTurnstile as coreTurnstile } from '../core/turnstile';

// Production names carry browser-enforced prefixes: __Host- = Secure, no
// Domain, Path=/ (can't be set or overwritten by a sibling subdomain);
// __Secure- = Secure only (the admin cookie keeps Path=/admin). Local http dev
// uses the bare names, since prefixed cookies require https.
const cookieName = (c: Context<AppEnv>, kind: 'customer' | 'admin' | 'flash') => {
  const base = kind === 'customer' ? 'bp_sess' : kind === 'admin' ? 'bp_admin' : 'bp_flash';
  if (!secure(c)) return base;
  return kind === 'admin' ? `__Secure-${base}` : `__Host-${base}`;
};
const CUSTOMER_TTL = 30 * 86400_000;
const ADMIN_TTL = 12 * 3600_000;
/** Staff sessions also end after this long without a request. */
export const ADMIN_IDLE = 2 * 3600_000;
/** After a password confirmation, settings accept an empty password field for this long (same session only). */
export const CONFIRM_WINDOW = 10 * 60_000;

export function secure(c: Context<AppEnv>) {
  // DEV_INSECURE_COOKIES is ignored unless this request is local dev:
  // DEV=1 and a localhost URL. Any other host keeps Secure cookies.
  return !useInsecureCookies(c.env, c.req.url, c.req.header('host'));
}

export async function startSession(c: Context<AppEnv>, kind: 'customer' | 'admin', subjectId: string) {
  const token = randomToken(32);
  const ttl = kind === 'admin' ? ADMIN_TTL : CUSTOMER_TTL;
  await c.env.DB.prepare('INSERT INTO cms_sessions(token_hash, kind, subject_id, expires_at, created_at, last_seen, ua, country) VALUES (?,?,?,?,?,?,?,?)')
    .bind(await sha256Hex(token), kind, subjectId, now() + ttl, now(), now(), (c.req.header('user-agent') ?? '').slice(0, 300), (c.req.header('cf-ipcountry') ?? '').slice(0, 2))
    .run();
  setCookie(c, cookieName(c, kind), token, {
    path: kind === 'admin' ? '/admin' : '/',
    httpOnly: true,
    secure: secure(c),
    sameSite: kind === 'admin' ? 'Strict' : 'Lax',
    maxAge: Math.floor(ttl / 1000),
  });
}

export async function endSession(c: Context<AppEnv>, kind: 'customer' | 'admin') {
  const name = cookieName(c, kind);
  const token = getCookie(c, name);
  if (token) await c.env.DB.prepare('DELETE FROM cms_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  deleteCookie(c, name, { path: kind === 'admin' ? '/admin' : '/', secure: secure(c) });
}

export async function revokeAllSessions(db: D1Database, kind: 'customer' | 'admin', subjectId: string) {
  await db.prepare('DELETE FROM cms_sessions WHERE kind = ? AND subject_id = ?').bind(kind, subjectId).run();
}

async function lookup(c: Context<AppEnv>, kind: 'customer' | 'admin'): Promise<string | null> {
  const token = getCookie(c, cookieName(c, kind));
  if (!token || token.length > 100) return null;
  const hash = await sha256Hex(token);
  const row = await c.env.DB.prepare('SELECT subject_id, expires_at, created_at, last_seen, confirmed_at FROM cms_sessions WHERE token_hash = ? AND kind = ?')
    .bind(hash, kind)
    .first<{ subject_id: string; expires_at: number; created_at: number; last_seen: number | null; confirmed_at: number | null }>();
  if (!row || row.expires_at < now()) return null;
  if (kind === 'admin') {
    const seen = row.last_seen ?? row.created_at;
    if (now() - seen > ADMIN_IDLE) {
      await c.env.DB.prepare('DELETE FROM cms_sessions WHERE token_hash = ?').bind(hash).run();
      return null;
    }
    c.set('confirmedAt', row.confirmed_at ?? 0);
    // Written at most once a minute, not on every request.
    if (now() - seen > 60_000) await c.env.DB.prepare('UPDATE cms_sessions SET last_seen = ? WHERE token_hash = ?').bind(now(), hash).run();
  }
  return row.subject_id;
}

/** Loads the logged-in customer (if any) into c.var.customer. */
export const loadCustomer: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = await lookup(c, 'customer');
  c.set('customer', id ? await openCustomer(await c.env.DB.prepare('SELECT * FROM cms_customers WHERE id = ?').bind(id).first<Customer>()) : null);
  await next();
};

/** The company they buy for (lib/companies.ts). Only a confirmed email counts, as for segment prices. Not on admin pages, where the visitor is staff. */
export const loadCompany: MiddlewareHandler<AppEnv> = async (c, next) => {
  const cu = c.var.customer, path = c.req.path;
  c.set('company', cu?.email_verified_at && !/^\/admin(\/|$)/.test(path) ? await membershipOf(c.env.DB, cu.id) : null);
  if (cu?.email_verified_at && c.req.method === 'GET' && /^\/account(\/|$)/.test(path)) c.set('companyInvites', await invitesFor(c.env.DB, cu.email_key!));
  await next();
};

export const requireCustomer: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.customer) return c.redirect('/account/login?next=' + encodeURIComponent(new URL(c.req.url).pathname));
  await next();
};

export const loadAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = await lookup(c, 'admin');
  c.set('admin', id ? await c.env.DB.prepare('SELECT * FROM cms_admins WHERE id = ?').bind(id).first<Admin>() : null);
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.admin) return c.redirect('/admin/login');
  await next();
};

/**
 * CSRF defence for cookie-authenticated POSTs: the request must come from our
 * own origin. Browsers always send Origin on cross-site POSTs, so a missing
 * Origin is only accepted when Sec-Fetch-Site says same-origin (or neither
 * header exists, i.e. a non-browser client, which carries no victim cookies).
 */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
  const self = new URL(c.req.url).origin;
  const allowed = new Set([self, (c.env.PUBLIC_URL || '').replace(/\/$/, '')]);
  const origin = c.req.header('origin');
  const site = c.req.header('sec-fetch-site');
  if (origin ? allowed.has(origin) : !site || site === 'same-origin') return next();
  return c.text('Cross-origin request blocked', 403);
};

// ── Login throttling ─────────────────────────────────────────────────────
const WINDOW = 15 * 60_000;
const MAX_FAILS = 6;

/** The per-email throttle key carries the email's blind index, never the address. */
const emKey = async (scope: string, email: string) => `${scope}:em:${(await eidx(email)).slice(0, 32)}`;
/** Per-IP keys are keyed hashes too, so the throttle table never holds an IP address. */
export const ipKey = async (c: Context<AppEnv>, scope: string) => `${scope}:ip:${(await eidx(`ip:${clientIp(c)}`)).slice(0, 32)}`;

export async function tooManyAttempts(c: Context<AppEnv>, scope: string, email: string): Promise<boolean> {
  const keys = [await ipKey(c, scope), await emKey(scope, email)];
  const since = now() - WINDOW;
  const r = await c.env.DB.prepare(
    'SELECT key, COUNT(*) AS n FROM cms_login_attempts WHERE key IN (?, ?) AND at > ? GROUP BY key',
  )
    .bind(keys[0], keys[1], since)
    .all<{ key: string; n: number }>();
  return r.results.some((x) => x.n >= (x.key.includes(':ip:') ? MAX_FAILS * 3 : MAX_FAILS));
}

/**
 * After two recent wrong passwords (from this address or for this email) the sign-in form asks for the bot check,
 * when one is configured. Without it configured nothing changes: the lockout counters still apply.
 */
export async function botCheckNeeded(c: Context<AppEnv>, scope: string, email: string): Promise<boolean> {
  if (!(c.env.PUBLIC_TURNSTILE_SITE_KEY ?? '').trim() || !(c.env.TURNSTILE_SECRET_KEY ?? '').trim()) return false;
  const keys = [await ipKey(c, scope), await emKey(scope, email)];
  const r = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM cms_login_attempts WHERE key IN (?, ?) AND at > ? GROUP BY key ORDER BY n DESC LIMIT 1')
    .bind(keys[0], keys[1], now() - WINDOW).first<{ n: number }>();
  return (r?.n ?? 0) >= 2;
}

export async function recordFailure(c: Context<AppEnv>, scope: string, email: string) {
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO cms_login_attempts(key, at) VALUES (?, ?)').bind(await ipKey(c, scope), t),
    c.env.DB.prepare('INSERT INTO cms_login_attempts(key, at) VALUES (?, ?)').bind(await emKey(scope, email), t),
  ]);
}

export async function clearFailures(c: Context<AppEnv>, scope: string, email: string) {
  await c.env.DB.prepare('DELETE FROM cms_login_attempts WHERE key = ?').bind(await emKey(scope, email)).run();
}

// ── One-time tokens ──────────────────────────────────────────────────────
export async function issueToken(db: D1Database, kind: string, subject: string, ttlMs: number): Promise<string> {
  const token = randomToken(32);
  await db.prepare('INSERT INTO cms_tokens(token_hash, kind, subject, expires_at) VALUES (?,?,?,?)')
    .bind(await sha256Hex(token), kind, subject, now() + ttlMs)
    .run();
  return token;
}

export { consumeToken } from '../core/oneTimeToken';

export async function peekToken(db: D1Database, kind: string, token: string): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const row = await db
    .prepare('SELECT subject FROM cms_tokens WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?')
    .bind(await sha256Hex(token), kind, now())
    .first<{ subject: string }>();
  return row?.subject ?? null;
}

// ── Admin sign-in, step 2 (passkey) ──────────────────────────────────────
// After a correct password, an admin with passkeys holds only this short-lived
// token (cms_tokens kind 'admin_2fa', 5 min) until a passkey is verified.
const pendingName = (c: Context<AppEnv>) => (secure(c) ? '__Secure-bp_admin_2fa' : 'bp_admin_2fa');

export function setPending2fa(c: Context<AppEnv>, token: string) {
  setCookie(c, pendingName(c), token, { path: '/admin/login', httpOnly: true, secure: secure(c), sameSite: 'Strict', maxAge: 300 });
}
export const getPending2fa = (c: Context<AppEnv>) => getCookie(c, pendingName(c)) ?? '';
export function clearPending2fa(c: Context<AppEnv>) {
  deleteCookie(c, pendingName(c), { path: '/admin/login', secure: secure(c) });
}

// A shopper with an authenticator app holds only this short-lived token (kind 'cust_2fa') after the password.
const pendingCustName = (c: Context<AppEnv>) => (secure(c) ? '__Secure-bp_cust_2fa' : 'bp_cust_2fa');
export function setPendingCust2fa(c: Context<AppEnv>, token: string) {
  setCookie(c, pendingCustName(c), token, { path: '/account/login', httpOnly: true, secure: secure(c), sameSite: 'Strict', maxAge: 300 });
}
export const getPendingCust2fa = (c: Context<AppEnv>) => getCookie(c, pendingCustName(c)) ?? '';
export function clearPendingCust2fa(c: Context<AppEnv>) {
  deleteCookie(c, pendingCustName(c), { path: '/account/login', secure: secure(c) });
}

// ── Flash messages ───────────────────────────────────────────────────────
export type FlashKind = 'ok' | 'err' | 'warn' | 'info';
export type Flash = { kind: FlashKind; msg: string; field?: string; cta?: { label: string; href: string } };
const KINDS: FlashKind[] = ['ok', 'err', 'warn', 'info'];
const FIELD_RE = /^[A-Za-z0-9_]{1,60}$/;
const sameSitePath = (h: string) => /^\/(?![/\\])[^\s]{0,300}$/.test(h);

/**
 * The message shown after a redirect. `field` names the form field an error is about (the admin shows it under that
 * field); `cta` is a next step shown as a link in the banner (same-site paths only).
 */
export function flash(c: Context<AppEnv>, kind: FlashKind, msg: string, opts: { field?: string; cta?: { label: string; href: string } } = {}) {
  const f: Flash = { kind, msg: msg.slice(0, 300) };
  if (opts.field && FIELD_RE.test(opts.field)) f.field = opts.field;
  if (opts.cta && sameSitePath(opts.cta.href)) f.cta = { label: opts.cta.label.slice(0, 60), href: opts.cta.href };
  setCookie(c, cookieName(c, 'flash'), encodeURIComponent(JSON.stringify(f)), {
    path: '/', httpOnly: true, secure: secure(c), sameSite: 'Lax', maxAge: 60,
  });
}

export const loadFlash: MiddlewareHandler<AppEnv> = async (c, next) => {
  const raw = getCookie(c, cookieName(c, 'flash'));
  c.set('flash', null);
  if (raw) {
    try {
      const v = JSON.parse(decodeURIComponent(raw)) as Partial<Flash>;
      if (v && typeof v.msg === 'string') {
        const f: Flash = { kind: KINDS.includes(v.kind as FlashKind) ? (v.kind as FlashKind) : 'ok', msg: v.msg.slice(0, 300) };
        if (typeof v.field === 'string' && FIELD_RE.test(v.field)) f.field = v.field;
        if (v.cta && typeof v.cta.label === 'string' && typeof v.cta.href === 'string' && sameSitePath(v.cta.href)) f.cta = { label: v.cta.label.slice(0, 60), href: v.cta.href };
        c.set('flash', f);
      }
    } catch { /* an old or damaged cookie: no message */ }
    deleteCookie(c, cookieName(c, 'flash'), { path: '/', secure: secure(c) });
  }
  await next();
};

export async function verifyTurnstile(c: Context<AppEnv>, token: string | undefined): Promise<boolean> {
  // Fails closed outside local dev: no secret means no bot check, so refuse.
  // A non-localhost host never skips, even when DEV=1.
  if (skipTurnstile(c.env, c.req.url, c.req.header('host'))) return true;
  if (!(c.env.TURNSTILE_SECRET_KEY ?? '').trim()) return false;
  if (!token || !isTurnstileToken(token)) return false;
  // Same check as checkout (core/turnstile.ts), including the hostname the
  // token was solved on, so a token from another site's widget doesn't pass.
  return (await coreTurnstile({ secret: c.env.TURNSTILE_SECRET_KEY, token, remoteIp: clientIp(c) })).ok;
}

// ── Where a staff member is signed in ────────────────────────────────────
export type SessionRow = { id: number; created_at: number; last_seen: number | null; ua: string | null; country: string | null; current: boolean };

export async function listSessions(c: Context<AppEnv>, kind: 'customer' | 'admin', subjectId: string): Promise<SessionRow[]> {
  const mine = getCookie(c, cookieName(c, kind));
  const hash = mine ? await sha256Hex(mine) : '';
  const { results } = await c.env.DB.prepare('SELECT rowid AS id, token_hash, created_at, last_seen, ua, country FROM cms_sessions WHERE kind = ? AND subject_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 50')
    .bind(kind, subjectId, now()).all<SessionRow & { token_hash: string }>();
  return results.map(({ token_hash, ...r }) => ({ ...r, current: token_hash === hash }));
}

/** Ends one of the person's own sessions (never someone else's), or every one but this browser's. */
export async function revokeSession(c: Context<AppEnv>, kind: 'customer' | 'admin', subjectId: string, rowid: number): Promise<boolean> {
  const r = await c.env.DB.prepare('DELETE FROM cms_sessions WHERE rowid = ? AND kind = ? AND subject_id = ?').bind(rowid, kind, subjectId).run();
  return (r.meta.changes ?? 0) > 0;
}

export async function revokeOtherSessions(c: Context<AppEnv>, kind: 'customer' | 'admin', subjectId: string): Promise<number> {
  const mine = getCookie(c, cookieName(c, kind));
  const hash = mine ? await sha256Hex(mine) : '';
  const r = await c.env.DB.prepare('DELETE FROM cms_sessions WHERE kind = ? AND subject_id = ? AND token_hash <> ?').bind(kind, subjectId, hash).run();
  return r.meta.changes ?? 0;
}

/** "Chrome on Windows": a short label from a user agent, for the sessions list and sign-in emails. */
export function browserLabel(ua: string | null | undefined): string {
  const u = ua ?? '';
  const b = /Edg\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /Firefox\//.test(u) ? 'Firefox' : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'Browser';
  const o = /Windows/.test(u) ? 'Windows' : /Android/.test(u) ? 'Android' : /iPhone|iPad|iOS/.test(u) ? 'iOS' : /Mac OS X|Macintosh/.test(u) ? 'macOS' : /Linux/.test(u) ? 'Linux' : '';
  return o ? `${b} on ${o}` : b;
}

/** True when this admin session confirmed the password less than CONFIRM_WINDOW ago. */
export const confirmedRecently = (c: Context<AppEnv>) => now() - (c.var.confirmedAt ?? 0) < CONFIRM_WINDOW;

/** Records a successful password confirmation on this admin session. */
export async function markConfirmed(c: Context<AppEnv>) {
  const token = getCookie(c, cookieName(c, 'admin'));
  if (!token || token.length > 100) return;
  const t = now();
  await c.env.DB.prepare("UPDATE cms_sessions SET confirmed_at = ? WHERE token_hash = ? AND kind = 'admin'").bind(t, await sha256Hex(token)).run();
  c.set('confirmedAt', t);
}

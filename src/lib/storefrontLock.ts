// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Password protection for the online store (Online store → Preferences), like
 * a shop that is still being built: visitors see only the password page until
 * they enter the password. The admin, the payment and email webhooks, email
 * click links and product images keep working.
 *
 * Entering the password sets a cookie holding an HMAC of the password, so a
 * new password signs everyone out of the preview at once. Staff open the store
 * from the admin ("View store") without typing it.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../types';
import { hmacSha256Hex, sha256Hex, timingSafeEqual } from './crypto';
import { secure } from './auth';

/** The password lives in its own row, never in `Settings`, so it can't reach a template or a JSON response by accident. */
export const PASSWORD_KEY = 'storefront_password';
export const PASSWORD_MAX = 100;
export const MESSAGE_MAX = 500;
const COOKIE_DAYS = 30;

const cookieName = (c: Context<AppEnv>) => (secure(c) ? '__Host-bp_storepass' : 'bp_storepass');

/** Paths that stay open while the store is locked. */
// /download: a buyer who paid gets their files even while the store is password protected.
const OPEN = /^\/(admin|password)(\/|$)|^\/media\/|^\/download\//;

export async function storefrontPassword(db: D1Database): Promise<string> {
  const row = await db.prepare('SELECT value FROM cms_settings WHERE key = ?').bind(PASSWORD_KEY).first<{ value: string }>();
  return row?.value ?? '';
}

export async function saveStorefrontPassword(db: D1Database, password: string): Promise<void> {
  await db.prepare('INSERT INTO cms_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(PASSWORD_KEY, password).run();
}

/** Why `password` can't be the store password, or null. */
export function checkStorefrontPassword(password: string): string | null {
  if (!password) return 'Enter a password, so visitors can get in.';
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(password)) return 'Remove line breaks and control characters.';
  return null;
}

async function passToken(c: Context<AppEnv>, password: string): Promise<string> {
  // ORDER_LINK_SECRET is required in production. Local dev without it still works, unsigned by a real key.
  const key = c.env.ORDER_LINK_SECRET || c.env.PASSWORD_PEPPER || 'local-dev';
  return (await hmacSha256Hex(key, `storefront-pass:v1:${password}`)).slice(0, 48);
}

export async function hasStorefrontPass(c: Context<AppEnv>, password: string): Promise<boolean> {
  const got = getCookie(c, cookieName(c));
  if (!got || !password) return false;
  return timingSafeEqual(got, await passToken(c, password));
}

export async function grantStorefrontPass(c: Context<AppEnv>, password: string): Promise<void> {
  setCookie(c, cookieName(c), await passToken(c, password), {
    path: '/', httpOnly: true, secure: secure(c), sameSite: 'Lax', maxAge: COOKIE_DAYS * 86400,
  });
}

/** Constant time on the content: both sides are hashed first, so lengths never differ. */
export async function passwordMatches(input: string, password: string): Promise<boolean> {
  if (!password) return false;
  return timingSafeEqual(await sha256Hex(input), await sha256Hex(password));
}

/** Only a local path, never `//host` or a scheme. */
export const safeNext = (v: unknown) => (typeof v === 'string' && /^\/(?![/\\])[^\s]*$/.test(v) && !/^\/password(\/|$|\?)/.test(v) ? v.slice(0, 300) : '/');

export const storefrontLock: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.settings.storefront_lock || c.var.themeEditor) return next();
  const p = c.req.path;
  if (OPEN.test(p) || (p === '/api/cms/newsletter' && c.req.method === 'POST')) return next();
  if (p === '/robots.txt') return c.text('User-agent: *\nDisallow: /\n', 200, { 'cache-control': 'no-store' });
  if (await hasStorefrontPass(c, await storefrontPassword(c.env.DB))) return next();
  const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };
  if (p.startsWith('/api/')) return c.json({ error: 'storefront_locked' }, 401, headers);
  const next_ = c.req.method === 'GET' && p !== '/' ? `?next=${encodeURIComponent(p + (new URL(c.req.url).search))}` : '';
  c.header('cache-control', 'no-store');
  return c.redirect(`/password${next_}`, 302);
};

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Managed hosting helpers. A host that runs Bitpify for merchants (no Cloudflare
// Access, ADMIN_WITHOUT_ACCESS=1) invites the first owner with a signed link
// instead of a setup token someone has to type. See docs/managed-hosting.md.
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types';
import { hmacSha256Hex, timingSafeEqual } from './crypto';
import { isEmail } from './util';

const MIN_SECRET = 32;
const enc = new TextEncoder();

function toB64url(s: string): string {
  let bin = '';
  for (const x of enc.encode(s)) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): string | null {
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** The claim link works only when the host set a secret of at least 32 characters. */
export function claimEnabled(secret: string | undefined): secret is string {
  return typeof secret === 'string' && secret.length >= MIN_SECRET;
}

const sign = (secret: string, payload: string) => hmacSha256Hex(secret, `admin-claim:v1:${payload}`);

/**
 * `<payload>.<signature>`. The payload is base64url JSON {"e": email, "x": expiry in ms}.
 * The host mints this with the same HMAC (docs/managed-hosting.md); a store never mints it.
 */
export async function mintClaimToken(secret: string, email: string, expiresAtMs: number): Promise<string> {
  const payload = toB64url(JSON.stringify({ e: email.trim().toLowerCase(), x: Math.floor(expiresAtMs) }));
  return `${payload}.${await sign(secret, payload)}`;
}

/** The owner's email if the token is genuine and not expired, otherwise null. */
export async function verifyClaimToken(secret: string | undefined, token: string, nowMs: number): Promise<string | null> {
  if (!claimEnabled(secret) || token.length > 600) return null;
  const dot = token.indexOf('.');
  if (dot < 1 || dot !== token.lastIndexOf('.')) return null;
  const payload = token.slice(0, dot);
  const given = token.slice(dot + 1);
  const expected = await sign(secret, payload);
  if (!timingSafeEqual(given, expected)) return null;
  const json = fromB64url(payload);
  if (!json) return null;
  let data: { e?: unknown; x?: unknown };
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof data.e !== 'string' || typeof data.x !== 'number' || !Number.isFinite(data.x)) return null;
  if (data.x <= nowMs) return null;
  const email = data.e.trim().toLowerCase();
  return isEmail(email) ? email : null;
}

/**
 * Two-step sign-in for every staff member. The owner can switch it on in
 * Settings; a managed host switches it on with ADMIN_REQUIRE_2FA=1, and then
 * the owner cannot switch it off.
 */
/**
 * Shown while two-step sign-in is required and the staff member has neither a passkey nor an authenticator app.
 * The link jumps to the passkey section of Settings → Users and permissions; the authenticator app is right under it.
 */
export const TWO_STEP_NOTICE = {
  msg: 'The owner requires two-step sign-in. Add a passkey or an authenticator app to continue.',
  cta: { label: 'Set it up', href: '/admin/settings/staff#st-passkeys' },
} as const;

export function twoStepRequired(env: { ADMIN_REQUIRE_2FA?: string }, settings: { require_staff_2fa?: number | boolean }): boolean {
  return env.ADMIN_REQUIRE_2FA === '1' || !!settings.require_staff_2fa;
}

/**
 * A suspended store (STORE_SUSPENDED=1, set by the host when a subscription lapses) is closed to visitors
 * and checkout but nothing is deleted. The admin stays open so the owner can export data and settle up;
 * payment and email webhooks (registered before this) keep working, so an order already paid is still
 * recorded; product images and paid downloads still load.
 */
export const storeSuspended = (env: { STORE_SUSPENDED?: string }) => env.STORE_SUSPENDED === '1';

const OPEN_WHEN_SUSPENDED = /^\/(admin|health)(\/|$)|^\/media\/|^\/download\//;
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const suspendedStore: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!storeSuspended(c.env) || OPEN_WHEN_SUSPENDED.test(c.req.path)) return next();
  // This answers before the later header middleware runs, so it sets its own.
  const headers = {
    'cache-control': 'no-store', 'retry-after': '3600', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  };
  const p = c.req.path;
  if (p === '/robots.txt') return c.text('User-agent: *\nDisallow: /\n', 200, { 'cache-control': 'no-store' });
  if (p.startsWith('/api/')) return c.json({ error: 'store_suspended' }, 503, headers);
  const name = escapeHtml(c.var.settings?.store_name || 'This shop');
  return c.html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name} is closed for now</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1rem;color:#222}</style></head><body><h1>${name} is closed for now</h1><p>The shop is not taking visitors or orders at the moment. Please check back later.</p></body></html>`,
    503,
    headers,
  );
};

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * SETUP_AFTER_DEPLOY=1 (off unless set; the Deploy to Cloudflare template sets it): the shop serves before the
 * address, sender and Turnstile keys are filled in, so the deploy form asks only for the generated keys.
 * Nothing opens up by this: checkout, sign-up and password reset still refuse without Turnstile.
 *
 * The address: PUBLIC_URL when set. Else the one saved when the owner account was created. Before there is an
 * owner, the address the request came in on (Workers only receives hostnames routed to it).
 */
import { setShopAddress } from '../core/store.ts';

export const setupAfterDeploy = (env: object) => (env as { SETUP_AFTER_DEPLOY?: string }).SETUP_AFTER_DEPLOY === '1';

/** What may be filled in after the first deploy. Everything else stays required. */
export const AFTER_DEPLOY: readonly string[] = ['PUBLIC_URL', 'MAIL_FROM', 'TURNSTILE_SECRET_KEY', 'PUBLIC_TURNSTILE_SITE_KEY'];

const KEY = 'public_url';
const isOrigin = (v: string) => /^https?:\/\/[^/\s]+$/.test(v);

export async function withShopAddress<E extends { DB: D1Database; PUBLIC_URL?: string }>(env: E, requestUrl?: string): Promise<E> {
  if (!setupAfterDeploy(env) || (env.PUBLIC_URL ?? '').trim()) return env;
  const saved = (await env.DB.prepare('SELECT value FROM cms_settings WHERE key = ?').bind(KEY).first<{ value: string }>())?.value;
  const url = saved && isOrigin(saved) ? saved : requestUrl ? new URL(requestUrl).origin : '';
  if (!url) return env;
  setShopAddress(url);
  return { ...env, PUBLIC_URL: url };
}

/** Called once, when the owner account is created. A later change of address is made with PUBLIC_URL. */
export async function rememberShopAddress(env: { DB: D1Database; SETUP_AFTER_DEPLOY?: string }, requestUrl: string): Promise<void> {
  if (!setupAfterDeploy(env)) return;
  await env.DB.prepare('INSERT OR IGNORE INTO cms_settings(key, value) VALUES (?, ?)').bind(KEY, new URL(requestUrl).origin).run();
}

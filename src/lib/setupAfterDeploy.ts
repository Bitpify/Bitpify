// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * SETUP_AFTER_DEPLOY=1 (off unless set; the Deploy to Cloudflare template sets it): the shop serves before the
 * address, sender and Turnstile keys are filled in, so the deploy form asks only for the generated keys.
 * Nothing opens up by this: checkout, sign-up and password reset still refuse without Turnstile.
 *
 * The address: PUBLIC_URL when set, else the one saved when the owner account was created (which takes the setup
 * token). A visitor's request never decides it: before there is an owner, the shop has no address.
 */
import { setShopAddress } from '../core/store.ts';

export const setupAfterDeploy = (env: object) => (env as { SETUP_AFTER_DEPLOY?: string }).SETUP_AFTER_DEPLOY === '1';

/** What may be filled in after the first deploy. Everything else stays required. */
export const AFTER_DEPLOY: readonly string[] = ['PUBLIC_URL', 'MAIL_FROM', 'TURNSTILE_SECRET_KEY', 'PUBLIC_TURNSTILE_SITE_KEY'];

const KEY = 'public_url';
const isOrigin = (v: string) => /^https?:\/\/[^/\s]+$/.test(v);

/** A saved address does not change, so each isolate reads it once. */
const found = new WeakMap<D1Database, string>();

export async function withShopAddress<E extends { DB: D1Database; PUBLIC_URL?: string }>(env: E): Promise<E> {
  if (!setupAfterDeploy(env) || (env.PUBLIC_URL ?? '').trim()) return env;
  let url = found.get(env.DB);
  if (!url) {
    const saved = (await env.DB.prepare('SELECT value FROM cms_settings WHERE key = ?').bind(KEY).first<{ value: string }>())?.value;
    if (!saved || !isOrigin(saved)) return env;
    // Kept only once there is an owner: until then a retried setup may still replace it.
    if (await env.DB.prepare('SELECT 1 FROM cms_admins LIMIT 1').first()) found.set(env.DB, saved);
    url = saved;
  }
  setShopAddress(url);
  return { ...env, PUBLIC_URL: url };
}

/**
 * Saves the address the owner is being created on. Called just before the owner row is written, so an owner never
 * exists without it; writes nothing once there is an owner. A later change of address is made with PUBLIC_URL.
 */
export async function rememberShopAddress(env: { DB: D1Database; SETUP_AFTER_DEPLOY?: string }, requestUrl: string): Promise<void> {
  if (!setupAfterDeploy(env)) return;
  await env.DB.prepare(
    'INSERT INTO cms_settings(key, value) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM cms_admins) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).bind(KEY, new URL(requestUrl).origin).run();
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Apps the owner let in (docs/apps.md). The shop fetches the manifest, and after the owner's yes makes a token and posts it to the
 * app's own server. From then on the app is a user of the admin API with exactly the scopes that were approved, and hears about
 * the events it named. The shop renews its token by itself; removing the app ends token and webhook in the same step.
 */
import { fetchCapped } from './fetchCapped.ts';
import type { Env } from '../types';
import { SHOP_URL } from '../core/store';
import { APP_LIMITS, checkAppUrl, readManifest, type AppManifest, type AppPlace } from '../core/apps';
import { hex, signWebhook } from '../core/webhooks';
import { notifyOwner } from '../core/notify';
import { API_BASE, TOKEN_PREFIX } from './apiTokens';
import { newId, randomToken, sha256Hex } from './crypto';
import { openSecret, sealSecret } from './secrets';
import { newWebhookSecret, secretName } from './webhooks';

type Needs = Env;
export type AppStatus = 'connecting' | 'on' | 'paused' | 'failed';
export type App = { id: string; manifestUrl: string; manifest: AppManifest; status: AppStatus; createdBy: string; createdAt: number; updatedAt: number; renewAt: number; lastError: string; secret: string };
export type AppRow = App & { tokenEnds: number | null; lastUsedAt: number | null; /** The account that let it in is still an owner: its tokens work only then. */ ownerThere: boolean; /** Why it was taken out of the directory, or ''. */ withdrawn: string };

export const OWNER_GONE = 'The owner who let it in is no owner any more, so it can do nothing. Connect it again to let it go on.';
const DAY = 86_400_000;
/** A token lives 90 days and is replaced after 60, so an app that is down for a week or two is not cut off. */
export const APP_TOKEN_DAYS = 90;
export const RENEW_AFTER_DAYS = 60;
/** The token before the new one goes on for a day: requests on their way still pass. */
const OVERLAP = DAY;
const TIMEOUT = 10_000;
const sealName = (id: string) => `app:${id}`;

const toApp = (r: any): AppRow => ({
  id: r.id, manifestUrl: r.manifest_url, manifest: JSON.parse(r.manifest), status: r.status, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
  renewAt: r.renew_at, lastError: r.last_error, secret: r.secret, tokenEnds: r.token_ends ?? null, lastUsedAt: r.last_used_at ?? null, ownerThere: r.role === 'owner', withdrawn: r.withdrawn ?? '',
});
const SELECT = `SELECT a.*, (SELECT role FROM cms_admins o WHERE o.id = a.created_by) AS role, (SELECT MAX(expires_at) FROM api_tokens t WHERE t.app_id = a.id AND t.revoked_at IS NULL) AS token_ends,
  (SELECT MAX(last_used_at) FROM api_tokens t WHERE t.app_id = a.id) AS last_used_at FROM apps a`;
export const listApps = async (db: D1Database): Promise<AppRow[]> => (await db.prepare(`${SELECT} ORDER BY a.created_at, a.id`).all()).results.map(toApp);
export const getApp = async (db: D1Database, id: string): Promise<AppRow | null> => { const r = await db.prepare(`${SELECT} WHERE a.id = ?1`).bind(id).first(); return r ? toApp(r) : null; };

/** Apps with a link on this kind of page. Reads nothing but the table, and a problem here never breaks the page. */
export async function appLinks(db: D1Database, place: AppPlace): Promise<{ app: string; name: string; label: string; index: number }[]> {
  try {
    return (await listApps(db)).filter((a) => a.status === 'on').flatMap((a) => a.manifest.links.flatMap((l, index) => (l.place === place ? [{ app: a.id, name: a.manifest.name, label: l.label, index }] : [])));
  } catch { return []; }
}

// ── The manifest ─────────────────────────────────────────────────────────
/** Fetches and reads a manifest. The address is one the owner typed: public https hosts only, no redirects, 64 KB, 10 seconds. */
export async function fetchManifest(url: string, opts: { local?: boolean; fetchImpl?: typeof fetch } = {}): Promise<{ ok: true; app: AppManifest; hash: string } | { ok: false; error: string }> {
  const no = (error: string) => ({ ok: false as const, error }), bad = checkAppUrl(url, opts.local);
  if (bad) return no(bad);
  if (new URL(url).host === new URL(SHOP_URL).host) return no('That is the address of this shop.');
  const got = await fetchCapped(url, { max: APP_LIMITS.bytes, tooBig: 'That address does not answer with an app.', agent: 'Bitpify-Apps', timeout: TIMEOUT, fetchImpl: opts.fetchImpl });
  if (!got.ok) return no(got.error);
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder().decode(got.bytes)); } catch { return no('That address does not answer with an app.'); }
  const read = readManifest(raw, url, opts.local);
  return read.ok ? { ...read, hash: await sha256Hex(JSON.stringify(read.app)) } : read;
}

// ── Talking to the app ───────────────────────────────────────────────────
type Message = { type: 'app.connected' | 'app.renewed' | 'app.removed'; [k: string]: unknown };
async function tell(env: Needs, a: Pick<App, 'id' | 'manifest' | 'secret'>, m: Message, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const secret = env.PASSWORD_PEPPER ? await openSecret(env.PASSWORD_PEPPER, sealName(a.id), a.secret) : null;
  if (!secret) return 'Its signing secret can’t be read (did PASSWORD_PEPPER change?). Remove the app and add it again.';
  const body = JSON.stringify({ ...m, installation: a.id, shop: SHOP_URL, api: `${SHOP_URL}${API_BASE}`, ...(m.type === 'app.connected' ? { secret } : {}) });
  try {
    const r = await fetchImpl(a.manifest.connectUrl, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT),
      headers: { 'content-type': 'application/json', 'user-agent': 'Bitpify-Apps/1', 'bitpify-event': m.type, 'bitpify-signature': await signWebhook(secret, Math.floor(Date.now() / 1000), body) }, body,
    });
    await r.body?.cancel().catch(() => {});
    return r.status >= 200 && r.status < 300 ? null : `The app answered with an error (${r.status}).`;
  } catch (e) { return (e as Error)?.name === 'TimeoutError' ? 'The app did not answer in time.' : 'The app could not be reached.'; }
}

/** A new token first works for just this long: enough for the app to try it while it is being connected. */
const TRIAL = 2 * 60_000;
/**
 * Makes a token and gives it to the app. Once the app took it, the token gets its full life and those before it end: at once when
 * what it may do changed, after a day otherwise. `also` is written in that same step, so if it can't be, the new token ends by
 * itself in two minutes and the old one goes on. A token the app did not take is revoked.
 */
async function handOver(env: Needs, a: App, type: 'app.connected' | 'app.renewed', now: number, fetchImpl?: typeof fetch, also: D1PreparedStatement[] = []): Promise<string | null> {
  const db = env.DB, token = TOKEN_PREFIX + randomToken(32), id = newId(12), ends = now + APP_TOKEN_DAYS * DAY;
  await db.prepare('INSERT INTO api_tokens (id, token_hash, name, scopes, hint, created_by, created_at, expires_at, app_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
    .bind(id, await sha256Hex(token), a.manifest.name, a.manifest.scopes.join(','), token.slice(-4), a.createdBy, now, now + TRIAL, a.id).run();
  const error = await tell(env, a, { type, token, token_expires_at: new Date(ends).toISOString(), scopes: a.manifest.scopes, events: a.manifest.events }, fetchImpl);
  if (error) { await db.prepare('UPDATE api_tokens SET revoked_at = ?2 WHERE id = ?1').bind(id, now).run(); return error; }
  await db.batch([
    db.prepare('UPDATE api_tokens SET expires_at = ?2 WHERE id = ?1').bind(id, ends),
    db.prepare('UPDATE api_tokens SET expires_at = MIN(expires_at, ?3) WHERE app_id = ?1 AND id <> ?2 AND revoked_at IS NULL').bind(a.id, id, type === 'app.renewed' ? now + OVERLAP : now),
    ...also,
  ]);
  return null;
}

/**
 * Connects an app that has just been approved, or again after a failure. With `next`, a new version the owner approved: it takes
 * the place of the old one only when the app took its new token, so what is shown here is always what its token can do. `by` is the
 * owner who asked: its tokens hang on that account from then on.
 */
export async function connectApp(env: Needs, id: string, by: string, next: AppManifest | null = null, fetchImpl?: typeof fetch, now = Date.now()): Promise<string | null> {
  const db = env.DB, old = await getApp(db, id);
  if (!old || (next && next.handle !== old.manifest.handle)) return 'The app is gone.';
  const a = { ...old, manifest: next ?? old.manifest, createdBy: by }, secret = env.PASSWORD_PEPPER ? await openSecret(env.PASSWORD_PEPPER, sealName(id), a.secret) : null;
  // What its page shows and what its token can do change in one step (handOver).
  const error = await handOver(env, a, 'app.connected', now, fetchImpl, secret === null ? [] : [
    db.prepare("UPDATE apps SET status = CASE status WHEN 'paused' THEN 'paused' ELSE 'on' END, last_error = '', renew_at = ?2, manifest = ?3, created_by = ?4, updated_at = ?5 WHERE id = ?1").bind(id, now + RENEW_AFTER_DAYS * DAY, JSON.stringify(a.manifest), a.createdBy, now),
    // Changed in place: events that wait for another try stay.
    ...(a.manifest.events.length ? [db.prepare(`INSERT INTO webhook_endpoints (id, url, secret, events, enabled, include_buyer, created_at, created_by, app_id)
      SELECT ?1, ?2, ?3, ?4, status = 'on', 0, ?5, ?6, ?1 FROM apps WHERE id = ?1
      ON CONFLICT (id) DO UPDATE SET url = excluded.url, secret = excluded.secret, events = excluded.events, enabled = excluded.enabled, created_by = excluded.created_by`)
      .bind(id, a.manifest.webhookUrl, await sealSecret(env.PASSWORD_PEPPER!, secretName(id), secret), a.manifest.events.join(','), now, a.createdBy)] : [db.prepare('DELETE FROM webhook_endpoints WHERE app_id = ?1').bind(id)]),
  ]);
  if (error) await db.prepare("UPDATE apps SET last_error = ?2, status = CASE status WHEN 'connecting' THEN 'failed' ELSE status END WHERE id = ?1").bind(id, error).run();
  return error;
}

/** Adds an approved app, then connects it. The limit and "one of each" are part of the insert. */
export async function addApp(env: Needs, input: { url: string; app: AppManifest; by: string }, fetchImpl?: typeof fetch, now = Date.now()): Promise<{ id: string; error: string | null } | { refused: string }> {
  if (!env.PASSWORD_PEPPER) return { refused: 'The Worker is missing its password pepper secret (PASSWORD_PEPPER), so an app can’t be connected. See the README, “After the first deploy”.' };
  const id = newId(16), res = await env.DB.prepare(`INSERT INTO apps (id, handle, manifest_url, manifest, secret, status, created_by, created_at, updated_at, renew_at)
    SELECT ?1, ?2, ?3, ?4, ?5, 'connecting', ?6, ?7, ?7, ?7 WHERE (SELECT COUNT(*) FROM apps) < ${APP_LIMITS.apps} AND NOT EXISTS (SELECT 1 FROM apps WHERE handle = ?2)`)
    .bind(id, input.app.handle, input.url, JSON.stringify(input.app), await sealSecret(env.PASSWORD_PEPPER, sealName(id), newWebhookSecret()), input.by, now).run();
  if (!res.meta.changes) return { refused: `You have this app already, or ${APP_LIMITS.apps} apps, which is the limit.` };
  return { id, error: await connectApp(env, id, input.by, null, fetchImpl, now) };
}

/** Paused: its token is refused and it hears nothing, until the owner lets it go on. */
export async function pauseApp(db: D1Database, id: string, pause: boolean): Promise<boolean> {
  const [r] = await db.batch([
    db.prepare("UPDATE apps SET status = ?2 WHERE id = ?1 AND status = ?3").bind(id, pause ? 'paused' : 'on', pause ? 'on' : 'paused'),
    db.prepare("UPDATE webhook_endpoints SET enabled = (SELECT status = 'on' FROM apps WHERE id = ?1) WHERE app_id = ?1").bind(id),
  ]);
  return r!.meta.changes === 1;
}

/** Removes the app: its tokens and its webhook go in the same step. The app is told afterwards; its answer changes nothing. */
export async function removeApp(env: Needs, a: App, ctx?: { waitUntil(p: Promise<unknown>): void } | null, fetchImpl?: typeof fetch): Promise<void> {
  await env.DB.prepare('DELETE FROM apps WHERE id = ?1').bind(a.id).run();
  const told = tell(env, a, { type: 'app.removed' }, fetchImpl).catch(() => null);
  if (ctx) ctx.waitUntil(told); else await told;
}

/** Cron: a new token for apps whose token is getting old. Tried once a day; the owner hears of it when the end is near. */
export async function renewApps(env: Needs, now = Date.now(), fetchImpl?: typeof fetch): Promise<number> {
  const due = (await env.DB.prepare(`UPDATE apps SET renew_at = ?1 + ${DAY} WHERE id IN (SELECT id FROM apps WHERE status IN ('on', 'paused') AND renew_at <= ?1 LIMIT 5) RETURNING id`).bind(now).all<{ id: string }>()).results;
  let done = 0;
  for (const { id } of due) {
    const a = await getApp(env.DB, id);
    if (!a) continue;
    const error = a.ownerThere ? await handOver(env, a, 'app.renewed', now, fetchImpl) : OWNER_GONE;
    await env.DB.prepare('UPDATE apps SET last_error = ?2, renew_at = ?3 WHERE id = ?1').bind(id, error ?? '', error ? now + DAY : now + RENEW_AFTER_DAYS * DAY).run();
    if (!error) { done++; continue; }
    const left = Math.ceil(((a.tokenEnds ?? now) - now) / DAY);
    if (left <= 8 || !a.ownerThere) await notifyOwner(env, { title: `App “${a.manifest.name}” may stop`, body: !a.ownerThere ? `${error} See Settings → Apps.` : `${error} Its access ${left > 0 ? `ends in ${left} day${left === 1 ? '' : 's'}` : 'has ended'}. See Settings → Apps.` }).catch(() => {});
  }
  return done;
}

/** The address of the app for a person in the admin, signed so the app knows which shop sent them. Good for five minutes. */
export async function openLink(env: Needs, a: App, url: string, place: '' | AppPlace, ref: string, now = Date.now()): Promise<string | null> {
  const secret = env.PASSWORD_PEPPER ? await openSecret(env.PASSWORD_PEPPER, sealName(a.id), a.secret) : null;
  if (!secret) return null;
  const t = Math.floor(now / 1000), u = new URL(url), key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(['open', t, SHOP_URL, a.id, place, ref].join('\n'))));
  for (const [k, v] of Object.entries({ shop: SHOP_URL, installation: a.id, ...(place ? { place, ref } : {}), t: String(t), sig })) u.searchParams.set(k, v);
  return u.href;
}

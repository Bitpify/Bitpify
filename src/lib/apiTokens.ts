// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Admin API tokens (migrations/0066_api_tokens.sql, docs/api.md): scopes, creation, revocation, lookup and the log.
 * A token is 256 random bits; only its SHA-256 is kept, so a copy of the database holds nothing that can be used.
 */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { newId, randomToken, sha256Hex } from './crypto.ts';

export const API_BASE = '/api/admin/v1';

/** Area, label, and whether it can be written. Nothing else exists: a token cannot reach what has no scope here. */
export const API_AREAS = [['products', 'Products', true], ['inventory', 'Inventory', true], ['orders', 'Orders', true], ['checkout', 'Checkout questions and rules', true], ['buyers', 'Buyer details', false]] as const;
export type ApiScope = 'products:read' | 'products:write' | 'inventory:read' | 'inventory:write' | 'orders:read' | 'orders:write' | 'checkout:read' | 'checkout:write' | 'buyers:read';
export const API_SCOPES: readonly ApiScope[] = API_AREAS.flatMap(([a, , write]) => (write ? [`${a}:read`, `${a}:write`] : [`${a}:read`]) as ApiScope[]);

/** Anything unknown is dropped. */
export const parseScopes = (raw: string): ApiScope[] => API_SCOPES.filter((s) => raw.split(',').includes(s));
/** Writing an area includes reading it. */
export const hasScope = (scopes: readonly ApiScope[], need: ApiScope) =>
  scopes.includes(need) || (need.endsWith(':read') && (scopes as readonly string[]).includes(need.replace(':read', ':write')));

export const TOKEN_PREFIX = 'bp_api_';
export const TOKEN_RE = /^bp_api_[A-Za-z0-9_-]{43}$/;
export const EXPIRY_DAYS = [7, 30, 90, 180, 365] as const;
export const MAX_ACTIVE_TOKENS = 20;
export const MAX_NAME = 60;
/** Requests that only read are kept this long in the log; changes as long as the activity log (lib/retention.ts). */
export const LOG_READ_DAYS = 30;

export type ApiToken = {
  id: string; name: string; scopes: ApiScope[]; hint: string;
  createdAt: number; expiresAt: number; revokedAt: number | null; lastUsedAt: number | null;
  /** False when the account that made it is no longer an owner: the token is refused. */
  ownerStillThere: boolean;
  /** Of an app (lib/apps.ts): made and renewed by the shop, works also while the API is off for your own tokens. */
  app: { id: string; status: string } | null;
};
/** Who did it, for the logs and the order's timeline. */
export const actorOf = (t: Pick<ApiToken, 'name' | 'app'>) => (t.app ? `App “${t.name}”` : `API token “${t.name}”`);

type Row = { id: string; name: string; scopes: string; hint: string; created_at: number; expires_at: number; revoked_at: number | null; last_used_at: number | null; role: string | null; app_id: string | null; app_status: string | null };
const toToken = (r: Row): ApiToken => ({
  id: r.id, name: r.name, scopes: parseScopes(r.scopes), hint: r.hint, createdAt: r.created_at, expiresAt: r.expires_at,
  revokedAt: r.revoked_at, lastUsedAt: r.last_used_at, ownerStillThere: r.role === 'owner', app: r.app_id ? { id: r.app_id, status: r.app_status ?? '' } : null,
});
const SELECT = `SELECT t.id, t.name, t.scopes, t.hint, t.created_at, t.expires_at, t.revoked_at, t.last_used_at, a.role, t.app_id, p.status AS app_status
  FROM api_tokens t LEFT JOIN cms_admins a ON a.id = t.created_by LEFT JOIN apps p ON p.id = t.app_id`;

export async function listTokens(db: D1Database): Promise<ApiToken[]> {
  return ((await db.prepare(`${SELECT} WHERE t.app_id IS NULL ORDER BY t.created_at DESC, t.id LIMIT 200`).all<Row>()).results ?? []).map(toToken);
}

export async function findToken(db: D1Database, token: string): Promise<ApiToken | null> {
  const row = await db.prepare(`${SELECT} WHERE t.token_hash = ?1`).bind(await sha256Hex(token)).first<Row>();
  return row ? toToken(row) : null;
}

export type CreatedToken = { ok: true; id: string; token: string; name: string; scopes: ApiScope[]; expiresAt: number } | { ok: false; error: string };

/**
 * The one way a token is made. The limit and the unique name among live tokens are part of the insert, so two
 * requests can't both pass them (a reloaded "token created" page is refused by the name).
 */
export async function createToken(db: D1Database, input: { name: string; scopes: readonly string[]; days: number; by: string }, now = Date.now()): Promise<CreatedToken> {
  const name = input.name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name || name.length > MAX_NAME) return { ok: false, error: `Give the token a name (up to ${MAX_NAME} characters).` };
  const scopes = parseScopes(input.scopes.join(','));
  if (!scopes.length) return { ok: false, error: 'Pick what the token may do: at least one area.' };
  if (!(EXPIRY_DAYS as readonly number[]).includes(input.days)) return { ok: false, error: 'Pick when the token expires.' };
  const token = TOKEN_PREFIX + randomToken(32);
  const id = newId(12);
  const expiresAt = now + input.days * 86_400_000;
  const res = await db.prepare(
    `INSERT INTO api_tokens (id, token_hash, name, scopes, hint, created_by, created_at, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
      WHERE (SELECT COUNT(*) FROM api_tokens WHERE app_id IS NULL AND revoked_at IS NULL AND expires_at > ?7) < ?9
        AND NOT EXISTS (SELECT 1 FROM api_tokens WHERE app_id IS NULL AND name = ?3 COLLATE NOCASE AND revoked_at IS NULL AND expires_at > ?7)`,
  ).bind(id, await sha256Hex(token), name, scopes.join(','), token.slice(-4), input.by, now, expiresAt, MAX_ACTIVE_TOKENS).run();
  if (res.meta.changes !== 1) return { ok: false, error: `There is already a live token with that name, or you have ${MAX_ACTIVE_TOKENS} live tokens. Revoke one, or pick another name.` };
  return { ok: true, id, token, name, scopes, expiresAt };
}

/** Revokes at once. Returns the name, or null when there was no live token with that id. */
export async function revokeToken(db: D1Database, id: string, now = Date.now()): Promise<string | null> {
  const row = await db.prepare('UPDATE api_tokens SET revoked_at = ?1 WHERE id = ?2 AND app_id IS NULL AND revoked_at IS NULL RETURNING name').bind(now, id).first<{ name: string }>();
  return row?.name ?? null;
}

/** `status` 0: begun, and not finished. */
export type LogEntry = { tokenId: string; tokenName: string; method: string; path: string; status: number; change?: string | null };

/** A token put in the address by mistake is not kept. */
export const logPath = (path: string) => path.replace(/bp_api_[A-Za-z0-9_-]+/g, 'bp_api_…').slice(0, 200);

export function logStatement(db: D1Database, e: LogEntry, now = Date.now()): D1PreparedStatement {
  return db.prepare('INSERT INTO api_token_log (at, token_id, token_name, method, path, status, change) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
    .bind(now, e.tokenId, e.tokenName, e.method.slice(0, 10), logPath(e.path), e.status, e.change?.slice(0, 2000) ?? null);
}

export type LogRow = { at: number; token_id: string; token_name: string; method: string; path: string; status: number; change: string | null };

export async function recentLog(db: D1Database, opts: { changesOnly?: boolean; limit?: number; app?: string } = {}): Promise<LogRow[]> {
  return (await db.prepare(`SELECT at, token_id, token_name, method, path, status, change FROM api_token_log
    WHERE ${opts.changesOnly ? 'change IS NOT NULL' : '1'} ${opts.app ? 'AND token_id IN (SELECT id FROM api_tokens WHERE app_id = ?2)' : ''} ORDER BY id DESC LIMIT ?1`).bind(...[opts.limit ?? 100, ...(opts.app ? [opts.app] : [])]).all<LogRow>()).results ?? [];
}

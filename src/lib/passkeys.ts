// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Admin passkeys (WebAuthn) as a second factor (SECURITY.md).
 *
 * A staff member with at least one passkey signs in with password + passkey.
 * Challenges are one-time tokens in cms_tokens (hashed, 5 minutes, bound to
 * the admin id). The relying party is the PUBLIC_URL host, so a passkey made
 * on one host only works there.
 */
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import type { Admin, Env } from '../types';
import { consumeToken } from './auth';
import { sha256Hex } from './crypto';
import { now } from './util';
import { STORE_NAME } from '../core/store';

const TTL = 5 * 60_000;

export type Passkey = {
  id: string; admin_id: string; public_key: string; counter: number; transports: string; name: string; created_at: number; last_used_at: number | null;
};

const rp = (env: Env) => {
  const u = new URL(env.PUBLIC_URL);
  return { id: u.hostname, origin: u.origin };
};

const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (ch) => ch.charCodeAt(0));

export const listPasskeys = async (db: D1Database, adminId: string) =>
  (await db.prepare('SELECT * FROM cms_admin_passkeys WHERE admin_id = ? ORDER BY created_at').bind(adminId).all<Passkey>()).results;

export const countPasskeys = async (db: D1Database, adminId: string) =>
  (await db.prepare('SELECT COUNT(*) AS n FROM cms_admin_passkeys WHERE admin_id = ?').bind(adminId).first<{ n: number }>())?.n ?? 0;

/**
 * Stores the options' challenge (as the browser will echo it back, base64url)
 * hashed in cms_tokens: one-time, 5 minutes, tied to `kind` + admin id.
 */
async function remember<T extends { challenge: string }>(db: D1Database, kind: string, adminId: string, options: T): Promise<T> {
  await db.prepare('INSERT INTO cms_tokens(token_hash, kind, subject, expires_at) VALUES (?,?,?,?)')
    .bind(await sha256Hex(options.challenge), kind, adminId, now() + TTL).run();
  return options;
}

const challengeCheck = (db: D1Database, kind: string, adminId: string) => async (challenge: string) =>
  (await consumeToken(db, kind, challenge)) === adminId;

// ── Registration ────────────────────────────────────────────────────────
export async function registrationOptions(env: Env, admin: Admin) {
  const existing = await listPasskeys(env.DB, admin.id);
  return remember(env.DB, 'wa_reg', admin.id, await generateRegistrationOptions({
    rpName: `${STORE_NAME} admin`,
    rpID: rp(env).id,
    userName: admin.email,
    userDisplayName: admin.name || admin.email,
    userID: new Uint8Array(new TextEncoder().encode(admin.id)) as Uint8Array<ArrayBuffer>,
    attestationType: 'none',
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports ? p.transports.split(',') : undefined })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    timeout: TTL,
  }));
}

export async function registerPasskey(env: Env, admin: Admin, response: RegistrationResponseJSON, name: string) {
  const { id, origin } = rp(env);
  const v = await verifyRegistrationResponse({
    response,
    expectedChallenge: challengeCheck(env.DB, 'wa_reg', admin.id),
    expectedOrigin: origin,
    expectedRPID: id,
    requireUserVerification: true,
  });
  if (!v.verified) return false;
  const cred = v.registrationInfo.credential;
  await env.DB.prepare(
    'INSERT INTO cms_admin_passkeys(id, admin_id, public_key, counter, transports, name, created_at) VALUES (?,?,?,?,?,?,?)',
  ).bind(cred.id, admin.id, b64u(cred.publicKey), cred.counter, (cred.transports ?? []).join(','), name.slice(0, 60) || 'Passkey', now()).run();
  return true;
}

// ── Sign-in (second step) ───────────────────────────────────────────────
export async function authenticationOptions(env: Env, adminId: string) {
  const keys = await listPasskeys(env.DB, adminId);
  return remember(env.DB, 'wa_auth', adminId, await generateAuthenticationOptions({
    rpID: rp(env).id,
    allowCredentials: keys.map((p) => ({ id: p.id, transports: p.transports ? p.transports.split(',') : undefined })),
    userVerification: 'required',
    timeout: TTL,
  }));
}

export async function verifyPasskey(env: Env, adminId: string, response: AuthenticationResponseJSON): Promise<boolean> {
  const key = await env.DB.prepare('SELECT * FROM cms_admin_passkeys WHERE id = ? AND admin_id = ?').bind(response.id, adminId).first<Passkey>();
  if (!key) return false;
  const { id, origin } = rp(env);
  const v = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challengeCheck(env.DB, 'wa_auth', adminId),
    expectedOrigin: origin,
    expectedRPID: id,
    credential: { id: key.id, publicKey: unb64u(key.public_key), counter: key.counter, transports: key.transports ? key.transports.split(',') : undefined },
    requireUserVerification: true,
  });
  if (!v.verified) return false;
  await env.DB.prepare('UPDATE cms_admin_passkeys SET counter = ?, last_used_at = ? WHERE id = ?')
    .bind(v.authenticationInfo.newCounter, now(), key.id).run();
  return true;
}

/**
 * Browser side, inline (no bundle): converts the JSON options from the server
 * into WebAuthn calls and the result back into JSON.
 */

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Authenticator-app codes (TOTP, RFC 6238) and one-time recovery codes: the
 * second sign-in factor next to passkeys. SHA-1, 6 digits, 30 seconds, which
 * every authenticator app supports.
 *
 * The secret is sealed with the Worker's pepper (like integration keys), so a
 * copy of the database alone cannot produce codes. A code is accepted once:
 * `last_step` remembers the newest time step used.
 */
import { sealSecret, openSecret } from './secrets';
import { sha256Hex } from './crypto';
import { now } from './util';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD = 30;
export const RECOVERY_COUNT = 10;

export function base32(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function unbase32(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Uint8Array.from(out);
}

export const newTotpSecret = () => base32(crypto.getRandomValues(new Uint8Array(20)));

/** The 6-digit code for one time step (RFC 4226 HOTP). */
export async function hotp(secretB32: string, counter: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', unbase32(secretB32), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setUint32(4, counter >>> 0);
  new DataView(msg.buffer).setUint32(0, Math.floor(counter / 2 ** 32));
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[19] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

const sameCode = (a: string, b: string) => {
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
};

/**
 * The time step a code belongs to (this step or one either side, for clock
 * drift), or null. Steps at or before `lastStep` are refused: a code works once.
 */
export async function matchTotp(secretB32: string, code: string, lastStep: number, atMs = Date.now()): Promise<number | null> {
  const digits = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(digits)) return null;
  const step = Math.floor(atMs / 1000 / TOTP_PERIOD);
  let hit: number | null = null;
  for (const s of [step - 1, step, step + 1]) {
    if (sameCode(await hotp(secretB32, s), digits) && s > lastStep) hit = hit === null || s > hit ? s : hit;
  }
  return hit;
}

/** What the authenticator app scans: otpauth://totp/Issuer:label?secret=…&issuer=Issuer */
export function otpauthUri(secretB32: string, issuer: string, label: string): string {
  const i = encodeURIComponent(issuer.replace(/[:]/g, ' ').trim().slice(0, 40) || 'Bitpify');
  const l = encodeURIComponent(label.replace(/[:]/g, ' ').trim().slice(0, 60) || 'admin');
  return `otpauth://totp/${i}:${l}?secret=${secretB32}&issuer=${i}&algorithm=SHA1&digits=6&period=${TOTP_PERIOD}`;
}

export const groupSecret = (s: string) => s.replace(/(.{4})/g, '$1 ').trim();

// ── Recovery codes ───────────────────────────────────────────────────────
/** Ten codes like abcde-fghij (about 50 bits each), shown once and stored hashed. */
export function newRecoveryCodes(n = RECOVERY_COUNT): string[] {
  return Array.from({ length: n }, () => {
    const s = base32(crypto.getRandomValues(new Uint8Array(7))).slice(0, 10).toLowerCase();
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
export const normalizeRecovery = (raw: string) => raw.toLowerCase().replace(/[^a-z2-7]/g, '');
const hashRecovery = (w: Who, id: string, code: string) => sha256Hex(`recovery:${w}:${id}:${normalizeRecovery(code)}`);

// ── Storage ──────────────────────────────────────────────────────────────
/** Staff and shoppers have their own tables; everything else is the same. */
export type Who = 'admin' | 'customer';
const T = (w: Who) => ({ totp: `cms_${w}_totp`, rec: `cms_${w}_recovery`, col: 'owner_id', seal: (id: string) => `totp:${w}:${id}` });
export type TotpRow = { owner_id: string; secret: string; confirmed_at: number | null; last_step: number };

export const hasTotp = async (db: D1Database, id: string, w: Who = 'admin') =>
  !!(await db.prepare(`SELECT 1 AS x FROM ${T(w).totp} WHERE owner_id = ? AND confirmed_at IS NOT NULL`).bind(id).first());

export const recoveryLeft = async (db: D1Database, id: string, w: Who = 'admin') =>
  (await db.prepare(`SELECT COUNT(*) AS n FROM ${T(w).rec} WHERE owner_id = ? AND used_at IS NULL`).bind(id).first<{ n: number }>())?.n ?? 0;

/** Starts (or restarts) enrolment: a fresh unconfirmed secret. Returns it for the QR code. */
export async function beginTotp(db: D1Database, pepper: string, id: string, w: Who = 'admin'): Promise<string> {
  const secret = newTotpSecret();
  await db.prepare(`INSERT INTO ${T(w).totp}(owner_id, secret, confirmed_at, last_step) VALUES (?, ?, NULL, 0) ON CONFLICT(owner_id) DO UPDATE SET secret = excluded.secret, confirmed_at = NULL, last_step = 0`)
    .bind(id, await sealSecret(pepper, T(w).seal(id), secret)).run();
  return secret;
}

export async function pendingTotpSecret(db: D1Database, pepper: string, id: string, w: Who = 'admin'): Promise<string | null> {
  const row = await db.prepare(`SELECT * FROM ${T(w).totp} WHERE owner_id = ? AND confirmed_at IS NULL`).bind(id).first<TotpRow>();
  return row ? openSecret(pepper, T(w).seal(id), row.secret) : null;
}

/** Confirms enrolment when `code` is right for the pending secret. */
export async function confirmTotp(db: D1Database, pepper: string, id: string, code: string, w: Who = 'admin'): Promise<boolean> {
  const secret = await pendingTotpSecret(db, pepper, id, w);
  if (!secret) return false;
  const step = await matchTotp(secret, code, 0);
  if (step === null) return false;
  const r = await db.prepare(`UPDATE ${T(w).totp} SET confirmed_at = ?, last_step = ? WHERE owner_id = ? AND confirmed_at IS NULL`).bind(now(), step, id).run();
  return !!r.meta.changes;
}

/** Checks a sign-in code and spends its time step. */
export async function verifyTotpLogin(db: D1Database, pepper: string, id: string, code: string, w: Who = 'admin'): Promise<boolean> {
  const row = await db.prepare(`SELECT * FROM ${T(w).totp} WHERE owner_id = ? AND confirmed_at IS NOT NULL`).bind(id).first<TotpRow>();
  if (!row) return false;
  const secret = await openSecret(pepper, T(w).seal(id), row.secret);
  if (!secret) return false;
  const step = await matchTotp(secret, code, row.last_step);
  if (step === null) return false;
  // Only the request that moves last_step forward is accepted: the same code can't be replayed in parallel.
  const r = await db.prepare(`UPDATE ${T(w).totp} SET last_step = ? WHERE owner_id = ? AND last_step < ?`).bind(step, id, step).run();
  return !!r.meta.changes;
}

export const removeTotp = (db: D1Database, id: string, w: Who = 'admin') => db.batch([
  db.prepare(`DELETE FROM ${T(w).totp} WHERE owner_id = ?`).bind(id),
  db.prepare(`DELETE FROM ${T(w).rec} WHERE owner_id = ?`).bind(id),
]);

/** Replaces all recovery codes with a new set; returns the codes to show once. */
export async function issueRecoveryCodes(db: D1Database, id: string, w: Who = 'admin'): Promise<string[]> {
  const codes = newRecoveryCodes();
  const t = now();
  await db.batch([
    db.prepare(`DELETE FROM ${T(w).rec} WHERE owner_id = ?`).bind(id),
    ...(await Promise.all(codes.map(async (c) => db.prepare(`INSERT INTO ${T(w).rec}(owner_id, code_hash, created_at) VALUES (?, ?, ?)`).bind(id, await hashRecovery(w, id, c), t)))),
  ]);
  return codes;
}

/** Spends one recovery code. */
export async function useRecoveryCode(db: D1Database, id: string, code: string, w: Who = 'admin'): Promise<boolean> {
  if (normalizeRecovery(code).length !== 10) return false;
  const r = await db.prepare(`UPDATE ${T(w).rec} SET used_at = ? WHERE owner_id = ? AND code_hash = ? AND used_at IS NULL`)
    .bind(now(), id, await hashRecovery(w, id, code)).run();
  return !!r.meta.changes;
}

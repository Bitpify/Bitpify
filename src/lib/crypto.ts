// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

const enc = new TextEncoder();

export function hex(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

function b64url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** URL-safe random token, `bytes` of entropy. */
export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** Short random id for rows (alphanumeric, ~95 bits for len 16). */
export function newId(len = 16): string {
  const alphabet = '0123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  // Rejection sampling: bytes at or above `limit` are dropped so every
  // character is equally likely (256 is not a multiple of the alphabet size).
  const limit = 256 - (256 % alphabet.length);
  let s = '';
  while (s.length < len) {
    for (const x of crypto.getRandomValues(new Uint8Array(len - s.length + 8))) {
      if (x < limit && s.length < len) s += alphabet[x % alphabet.length];
    }
  }
  return s;
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

export async function hmacSha256Hex(secret: string, body: ArrayBuffer | string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const data = typeof body === 'string' ? enc.encode(body) : new Uint8Array(body);
  return hex(await crypto.subtle.sign('HMAC', key, data));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Workers caps PBKDF2 at 100k iterations (OWASP asks 600k for SHA-256). The
// pepper makes up for it: a stolen database alone can't be brute-forced,
// because every hash also needs PASSWORD_PEPPER, which lives only in the
// Worker's secrets.
const PBKDF2_ITER = 100_000;

async function pbkdf2(input: Uint8Array, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', input, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return hex(bits);
}

async function peppered(password: string, pepper: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', enc.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(password)));
}

/** `pbkdf2p$` (HMAC-peppered) when a pepper is given, plain `pbkdf2$` otherwise. */
export async function hashPassword(password: string, pepper?: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  if (pepper) return `pbkdf2p$${PBKDF2_ITER}$${hex(salt)}$${await pbkdf2(await peppered(password, pepper), salt, PBKDF2_ITER)}`;
  return `pbkdf2$${PBKDF2_ITER}$${hex(salt)}$${await pbkdf2(enc.encode(password), salt, PBKDF2_ITER)}`;
}

export async function verifyPassword(password: string, stored: string | null, pepper?: string): Promise<boolean> {
  if (!stored) return false;
  const [scheme, iterStr, saltHex, hashHex] = stored.split('$');
  if (!saltHex || !hashHex || !/^[0-9a-f]+$/i.test(saltHex)) return false;
  const salt = new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16)));
  const iter = Number(iterStr);
  if (scheme === 'pbkdf2') return timingSafeEqual(await pbkdf2(enc.encode(password), salt, iter), hashHex);
  if (scheme === 'pbkdf2p' && pepper) return timingSafeEqual(await pbkdf2(await peppered(password, pepper), salt, iter), hashHex);
  return false;
}

/** An old unpeppered hash, re-hashed at the next successful login. */
export const needsRehash = (stored: string, pepper?: string) => !!pepper && stored.startsWith('pbkdf2$');

/** Used to burn equal time when the account doesn't exist. */
export const DUMMY_HASH =
  'pbkdf2$100000$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000';

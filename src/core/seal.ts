// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Field-level encryption for customer data (SECURITY.md).
 *
 * "Sealing" = anonymous public-key encryption: a fresh X25519 key pair per
 * blob, HKDF-SHA256, then AES-256-GCM. Anything that only places orders needs
 * just the PUBLIC key, so it can seal a new order but never read one back;
 * only the Bitpify Worker holds the private key. Each blob is bound to its row by additional data
 * (`<sealDomain>|v1|<table>|<row id>`), so a blob copied onto another row won't open.
 * Plaintext is padded to a multiple of 256 bytes so length leaks nothing.
 *
 * Blob format: `enc:v1:<key id>:<base64url(ephemeral public 32 | iv 12 | ciphertext+tag)>`
 *
 * Emails also get a blind index: HMAC-SHA256(PII_INDEX_KEY, lowercase email)
 * in hex, so "orders for this email" works without decrypting every row.
 *
 * Plain Web Crypto only (Workers, Pages and Node 20+), no dependencies.
 */

import { SEAL_DOMAIN } from "./store.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();
const PAD = 256;
const INFO = enc.encode(`${SEAL_DOMAIN}-seal v1`);
const PREFIX = "enc:v1:";

export type SealEnv = { PII_SEAL_PUBLIC_KEY?: string; PII_INDEX_KEY?: string };
export type OpenEnv = SealEnv & { PII_SEAL_PRIVATE_KEY?: string };

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromB64url(text: string): Uint8Array {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const hex = (buf: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const rowAad = (table: string, id: string) => `${SEAL_DOMAIN}|v1|${table}|${id}`;

export const isSealed = (v: unknown): v is string => typeof v === "string" && v.startsWith(PREFIX);

/** Key id: first 8 hex of SHA-256 of the raw public key. */
export async function keyId(publicRaw: Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", publicRaw)).slice(0, 8);
}

function pad(data: Uint8Array): Uint8Array {
  const total = Math.ceil((data.length + 4) / PAD) * PAD;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(data, 4);
  return out;
}

function unpad(data: Uint8Array): Uint8Array {
  const n = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0);
  if (n > data.length - 4) throw new Error("seal: bad padding");
  return data.slice(4, 4 + n);
}

async function aesKey(shared: ArrayBuffer, epk: Uint8Array, recipient: Uint8Array): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: concat(epk, recipient), info: INFO },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** A loaded public key, ready to seal. */
export type Sealer = { kid: string; raw: Uint8Array; key: CryptoKey };

export async function loadSealer(publicB64: string | undefined): Promise<Sealer | null> {
  const v = publicB64?.trim();
  if (!v) return null;
  const raw = fromB64url(v);
  if (raw.length !== 32) throw new Error("seal: PII_SEAL_PUBLIC_KEY must be a 32-byte X25519 key");
  const key = await crypto.subtle.importKey("raw", raw, { name: "X25519" }, true, []);
  return { kid: await keyId(raw), raw, key };
}

export async function seal(s: Sealer, value: unknown, aad: string): Promise<string> {
  const eph = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  const epk = new Uint8Array((await crypto.subtle.exportKey("raw", eph.publicKey)) as ArrayBuffer);
  const shared = await crypto.subtle.deriveBits({ name: "X25519", public: s.key } as any, eph.privateKey, 256);
  const key = await aesKey(shared, epk, s.raw);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, pad(enc.encode(JSON.stringify(value)))),
  );
  return `${PREFIX}${s.kid}:${b64url(concat(epk, iv, ct))}`;
}

/** A loaded private key, ready to open. */
export type Opener = { kid: string; raw: Uint8Array; key: CryptoKey };

/** PII_SEAL_PRIVATE_KEY = the JWK printed by scripts/gen-pii-keys.mjs. */
export async function loadOpener(privateJwk: string | undefined): Promise<Opener | null> {
  const v = privateJwk?.trim();
  if (!v) return null;
  const jwk = JSON.parse(v) as JsonWebKey & { x?: string };
  if (jwk.kty !== "OKP" || jwk.crv !== "X25519" || !jwk.d || !jwk.x) throw new Error("seal: PII_SEAL_PRIVATE_KEY must be an X25519 private JWK");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "X25519" }, false, ["deriveBits"]);
  const raw = fromB64url(jwk.x);
  return { kid: await keyId(raw), raw, key };
}

export async function open<T = unknown>(o: Opener, blob: string, aad: string): Promise<T> {
  if (!isSealed(blob)) throw new Error("seal: not a sealed value");
  const rest = blob.slice(PREFIX.length);
  const i = rest.indexOf(":");
  const kid = rest.slice(0, i);
  if (kid !== o.kid) throw new Error(`seal: blob uses key ${kid}, loaded key is ${o.kid}`);
  const bytes = fromB64url(rest.slice(i + 1));
  const epk = bytes.slice(0, 32), iv = bytes.slice(32, 44), ct = bytes.slice(44);
  const peer = await crypto.subtle.importKey("raw", epk, { name: "X25519" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "X25519", public: peer } as any, o.key, 256);
  const key = await aesKey(shared, epk, o.raw);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, ct);
  return JSON.parse(dec.decode(unpad(new Uint8Array(pt)))) as T;
}

/** Blind index of an email: hex HMAC-SHA256(PII_INDEX_KEY, trimmed lowercase Unicode-normalized email). */
export type Indexer = (email: string) => Promise<string>;

export async function loadIndexer(indexKey: string | undefined): Promise<Indexer | null> {
  const v = indexKey?.trim();
  if (!v) return null;
  if (v.length < 32) throw new Error("seal: PII_INDEX_KEY is too short");
  const key = await crypto.subtle.importKey("raw", enc.encode(v), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  // NFKC folds compatibility spellings (composed vs decomposed accents, full-width
  // forms), so one mailbox yields one blind index no matter how it was typed.
  return async (email: string) => hex(await crypto.subtle.sign("HMAC", key, enc.encode(email.trim().toLowerCase().normalize("NFKC"))));
}

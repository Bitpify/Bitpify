// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** 256-bit receipt token. Order ids stay short; this is the unguessable part. */
const RECEIPT_BYTES = 32;

export const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;

const DUMMY_SHA256 = "0".repeat(64);

export function createReceiptToken(): string {
  const bytes = new Uint8Array(RECEIPT_BYTES);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function receiptExpiresAt(now = Date.now()): string {
  return new Date(now + RECEIPT_TTL_MS).toISOString();
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** Fixed-length XOR compare. Both sides are SHA-256 digests. */
function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

/** Hash `token` and compare it to a stored SHA-256 hex digest. Never logs the token. */
export async function receiptTokenMatches(token: string, storedSha256: string | null): Promise<boolean> {
  const digest = await sha256Hex(token);
  const left = hexToBytes(digest) ?? hexToBytes(DUMMY_SHA256)!;
  const right = hexToBytes(storedSha256 ?? "") ?? hexToBytes(DUMMY_SHA256)!;
  return timingSafeEqual(left, right);
}

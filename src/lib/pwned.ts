// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Context } from 'hono';
import type { AppEnv } from '../types';
import { isLocalDev } from './devmode';

/**
 * Breached-password check (Have I Been Pwned "range" API, k-anonymity): only the first 5
 * characters of the password's SHA-1 leave the Worker, never the password or its full hash.
 * It runs when a password is chosen, not at sign-in. If the service is unreachable it says
 * nothing (null): a third-party outage must never stop someone from setting a password.
 */
export async function pwnedCount(password: string, fetchImpl: typeof fetch = fetch, timeoutMs = 2000): Promise<number | null> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(password));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const prefix = hex.slice(0, 5), suffix = hex.slice(5);
  try {
    const res = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'add-padding': 'true' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    for (const line of (await res.text()).split('\n')) {
      const [s, n] = line.trim().split(':');
      if (s === suffix) return Number(n) || 0; // padded decoy rows have a count of 0
    }
    return 0;
  } catch {
    return null;
  }
}

export const BREACHED_MESSAGE = 'That password has appeared in a known data breach, so it is not safe to use. Please choose another one.';

/** True only when the password is known to be breached. Skipped on local dev (no network in tests). */
export async function passwordBreached(c: Context<AppEnv>, password: string): Promise<boolean> {
  if (isLocalDev(c.env, c.req.url, c.req.header('host'))) return false;
  return ((await pwnedCount(password)) ?? 0) > 0;
}

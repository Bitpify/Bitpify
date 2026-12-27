// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Calls to a carrier. Errors never carry the address or the body: a Nova Poshta print address holds the API key, and
 * a request holds the buyer's address.
 */
import { CarrierUnsure } from './types';

const MAX_BYTES = 8 * 1024 * 1024;

/** The body, or an error once it is over `max` bytes. */
async function readBytes(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); throw new Error('too large'); }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return all;
}

/** One request and its whole answer within `ms`. Redirects are not followed. Throws only CarrierUnsure. */
export async function callCarrier(name: string, fetchImpl: typeof fetch, url: string, init: RequestInit, ms: number): Promise<{ status: number; type: string; bytes: Uint8Array }> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      (async () => {
        const res = await fetchImpl(url, { ...init, redirect: 'manual', signal: abort.signal });
        return { status: res.status, type: res.headers.get('content-type') ?? '', bytes: await readBytes(res, MAX_BYTES) };
      })(),
      new Promise<never>((_, no) => { timer = setTimeout(() => { no(new Error('timeout')); abort.abort(); }, ms); }),
    ]);
  } catch {
    throw new CarrierUnsure(`${name} did not answer.`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function parseJson(name: string, bytes: Uint8Array): any {
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new CarrierUnsure(`${name} gave an answer that can’t be read.`); }
}

/** A carrier's own message for staff: one line, no control characters, short. */
export const carrierText = (v: unknown, max = 180) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** "27.20" or 45 → minor units. Null for anything that is not a positive, believable price. */
export function priceCents(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 1_000_000 ? Math.round(n * 100) : null;
}

export const kg = (g: number) => String(Math.max(0.1, Math.ceil(g / 10) / 100));

export function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

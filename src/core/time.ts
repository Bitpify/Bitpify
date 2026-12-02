// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Shop-time-zone helpers (no imports, so unit tests can load this directly). */

/** Used when store.config.ts does not set `store.timeZone`. */
export const DEFAULT_SHOP_TZ = 'UTC';

/** True when `tz` is an IANA zone this runtime accepts. */
export function isIanaTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The configured IANA zone, or UTC when it is missing.
 * An unknown name throws: a typo should not silently shift every admin date.
 */
export function resolveShopTz(configured?: string | null): string {
  const tz = typeof configured === 'string' ? configured.trim() : '';
  if (!tz) return DEFAULT_SHOP_TZ;
  if (!isIanaTimeZone(tz)) throw new Error('store.timeZone must be an IANA name such as UTC');
  return tz;
}

function tzParts(ms: number, tz: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour') % 24, mi: get('minute') };
}

/** ms → "2026-11-22T14:30" in the shop time zone (for <input type="datetime-local">). */
export function toTzInput(ms: number | null | undefined, tz: string = DEFAULT_SHOP_TZ): string {
  if (ms === null || ms === undefined) return '';
  const p = tzParts(ms, tz);
  const z = (n: number) => String(n).padStart(2, '0');
  return `${p.y}-${z(p.mo)}-${z(p.d)}T${z(p.h)}:${z(p.mi)}`;
}

/** "2026-11-22T14:30" in the shop time zone → ms; null when empty or malformed. */
export function fromTzInput(v: unknown, tz: string = DEFAULT_SHOP_TZ): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const want = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (!Number.isFinite(want)) return null;
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = tzParts(guess, tz);
    const shown = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
    guess += want - shown;
  }
  return guess;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Customer segments: a saved set of filters over the people list
 * (src/lib/people.ts). Filters are AND-combined, validated here and turned into
 * a parameterized WHERE clause from a fixed list of columns — nothing from the
 * form ever reaches the SQL text. Only non-sealed columns can be filtered.
 */
export type Filters = {
  min_orders?: number;      // paid orders
  max_orders?: number;
  min_spent?: number;       // cents, paid orders
  max_spent?: number;
  last_within_days?: number; // last order is at most N days old
  last_before_days?: number; // last order is more than N days old
  countries?: string[];     // ISO 3166-1 alpha-2, country of the last order
  newsletter?: 'yes' | 'no';
  account?: 'yes' | 'no' | 'verified';
};

export const MAX_COUNTRIES = 30;
const DAY = 86_400_000;

const int = (v: unknown, max: number): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.floor(n) : undefined;
};

/** Whole currency units from a form ("12.50") to cents. */
export function toCents(v: unknown): number | undefined {
  if (v === undefined || v === null || String(v).trim() === '') return undefined;
  const n = Number(String(v).trim().replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 1e9 ? Math.round(n * 100) : undefined;
}

export function parseCountries(v: unknown): string[] {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/);
  const out: string[] = [];
  for (const x of list) {
    const c = String(x).trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(c) && !out.includes(c)) out.push(c);
  }
  return out.slice(0, MAX_COUNTRIES);
}

/** Keep only known, valid keys; anything else (including bad JSON from the DB) is dropped. */
export function normalizeFilters(input: unknown): Filters {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const f: Filters = {};
  const set = <K extends keyof Filters>(k: K, v: Filters[K] | undefined) => { if (v !== undefined) f[k] = v; };
  set('min_orders', int(i.min_orders, 100000));
  set('max_orders', int(i.max_orders, 100000));
  set('min_spent', int(i.min_spent, 1e11));
  set('max_spent', int(i.max_spent, 1e11));
  set('last_within_days', int(i.last_within_days, 36500));
  set('last_before_days', int(i.last_before_days, 36500));
  const cs = parseCountries(i.countries);
  if (cs.length) f.countries = cs;
  if (i.newsletter === 'yes' || i.newsletter === 'no') f.newsletter = i.newsletter;
  if (i.account === 'yes' || i.account === 'no' || i.account === 'verified') f.account = i.account;
  return f;
}

export function parseStored(json: string | null | undefined): Filters {
  try { return normalizeFilters(JSON.parse(json || '{}')); } catch { return {}; }
}

/** Contradictions that can never match, so the editor can say so instead of saving an empty segment. */
export function conflicts(f: Filters): string | null {
  if (f.min_orders !== undefined && f.max_orders !== undefined && f.min_orders > f.max_orders) return 'Minimum orders is above the maximum.';
  if (f.min_spent !== undefined && f.max_spent !== undefined && f.min_spent > f.max_spent) return 'Minimum spent is above the maximum.';
  if (f.last_within_days !== undefined && f.last_before_days !== undefined && f.last_before_days >= f.last_within_days) {
    return 'Last order "within" must be more days than "more than … ago".';
  }
  return null;
}

/** WHERE fragment over the people columns, with its binds. Empty filters match everyone. */
export function segmentWhere(f: Filters, at: number = Date.now()): { sql: string; binds: (string | number)[] } {
  const w: string[] = [];
  const b: (string | number)[] = [];
  const ago = (days: number) => new Date(at - days * DAY).toISOString();
  if (f.min_orders !== undefined) { w.push('n_paid >= ?'); b.push(f.min_orders); }
  if (f.max_orders !== undefined) { w.push('n_paid <= ?'); b.push(f.max_orders); }
  if (f.min_spent !== undefined) { w.push('spent >= ?'); b.push(f.min_spent); }
  if (f.max_spent !== undefined) { w.push('spent <= ?'); b.push(f.max_spent); }
  if (f.last_within_days !== undefined) { w.push('last_order IS NOT NULL AND last_order >= ?'); b.push(ago(f.last_within_days)); }
  if (f.last_before_days !== undefined) { w.push('last_order IS NOT NULL AND last_order < ?'); b.push(ago(f.last_before_days)); }
  if (f.countries?.length) { w.push(`UPPER(country) IN (${f.countries.map(() => '?').join(',')})`); b.push(...f.countries); }
  if (f.newsletter === 'yes') w.push("nl = 'subscribed'");
  if (f.newsletter === 'no') w.push("(nl IS NULL OR nl != 'subscribed')");
  if (f.account === 'yes') w.push('account_id IS NOT NULL');
  if (f.account === 'no') w.push('account_id IS NULL');
  if (f.account === 'verified') w.push('account_id IS NOT NULL AND email_verified_at IS NOT NULL');
  return { sql: w.length ? w.map((x) => `(${x})`).join(' AND ') : '1=1', binds: b };
}

/** One line for lists: "2+ orders · spent 100.00+ · last order within 90 days". */
export function describe(f: Filters, fmt: (cents: number) => string): string {
  const p: string[] = [];
  if (f.min_orders !== undefined || f.max_orders !== undefined) p.push(`${f.min_orders ?? 0}${f.max_orders !== undefined ? `–${f.max_orders}` : '+'} paid orders`);
  if (f.min_spent !== undefined || f.max_spent !== undefined) {
    p.push(`spent ${f.min_spent !== undefined ? fmt(f.min_spent) : '0'}${f.max_spent !== undefined ? ` to ${fmt(f.max_spent)}` : '+'}`);
  }
  if (f.last_within_days !== undefined) p.push(`ordered in the last ${f.last_within_days} days`);
  if (f.last_before_days !== undefined) p.push(`last order over ${f.last_before_days} days ago`);
  if (f.countries?.length) p.push(f.countries.join(', '));
  if (f.newsletter) p.push(f.newsletter === 'yes' ? 'subscribed' : 'not subscribed');
  if (f.account) p.push(f.account === 'verified' ? 'verified account' : f.account === 'yes' ? 'has account' : 'guest');
  return p.join(' · ') || 'Everyone';
}

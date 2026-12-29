// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Local delivery: which postal codes the shop delivers to itself, and the times it comes by (docs/local-delivery.md).
 * Pure; the database part is lib/localDelivery.ts. Days and times are the shop's (its time zone), never the buyer's.
 */
import { fromTzInput, toTzInput } from './time.ts';

export type DeliveryWindow = { /** 1 (Monday) to 7. */ days: number[]; /** "17:00". */ from: string; to: string; /** Orders per day; null for no limit. */ max: number | null };
export type LocalRule = { codes: string[]; windows: DeliveryWindow[]; noticeHours: number; daysAhead: number; closed: string[] };
/** A time on a day: { on: "2027-01-07", from: "17:00", to: "20:00" }. */
export type DeliveryTime = { on: string; from: string; to: string };

export const LOCAL_LIMITS = { codes: 500, windows: 40, noticeHours: 720, daysAhead: 60, max: 1000 } as const;
/** What a checkout offers at once: enough days to choose from, and a list a person can read. */
const MAX_OFFERED = 60;

// ── Postal codes ────────────────────────────────────────────────────────
/** As typed by a buyer or in a rule: capitals, without spaces and dashes. */
export const cleanCode = (v: string) => v.toUpperCase().replace(/[\s-]+/g, '');

/** One entry: "10115", "SW1*" (all that begin with it) or "10115 to 10119". Returns it tidied, or null. */
function parseCode(raw: string): string | null {
  const range = raw.split(/\s+(?:to|TO|To)\s+|\s*(?:\.\.|–)\s*/).map(cleanCode);
  if (range.length === 2) return range[0].length === range[1].length && range.every((x) => /^\d{1,12}$/.test(x)) && range[0] <= range[1] ? `${range[0]} to ${range[1]}` : null;
  // "10115-10119" would be the one code 1011510119, which nobody has.
  const dash = /^(\d{4,})\s*-\s*(\d{4,})$/.exec(raw);
  if (dash && dash[1].length === dash[2].length) return null;
  const one = cleanCode(raw);
  return /^[A-Z0-9]{1,12}\*?$/.test(one) ? one : null;
}
/** Entries on lines or between commas. Returns the entry that can't be read as `error`. */
export function parseCodes(text: string): { ok: true; codes: string[] } | { ok: false; error: string } {
  const out = new Set<string>();
  for (const raw of text.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)) {
    const code = parseCode(raw);
    if (!code) return { ok: false, error: `“${raw.slice(0, 40)}” is not a postal code. Write 10115, 101* for all that begin with 101, or 10115 to 10119.` };
    out.add(code);
  }
  return out.size > LOCAL_LIMITS.codes ? { ok: false, error: `Up to ${LOCAL_LIMITS.codes} postal codes: use 101* or a range for more.` } : { ok: true, codes: [...out] };
}
export function inArea(codes: readonly string[], postalCode: string): boolean {
  const p = cleanCode(postalCode);
  return !!p && codes.some((c) => {
    if (c.endsWith('*')) return p.startsWith(c.slice(0, -1));
    const [lo, hi] = c.split(' to ');
    return hi ? p.length === lo.length && /^\d+$/.test(p) && p >= lo && p <= hi : p === c;
  });
}

// ── Times ───────────────────────────────────────────────────────────────
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const clock = (h: string, m: string | undefined) => { const H = Number(h), M = Number(m ?? 0); return H < 24 && M < 60 ? `${String(H).padStart(2, '0')}:${String(M).padStart(2, '0')}` : H === 24 && !M ? '24:00' : null; };

function parseDays(text: string): number[] | null {
  if (!text || /^(every ?day|daily)$/i.test(text)) return [1, 2, 3, 4, 5, 6, 7];
  const out = new Set<number>();
  for (const part of text.toLowerCase().replace(/\s*[-–]\s*/g, '-').split(/[\s,]+/).filter(Boolean)) {
    const at = part.split('-').map((d) => DAYS.indexOf(d.slice(0, 3)) + 1);
    if (at.some((d) => !d) || at.length > 2) return null;
    const [a, b = a] = at;
    for (let d = a; ; d = (d % 7) + 1) { out.add(d); if (d === b) break; }
  }
  return [...out].sort((a, b) => a - b);
}
/** One time per line: "Mon-Fri 17:00-20:00", "Sat, Sun 10-14 max 5". */
export function parseWindows(text: string): { ok: true; windows: DeliveryWindow[] } | { ok: false; error: string } {
  const windows: DeliveryWindow[] = [];
  for (const line of text.split('\n').map((x) => x.trim()).filter(Boolean)) {
    const bad = (why = '') => ({ ok: false as const, error: `“${line.slice(0, 60)}” can’t be read.${why} Write a time like Mon-Fri 17:00-20:00, or Sat 10:00-14:00 max 5.` });
    const m = /^(.*?)\s*(\d{1,2})(?::(\d{2}))?\s*(?:-|–|to)\s*(\d{1,2})(?::(\d{2}))?(?:\s*,?\s*max\.?\s*(\d{1,4}))?$/i.exec(line);
    if (!m) return bad();
    const days = parseDays(m[1].replace(/:$/, '').trim()), from = clock(m[2], m[3]), to = clock(m[4], m[5]), max = m[6] ? Number(m[6]) : null;
    if (!days?.length || !from || !to || from === '24:00') return bad();
    if (from >= to) return bad(' It ends before it begins.');
    if (max !== null && (max < 1 || max > LOCAL_LIMITS.max)) return bad(` The most is from 1 to ${LOCAL_LIMITS.max}.`);
    if (windows.some((w) => w.from === from && w.to === to && w.days.some((d) => days.includes(d)))) return bad(' The same time is on another line.');
    windows.push({ days, from, to, max });
  }
  return windows.length > LOCAL_LIMITS.windows ? { ok: false, error: `Up to ${LOCAL_LIMITS.windows} delivery times.` } : { ok: true, windows };
}
export function windowText(w: DeliveryWindow): string {
  // Runs of days read as a range: Mon-Fri, Sun.
  const runs: number[][] = [];
  for (const d of w.days) { const last = runs[runs.length - 1]; if (last && last[last.length - 1] === d - 1) last.push(d); else runs.push([d]); }
  const days = w.days.length === 7 ? 'Every day' : runs.map((r) => (r.length > 2 ? `${DAY_NAMES[r[0] - 1]}-${DAY_NAMES[r[r.length - 1] - 1]}` : r.map((d) => DAY_NAMES[d - 1]).join(', '))).join(', ');
  return `${days} ${w.from}-${w.to}${w.max ? ` max ${w.max}` : ''}`;
}

const DAY = 86_400_000;
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);
export const addDay = (day: string, n = 1) => new Date(noon(day) + n * DAY).toISOString().slice(0, 10);
export const weekday = (day: string) => ((new Date(noon(day)).getUTCDay() + 6) % 7) + 1;
export const timeKey = (t: DeliveryTime) => `${t.on} ${t.from}-${t.to}`;

/** The times a buyer can still pick: soon enough to plan, not too far ahead, and with a place left (`taken`: orders by timeKey). */
export function openTimes(r: Pick<LocalRule, 'windows' | 'noticeHours' | 'daysAhead' | 'closed'>, taken: ReadonlyMap<string, number>, now: number, tz: string): DeliveryTime[] {
  const out: DeliveryTime[] = [], first = toTzInput(now, tz).slice(0, 10), closed = new Set(r.closed), earliest = now + r.noticeHours * 3_600_000;
  for (let i = 0; i <= r.daysAhead && out.length < MAX_OFFERED; i++) {
    const on = addDay(first, i), d = weekday(on);
    if (closed.has(on)) continue;
    for (const w of r.windows.filter((x) => x.days.includes(d)).sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to))) {
      const t = { on, from: w.from, to: w.to }, starts = fromTzInput(`${on}T${w.from}`, tz);
      if (starts !== null && starts >= earliest && (w.max === null || (taken.get(timeKey(t)) ?? 0) < w.max)) out.push(t);
    }
  }
  return out.slice(0, MAX_OFFERED);
}

/** A time as a page sends it. null: none; 'bad': not one. */
export function parseTime(v: unknown): DeliveryTime | null | 'bad' {
  if (v == null) return null;
  const t = v as Record<string, unknown>;
  return typeof t === 'object' && typeof t.on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.on) && !Number.isNaN(noon(t.on)) && [t.from, t.to].every((x) => typeof x === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(x))
    ? { on: t.on, from: t.from as string, to: t.to as string } : 'bad';
}
export const sameTime = (a: DeliveryTime, b: DeliveryTime) => a.on === b.on && a.from === b.from && a.to === b.to;

/** What an order keeps (orders.local_delivery): '' for the shop's own delivery without a time. */
export const storedTime = (t: DeliveryTime | null) => (t ? timeKey(t) : '');
export function timeOf(stored: string | null | undefined): DeliveryTime | null {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(stored ?? '');
  return m ? { on: m[1], from: m[2], to: m[3] } : null;
}
export const isLocal = (o: { local_delivery?: string | null }) => o.local_delivery != null;

/** "Thursday 7 January, 17:00–20:00", in the language of the page. '' when the order has no time. */
export function timeText(o: { local_delivery?: string | null }, locale: string): string {
  const t = timeOf(o.local_delivery);
  return t ? `${new Date(noon(t.on)).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}, ${t.from}–${t.to}` : '';
}

/** The rule of a rate as stored, or undefined for an ordinary rate. */
export function ruleOf(row: { local_codes?: string | null; local_windows?: string | null; local_notice_h?: number | null; local_days?: number | null; local_closed?: string | null }): LocalRule | undefined {
  const codes = (row.local_codes ?? '').split('\n').filter(Boolean);
  if (!codes.length) return undefined;
  let windows: DeliveryWindow[] = [];
  try { windows = JSON.parse(row.local_windows || '[]'); } catch { /* damaged: no times to pick, so nothing is offered that can't be kept */ }
  return { codes, windows: Array.isArray(windows) ? windows : [], noticeHours: row.local_notice_h ?? 24, daysAhead: row.local_days ?? 14, closed: (row.local_closed ?? '').split('\n').filter(Boolean) };
}

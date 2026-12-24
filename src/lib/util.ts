// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Context } from 'hono';
import type { AppEnv } from '../types';
import { isLocalDev } from './devmode';
import storeConfig from 'bitpify-store-config';
import { CURRENCY } from '../core/catalog';
import { SHOP_TZ } from '../core/store';
import { fromTzInput as fromTz, toTzInput as toTz } from '../core/time';
import { dateLocale, numberLocale, t } from '../i18n/index.ts';

export { SHOP_TZ };
/** Shop-zone wrappers. Callers that omit the zone get `store.timeZone` (UTC if unset). */
export const toTzInput = (ms: number | null | undefined, tz: string = SHOP_TZ) => toTz(ms, tz);
export const fromTzInput = (v: unknown, tz: string = SHOP_TZ) => fromTz(v, tz);

export const now = () => Date.now();

/** A pay-what-you-want line (core/pwyw.ts): the amount the buyer chose for one item, as text ("0.0005 BTC", "€12.50"). Null on a fixed-price line. */
export function chosenAmountText(l: { chosen_amount?: number | null; chosen_unit?: string | null }): string | null {
  if (l.chosen_amount == null) return null;
  if (l.chosen_unit !== 'btc') return money(l.chosen_amount);
  const t = (l.chosen_amount / 1e8).toFixed(8).replace(/\.?0+$/, '');
  return `${Number(t).toLocaleString(numberLocale(), { maximumFractionDigits: 8 })} BTC`;
}

export function money(cents: number, currency: string = CURRENCY): string {
  return new Intl.NumberFormat('en-IE', { style: 'currency', currency }).format((cents || 0) / 100);
}

/** "12.50" / "12,50" / "12" → 1250. Returns null on garbage. */
export function parseMoney(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim().replace(',', '.');
  if (s === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(parseFloat(s) * 100);
}

export function centsToInput(c: number | null | undefined): string {
  if (c === null || c === undefined) return '';
  return (c / 100).toFixed(2);
}

export function fmtDate(ms: number | null | undefined, withTime = true): string {
  if (!ms) return '—';
  const d = new Date(ms);
  return d.toLocaleString(dateLocale(), {
    day: '2-digit', month: 'short', year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    timeZone: SHOP_TZ,
  });
}

export function relTime(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return t('just now');
  if (s < 3600) return t('{n} min ago', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} h ago', { n: Math.floor(s / 3600) });
  return fmtDate(ms, false);
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'item';
}

export const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i;
export const isEmail = (s: string) => s.length <= 254 && EMAIL_RE.test(s);

/** Trim and clamp a form field. */
export function str(v: unknown, max = 200): string {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, max);
}

export function int(v: unknown, def = 0): number {
  const n = parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? n : def;
}

/**
 * The visitor's IP, for the per-address limits (sign-in, codes, orders, the store password). Cloudflare sets
 * cf-connecting-ip on every request from the internet, and a client can't forge it. X-Forwarded-For is whatever the
 * client sent, so it is read only in local development (DEV=1 on localhost); anywhere else a request without the
 * Cloudflare header counts as one shared address, which keeps the limits closed instead of open.
 */
export function clientIp(c: Context<AppEnv>): string {
  const cf = c.req.header('cf-connecting-ip')?.trim();
  if (cf) return cf;
  if (isLocalDev(c.env, c.req.url, c.req.header('host'))) return c.req.header('x-forwarded-for')?.split(',')[0].trim() || '0.0.0.0';
  return '0.0.0.0';
}

export function publicUrl(c: Context<AppEnv>, path = ''): string {
  const base = (c.env.PUBLIC_URL || new URL(c.req.url).origin).replace(/\/$/, '');
  return base + path;
}

/** Carrier id → display name, from store.config.ts, plus a catch-all. */
export const CARRIERS: Record<string, string> = {
  ...Object.fromEntries(storeConfig.carriers.map((c) => [c.id, c.name])),
  other: 'Other',
};

export function trackingUrl(carrier: string, number: string): string | null {
  if (!number) return null;
  const c = storeConfig.carriers.find((x) => x.id === carrier);
  return c ? c.trackingUrl.replace('{n}', encodeURIComponent(number)) : null;
}

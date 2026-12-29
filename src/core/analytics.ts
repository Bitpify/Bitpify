// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Cookieless store analytics (migrations/0013_analytics.sql).
 *
 * The browser sends a small beacon for page views, add-to-cart and checkout
 * (public/js/shop.js). Nothing is stored in the browser and no IP address is
 * stored: a visitor is the first 16 hex of SHA-256(daily salt, IP, user
 * agent). The salt is random per day and deleted the day after, so the
 * hash can't be reversed or followed from one day to the next. Country comes
 * from Cloudflare's edge (request.cf.country), not from the IP.
 */
import { SHOP_TZ } from './store.ts';
import { toTzInput } from './time.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;

export type HitKind = 'view' | 'cart' | 'checkout';
export type Hit = { kind: HitKind; path: string; product: string | null; referrer: string | null; source: string | null };
export type Device = 'desktop' | 'mobile' | 'tablet';

/** Days of hits kept. */
export const ANALYTICS_RETENTION_DAYS = 400;

const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|curl|wget|python|httpclient|okhttp|go-http|java\/|phantom|puppeteer|playwright|selenium/i;
export const isBot = (ua: string) => !ua || ua.length < 20 || BOT_RE.test(ua);

export function deviceOf(ua: string): Device {
  if (/iPad|Tablet|PlayBook|Silk|Kindle|Android(?!.*Mobi)/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(ua)) return 'mobile';
  return 'desktop';
}

/** The shop-time-zone day of a moment, "2026-11-22". */
export const dayOf = (ms: number, tz: string = SHOP_TZ) => toTzInput(ms, tz).slice(0, 10);

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

/**
 * A beacon body → a hit, or null. Paths keep no query string (it can carry
 * tokens: order receipts, password resets); admin and API paths are never
 * counted; referrers keep only the host.
 */
export function cleanHit(body: unknown, ownHost: string): Hit | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const kind = b.k === 'cart' || b.k === 'checkout' ? b.k : b.k === 'view' ? 'view' : null;
  if (!kind || typeof b.p !== 'string') return null;
  const path = b.p.split(/[?#]/)[0].slice(0, 200);
  if (!/^\/[\w\-./~%]*$/.test(path) || /^\/(admin|api)(\/|$)/.test(path)) return null;
  // Personal pages count as one path each, never with their tokens or ids.
  const safePath = path
    .replace(/^(\/account\/[^/]+)\/.+$/, '$1/…')
    .split('/').map((seg) => (/^[\w-]{20,}$/.test(seg) ? '…' : seg)).join('/');
  let referrer: string | null = null;
  if (typeof b.r === 'string' && b.r) {
    try {
      const u = new URL(b.r);
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      if ((u.protocol === 'https:' || u.protocol === 'http:') && host && host !== ownHost.replace(/^www\./, '') && host.length <= 100) referrer = host;
    } catch { /* not a URL */ }
  }
  const source = typeof b.u === 'string' && /^[\w.\-]{1,40}$/.test(b.u) ? b.u.toLowerCase() : null;
  const product = typeof b.s === 'string' && SLUG.test(b.s) ? b.s : null;
  return { kind, path: safePath, product, referrer, source };
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Today's salt, created on first use. */
async function saltFor(db: D1Database, day: string): Promise<string> {
  const fresh = hex(crypto.getRandomValues(new Uint8Array(16)).buffer as ArrayBuffer);
  await db.prepare('INSERT OR IGNORE INTO analytics_salts (day, salt) VALUES (?1, ?2)').bind(day, fresh).run();
  return (await db.prepare('SELECT salt FROM analytics_salts WHERE day = ?1').bind(day).first<{ salt: string }>())?.salt ?? fresh;
}

export async function visitorId(salt: string, ip: string, ua: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}|${ip}|${ua}`))).slice(0, 16);
}

export async function recordHit(db: D1Database, hit: Hit, req: { ip: string; ua: string; country: string | null; now: number }): Promise<boolean> {
  if (isBot(req.ua)) return false;
  const day = dayOf(req.now);
  const visitor = await visitorId(await saltFor(db, day), req.ip, req.ua);
  const country = req.country && /^[A-Z]{2}$/.test(req.country) && req.country !== 'XX' && req.country !== 'T1' ? req.country : null;
  await db.prepare(
    `INSERT INTO analytics_hits (day, ts, visitor, kind, path, product, referrer, source, country, device)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
  ).bind(day, req.now, visitor, hit.kind, hit.path, hit.product, hit.referrer, hit.source, country, deviceOf(req.ua)).run();
  return true;
}

/** Drops salts from before yesterday and hits older than the retention window. */
export async function pruneAnalytics(db: D1Database, now: number): Promise<{ salts: number; hits: number }> {
  const yesterday = dayOf(now - 86400_000);
  const oldest = dayOf(now - ANALYTICS_RETENTION_DAYS * 86400_000);
  const [s, h] = await db.batch([
    db.prepare('DELETE FROM analytics_salts WHERE day < ?1').bind(yesterday),
    db.prepare('DELETE FROM analytics_hits WHERE day < ?1').bind(oldest),
  ]);
  return { salts: s.meta.changes ?? 0, hits: h.meta.changes ?? 0 };
}

/** The longest period read day by day: five years. */
export const MAX_DAYS = 1830;
/** Days from `from` to `to` inclusive ("YYYY-MM-DD"), at most MAX_DAYS. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`) && out.length < MAX_DAYS; t += 86400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Percent change, or null when there's nothing to compare with. */
export const change = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);

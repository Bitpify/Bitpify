// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { keySlugSql } from '../core/catalog';
import { change, dayOf, daysBetween } from '../core/analytics';
import { toTzInput } from './util';

type D1Database = import('@cloudflare/workers-types').D1Database;

export const RANGES = [
  { id: 'today', label: 'Today', days: 1 },
  { id: '7d', label: 'Last 7 days', days: 7 },
  { id: '30d', label: 'Last 30 days', days: 30 },
  { id: '90d', label: 'Last 90 days', days: 90 },
  { id: '12m', label: 'Last 12 months', days: 365 },
] as const;
export type RangeId = (typeof RANGES)[number]['id'];

type Row = { label: string; value: number; extra?: number };
export type Report = {
  from: string; to: string; days: string[];
  totals: { visitors: number; views: number; orders: number; paid: number; sales: number; aov: number; conversion: number };
  changes: Record<'visitors' | 'views' | 'orders' | 'sales' | 'aov' | 'conversion', number | null>;
  daily: { day: string; visitors: number; views: number; sales: number; paid: number }[];
  funnel: { label: string; value: number }[];
  pages: Row[]; referrers: Row[]; sources: Row[]; countries: Row[]; devices: Row[];
  products: { slug: string; name: string; views: number; carts: number; units: number; revenue: number }[];
};

/** Milliseconds the shop's clock is ahead of UTC right now (for SQL day grouping of orders). */
export const tzOffset = (now: number) => Date.parse(`${toTzInput(now)}:00Z`) - Math.floor(now / 60_000) * 60_000;

// What a paid order sold. Selling a gift card is not a sale yet: it counts when the card is spent.
export const SALES = 'o.total_cents + COALESCE(m.shipping_cents, 0) - COALESCE((SELECT SUM(g.line_cents) FROM order_lines g WHERE g.order_id = o.id AND g.gift_card = 1), 0)';
export const PAID_AT = "COALESCE(m.paid_at, CAST(strftime('%s', o.updated_at) AS INTEGER) * 1000)";
const CREATED = "CAST(strftime('%s', o.created_at) AS INTEGER) * 1000";
export const sqlDay = (msExpr: string) => `date((${msExpr} + ?3) / 1000, 'unixepoch')`;

async function totalsFor(db: D1Database, from: string, to: string, off: number) {
  const [hits, placed, paid] = await db.batch<any>([
    db.prepare(`SELECT COALESCE(SUM(v), 0) AS visitors, COALESCE(SUM(n), 0) AS views FROM
      (SELECT COUNT(DISTINCT visitor) AS v, SUM(kind = 'view') AS n FROM analytics_hits WHERE day BETWEEN ?1 AND ?2 GROUP BY day)`).bind(from, to),
    db.prepare(`SELECT COUNT(*) AS n, COUNT(CASE WHEN o.channel = 'pos' THEN 1 END) AS counter FROM orders o WHERE ${sqlDay(CREATED)} BETWEEN ?1 AND ?2`).bind(from, to, off),
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${SALES}), 0) AS cents
      FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id
      WHERE o.status IN ('paid', 'shipped') AND o.balance_open = 0 AND ${sqlDay(PAID_AT)} BETWEEN ?1 AND ?2`).bind(from, to, off),
  ]);
  const h = hits.results[0] ?? {}, p = paid.results[0] ?? {};
  const visitors = h.visitors ?? 0, orders = placed.results[0]?.n ?? 0;
  // Counter sales have no visit behind them.
  const online = orders - (placed.results[0]?.counter ?? 0);
  return {
    visitors, views: h.views ?? 0, orders, paid: p.n ?? 0, sales: p.cents ?? 0,
    aov: p.n ? Math.round(p.cents / p.n) : 0,
    conversion: visitors ? Math.round((online / visitors) * 10000) / 100 : 0,
  };
}

export async function analyticsReport(db: D1Database, range: RangeId, now = Date.now()): Promise<Report> {
  const spec = RANGES.find((r) => r.id === range) ?? RANGES[2];
  const to = dayOf(now);
  const from = dayOf(now - (spec.days - 1) * 86400_000);
  const prevTo = dayOf(now - spec.days * 86400_000);
  const prevFrom = dayOf(now - (2 * spec.days - 1) * 86400_000);
  const off = tzOffset(now);
  const visitorDay = "day || visitor";
  const top = (col: string, where = "kind = 'view'") =>
    db.prepare(`SELECT COALESCE(${col}, '') AS label, COUNT(DISTINCT ${visitorDay}) AS value, COUNT(*) AS extra FROM analytics_hits
      WHERE day BETWEEN ?1 AND ?2 AND ${where} GROUP BY label ORDER BY value DESC, extra DESC LIMIT 10`).bind(from, to);
  const [daily, sales, funnel, pages, refs, sources, countries, devices, prodHits, prodSales] = await db.batch<any>([
    db.prepare(`SELECT day, COUNT(DISTINCT visitor) AS visitors, SUM(kind = 'view') AS views FROM analytics_hits WHERE day BETWEEN ?1 AND ?2 GROUP BY day`).bind(from, to),
    db.prepare(`SELECT ${sqlDay(PAID_AT)} AS day, COUNT(*) AS n, SUM(${SALES}) AS cents
      FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id
      WHERE o.status IN ('paid', 'shipped') AND o.balance_open = 0 AND ${sqlDay(PAID_AT)} BETWEEN ?1 AND ?2 GROUP BY day`).bind(from, to, off),
    db.prepare(`SELECT COUNT(DISTINCT ${visitorDay}) AS visitors,
        COUNT(DISTINCT CASE WHEN kind = 'view' AND product IS NOT NULL THEN ${visitorDay} END) AS product,
        COUNT(DISTINCT CASE WHEN kind = 'cart' THEN ${visitorDay} END) AS cart,
        COUNT(DISTINCT CASE WHEN kind = 'checkout' THEN ${visitorDay} END) AS checkout
      FROM analytics_hits WHERE day BETWEEN ?1 AND ?2`).bind(from, to),
    top('path'),
    top('referrer'),
    top('source', "kind = 'view' AND source IS NOT NULL"),
    top('country'),
    top('device'),
    db.prepare(`SELECT h.product AS slug, COALESCE(p.name, h.product) AS name,
        COUNT(DISTINCT CASE WHEN h.kind = 'view' THEN h.day || h.visitor END) AS views,
        COUNT(DISTINCT CASE WHEN h.kind = 'cart' THEN h.day || h.visitor END) AS carts
      FROM analytics_hits h LEFT JOIN products p ON p.slug = h.product
      WHERE h.day BETWEEN ?1 AND ?2 AND h.product IS NOT NULL GROUP BY h.product`).bind(from, to),
    db.prepare(`SELECT ${keySlugSql('l.slug')} AS slug, COALESCE(MAX(p.name), ${keySlugSql('l.slug')}) AS name, SUM(l.quantity) AS units, SUM(l.line_cents + l.addon_cents) AS revenue
      FROM order_lines l JOIN orders o ON o.id = l.order_id LEFT JOIN cms_order_meta m ON m.order_id = o.id
      LEFT JOIN products p ON p.slug = ${keySlugSql('l.slug')}
      WHERE o.status IN ('paid', 'shipped') AND o.balance_open = 0 AND ${sqlDay(PAID_AT)} BETWEEN ?1 AND ?2 GROUP BY 1`).bind(from, to, off),
  ]);
  const [totals, prev] = await Promise.all([totalsFor(db, from, to, off), totalsFor(db, prevFrom, prevTo, off)]);
  const days = daysBetween(from, to);
  const byDay = new Map((daily.results as any[]).map((r) => [r.day, r]));
  const salesByDay = new Map((sales.results as any[]).map((r) => [r.day, r]));
  const f = funnel.results[0] ?? {};
  const products = new Map<string, Report['products'][number]>();
  for (const r of prodHits.results as any[]) products.set(r.slug, { slug: r.slug, name: r.name, views: r.views, carts: r.carts, units: 0, revenue: 0 });
  for (const r of prodSales.results as any[]) {
    const p = products.get(r.slug) ?? { slug: r.slug, name: r.name, views: 0, carts: 0, units: 0, revenue: 0 };
    products.set(r.slug, { ...p, units: r.units, revenue: r.revenue });
  }
  const rows = (x: any) => (x.results as any[]).map((r) => ({ label: r.label, value: r.value, extra: r.extra }));
  return {
    from, to, days,
    totals,
    changes: {
      visitors: change(totals.visitors, prev.visitors), views: change(totals.views, prev.views), orders: change(totals.orders, prev.orders),
      sales: change(totals.sales, prev.sales), aov: change(totals.aov, prev.aov), conversion: change(totals.conversion, prev.conversion),
    },
    daily: days.map((day) => ({ day, visitors: byDay.get(day)?.visitors ?? 0, views: byDay.get(day)?.views ?? 0, sales: salesByDay.get(day)?.cents ?? 0, paid: salesByDay.get(day)?.n ?? 0 })),
    funnel: [
      { label: 'Visited the store', value: f.visitors ?? 0 },
      { label: 'Viewed a product', value: f.product ?? 0 },
      { label: 'Added to cart', value: f.cart ?? 0 },
      { label: 'Reached checkout', value: f.checkout ?? 0 },
      { label: 'Sent an order request', value: totals.orders },
      { label: 'Paid', value: totals.paid },
    ],
    pages: rows(pages), referrers: rows(refs), sources: rows(sources), countries: rows(countries), devices: rows(devices),
    products: [...products.values()].sort((a, b) => b.revenue - a.revenue || b.views - a.views).slice(0, 15),
  };
}

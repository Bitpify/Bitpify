// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Reports (Admin → Analytics → Reports). "Sales" is the figure of the Analytics page: paid orders (paid or shipped) by
 * payment date in the shop's time zone, goods after discounts plus shipping, tips and import duties, without gift card sales (they
 * count when a card is spent) and without VAT added on top of prices. Refunds are not taken off; they are shown apart.
 * Everything here is totals: no name, email or address is read, and buyers are told apart by the blind email index only.
 */
import { change, dayOf, daysBetween } from '../core/analytics';
import { keySlugSql } from '../core/catalog';
import { countryName } from '../core/countries';
import { csvLine } from '../core/productCsv';
import { PAID_AT, SALES, sqlDay, tzOffset } from './analytics';

type D1Database = import('@cloudflare/workers-types').D1Database;

export const REPORTS = [
  { id: 'time', label: 'Sales over time' },
  { id: 'product', label: 'By product' },
  { id: 'variant', label: 'By variant' },
  { id: 'country', label: 'By country' },
  { id: 'discount', label: 'By discount' },
  { id: 'channel', label: 'By sales channel' },
  { id: 'buyers', label: 'New and returning' },
  { id: 'stock', label: 'Stock' },
] as const;
export type ReportId = (typeof REPORTS)[number]['id'];

export const PRESETS = [
  { id: 'today', label: 'Today' }, { id: '7d', label: 'Last 7 days' }, { id: '30d', label: 'Last 30 days' }, { id: '90d', label: 'Last 90 days' },
  { id: '12m', label: 'Last 12 months' }, { id: 'month', label: 'This month' }, { id: 'last-month', label: 'Last month' }, { id: 'year', label: 'This year' }, { id: 'custom', label: 'Custom' },
] as const;
export type PresetId = (typeof PRESETS)[number]['id'];

/** The longest custom period: five years of days. */
const MAX_DAYS = 1830;
/** Rows a CSV file holds at most. */
export const MAX_ROWS = 10_000;

export type Period = { preset: PresetId; from: string; to: string; prevFrom: string; prevTo: string; days: number };

const DAY = 86400_000;
const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);
export const addDays = (day: string, n: number) => new Date(noon(day) + n * DAY).toISOString().slice(0, 10);
const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(noon(s)) && addDays(s, 0) === s && s >= '2000-01-01' && s <= '2100-01-01';

/** The period asked for, and the same number of days just before it. The presets Analytics has give the same days. */
export function periodOf(q: { range?: string; from?: string; to?: string }, now = Date.now()): Period {
  let preset: PresetId = PRESETS.find((p) => p.id === q.range)?.id ?? '30d';
  const today = dayOf(now);
  const back = (days: number) => dayOf(now - (days - 1) * DAY);
  let from = back(30), to = today;
  if (preset === 'today') from = today;
  else if (preset === '7d') from = back(7);
  else if (preset === '90d') from = back(90);
  else if (preset === '12m') from = back(365);
  else if (preset === 'month') from = `${today.slice(0, 7)}-01`;
  else if (preset === 'last-month') { to = addDays(`${today.slice(0, 7)}-01`, -1); from = `${to.slice(0, 7)}-01`; }
  else if (preset === 'year') from = `${today.slice(0, 4)}-01-01`;
  else if (preset === 'custom') {
    if (isDay(q.from) && isDay(q.to)) {
      [from, to] = q.from <= q.to ? [q.from, q.to] : [q.to, q.from];
      if (addDays(from, MAX_DAYS - 1) < to) from = addDays(to, 1 - MAX_DAYS);
    } else preset = '30d';
  }
  const days = Math.round((noon(to) - noon(from)) / DAY) + 1;
  return { preset, from, to, prevFrom: addDays(from, -days), prevTo: addDays(from, -1), days };
}

/**
 * The paid orders of days ?1..?2 (?3 = the zone's offset, ?4 = a day safely before ?1). The last condition is the one the
 * index serves: an order can't have changed last before it was paid.
 */
const PAID = `FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id
  WHERE o.status IN ('paid', 'shipped') AND o.balance_open = 0 AND o.updated_at >= ?4 AND ${sqlDay(PAID_AT)} BETWEEN ?1 AND ?2`;
type Span = { from: string; to: string };
const binds = (s: Span, off: number) => [s.from, s.to, off, addDays(s.from, -3)] as const;
const all = async <T>(db: D1Database, sql: string, ...args: unknown[]) => (await db.prepare(sql).bind(...args).all<T>()).results ?? [];

export type Totals = { orders: number; sales: number; goods: number; shipping: number; tips: number; duties: number; discounts: number; vatInside: number; vatAdded: number; refunds: number };
type DayRow = Omit<Totals, 'refunds'> & { day: string };

async function byDay(db: D1Database, span: Span, off: number): Promise<DayRow[]> {
  return all<DayRow>(db, `SELECT ${sqlDay(PAID_AT)} AS day, COUNT(*) AS orders, SUM(${SALES}) AS sales,
      SUM(${SALES} - COALESCE(m.shipping_cents, 0) - o.tip_cents - o.duty_cents) AS goods, SUM(COALESCE(m.shipping_cents, 0)) AS shipping, SUM(o.tip_cents) AS tips, SUM(o.duty_cents) AS duties,
      SUM(o.discount_cents) AS discounts,
      SUM(CASE WHEN o.vat_mode = 'exclusive' THEN 0 ELSE COALESCE(o.vat_cents, 0) END) AS vatInside,
      SUM(CASE WHEN o.vat_mode = 'exclusive' THEN COALESCE(o.vat_cents, 0) ELSE 0 END) AS vatAdded
    ${PAID} GROUP BY day`, ...binds(span, off));
}

/** Refunds issued in the period (by the day they were issued), per day. */
async function refundsByDay(db: D1Database, span: Span, off: number): Promise<Map<string, number>> {
  const rows = await all<{ day: string; cents: number }>(db, `SELECT ${sqlDay('r.created_at')} AS day, SUM(r.amount_cents) AS cents FROM order_refunds r
    WHERE ${sqlDay('r.created_at')} BETWEEN ?1 AND ?2 GROUP BY day`, span.from, span.to, off);
  return new Map(rows.map((r) => [r.day, r.cents]));
}

const zero = (): Totals => ({ orders: 0, sales: 0, goods: 0, shipping: 0, tips: 0, duties: 0, discounts: 0, vatInside: 0, vatAdded: 0, refunds: 0 });
const add = (into: Totals, r: Partial<Totals>) => { for (const k of Object.keys(into) as (keyof Totals)[]) into[k] += r[k] ?? 0; return into; };

export async function totals(db: D1Database, span: Span, now = Date.now()): Promise<Totals> {
  const off = tzOffset(now);
  const [days, refunds] = await Promise.all([byDay(db, span, off), refundsByDay(db, span, off)]);
  const t = days.reduce((n, d) => add(n, d), zero());
  for (const c of refunds.values()) t.refunds += c;
  return t;
}

export type Kind = 'text' | 'int' | 'money' | 'pct' | 'days' | 'dec';
export type Column = { key: string; label: string; kind: Kind };
export type Row = Record<string, string | number | null>;
export type Table = { columns: Column[]; rows: Row[]; sort: string; dir: 'asc' | 'desc' };

const col = (key: string, label: string, kind: Kind = 'int'): Column => ({ key, label, kind });
const text = (key: string, label: string) => col(key, label, 'text');
const money = (key: string, label: string) => col(key, label, 'money');
const compareCols = [money('prevSales', 'Previous period'), col('change', 'Change', 'pct')];
const compared = (rows: Row[], prev: Map<string, number>, keyOf: (r: Row) => string, field = 'sales') =>
  rows.map((r) => { const was = prev.get(keyOf(r)) ?? 0; return { ...r, prevSales: was, change: change(Number(r[field]), was) }; });
const per = (cents: number, n: number) => (n ? Math.round(cents / n) : 0);

export type By = 'day' | 'week' | 'month';
export const byOf = (wanted: string | undefined, days: number): By => (wanted === 'day' || wanted === 'week' || wanted === 'month' ? wanted : days <= 62 ? 'day' : days <= 400 ? 'week' : 'month');
/** The bucket a day belongs to: itself, its Monday, or its month. */
const bucket = (day: string, by: By) => (by === 'day' ? day : by === 'month' ? day.slice(0, 7) : addDays(day, -((new Date(noon(day)).getUTCDay() + 6) % 7)));

async function timeReport(db: D1Database, p: Period, off: number, by: By): Promise<Table> {
  const [days, before, refunds] = await Promise.all([byDay(db, p, off), byDay(db, { from: p.prevFrom, to: p.prevTo }, off), refundsByDay(db, p, off)]);
  const found = new Map(days.map((d) => [d.day, d]));
  const prev = new Map(before.map((d) => [d.day, d.sales]));
  const groups = new Map<string, Totals & { prevSales: number }>();
  for (const day of daysBetween(p.from, p.to)) {
    const key = bucket(day, by);
    const g = groups.get(key) ?? { ...zero(), prevSales: 0 };
    add(g, { ...found.get(day), refunds: refunds.get(day) ?? 0 });
    g.prevSales += prev.get(addDays(day, -p.days)) ?? 0;
    groups.set(key, g);
  }
  return {
    columns: [text('period', by === 'day' ? 'Day' : by === 'week' ? 'Week of' : 'Month'), col('orders', 'Orders'), money('goods', 'Goods'), money('shipping', 'Shipping'), money('tips', 'Tips'), money('duties', 'Import duties'), money('sales', 'Sales'), money('aov', 'Average order'),
      money('discounts', 'Discounts given'), money('vatInside', 'VAT inside sales'), money('vatAdded', 'VAT added on top'), money('refunds', 'Refunds issued'), ...compareCols],
    rows: [...groups].map(([period, g]) => ({ period, ...g, aov: per(g.sales, g.orders), change: change(g.sales, g.prevSales) })),
    sort: 'period', dir: 'asc',
  };
}

/** Order lines of the period's paid orders, gift card sales left out. */
const LINES = `FROM (SELECT o.id, o.vat_relief_cents AS relief ${PAID}) s JOIN order_lines l ON l.order_id = s.id`;

/** What one unit cost when it was sold (migrations/0091), or costs today for a sale without that. */
export const LINE_COST = 'COALESCE(l.cost_cents, cv.cost_cents, cp.cost_cents)';

async function lineReport(db: D1Database, p: Period, off: number, variants: boolean, cost: boolean): Promise<Table> {
  const group = variants ? 'l.slug' : keySlugSql('l.slug');
  const sql = `SELECT g.key, g.units, g.orders, g.sales, g.title, p.slug AS slug, COALESCE(p.name, ${keySlugSql('g.key')}) AS name, COALESCE(v.sku, '') AS sku, g.cost
    FROM (SELECT ${group} AS key, SUM(l.quantity) AS units, COUNT(DISTINCT l.order_id) AS orders,
        SUM(l.line_cents + l.addon_cents - CASE WHEN s.relief > 0 THEN COALESCE(l.vat_cents, 0) ELSE 0 END) AS sales, MAX(l.variant_title) AS title,
        CASE WHEN COUNT(*) = COUNT(${LINE_COST}) THEN SUM(l.quantity * ${LINE_COST}) END AS cost
      ${LINES}
        LEFT JOIN products cp ON cp.slug = ${keySlugSql('l.slug')}
        LEFT JOIN product_variants cv ON cv.product_slug = cp.slug AND cv.id = substr(l.slug, instr(l.slug || ':', ':') + 1)
      WHERE l.gift_card = 0 GROUP BY 1) g
    LEFT JOIN products p ON p.slug = ${keySlugSql('g.key')}
    LEFT JOIN product_variants v ON instr(g.key, ':') > 0 AND v.product_slug = p.slug AND v.id = substr(g.key, instr(g.key, ':') + 1)`;
  type R = { key: string; units: number; orders: number; sales: number; title: string | null; name: string; sku: string; cost: number | null };
  const [rows, before] = await Promise.all([all<R>(db, sql, ...binds(p, off)), all<R>(db, sql, ...binds({ from: p.prevFrom, to: p.prevTo }, off))]);
  const prev = new Map(before.map((r) => [r.key, r.sales]));
  const profit = (r: R) => {
    if (r.cost === null) return { cost: null, profit: null, margin: null };
    const c = r.cost;
    return { cost: c, profit: r.sales - c, margin: r.sales ? Math.round(((r.sales - c) / r.sales) * 1000) / 10 : null };
  };
  return {
    columns: [text('name', 'Product'), ...(variants ? [text('variant', 'Variant'), text('sku', 'SKU')] : []), col('units', 'Units'), col('orders', 'Orders'), money('sales', 'Line sales'),
      ...(cost ? [money('cost', 'Cost'), money('profit', 'Profit'), col('margin', 'Margin', 'pct')] : []), ...compareCols],
    rows: compared(rows.map((r) => ({ key: r.key, name: r.name, variant: r.title ?? '', sku: r.sku, units: r.units, orders: r.orders, sales: r.sales, ...(cost ? profit(r) : {}) })), prev, (r) => String(r.key)),
    sort: 'sales', dir: 'desc',
  };
}

/** A report that splits the paid orders by one expression of the order. */
async function orderReport(db: D1Database, p: Period, off: number, expr: string): Promise<{ rows: { key: string; orders: number; sales: number }[]; prev: Map<string, number> }> {
  const sql = `SELECT ${expr} AS key, COUNT(*) AS orders, SUM(${SALES}) AS sales ${PAID} GROUP BY 1`;
  const [rows, before] = await Promise.all([
    all<{ key: string; orders: number; sales: number }>(db, sql, ...binds(p, off)),
    all<{ key: string; orders: number; sales: number }>(db, sql, ...binds({ from: p.prevFrom, to: p.prevTo }, off)),
  ]);
  return { rows, prev: new Map(before.map((r) => [r.key, r.sales])) };
}

export const CHANNELS: Record<string, string> = { web: 'Online store', admin: 'Staff order', pos: 'Point of sale' };
/** Where an order was sold: orders.channel where set, else whether staff made it. */
export const CHANNEL_SQL = "COALESCE(NULLIF(o.channel, ''), m.source, 'web')";

async function splitReport(db: D1Database, p: Period, off: number, id: 'country' | 'channel'): Promise<Table> {
  const { rows, prev } = await orderReport(db, p, off, id === 'country' ? 'o.buyer_country' : CHANNEL_SQL);
  const label = (k: string) => (id === 'country' ? countryName(k) || k : CHANNELS[k] ?? k);
  return {
    columns: [text('name', id === 'country' ? 'Country' : 'Channel'), col('orders', 'Orders'), money('sales', 'Sales'), money('aov', 'Average order'), ...compareCols],
    rows: compared(rows.map((r) => ({ key: r.key, name: label(r.key), orders: r.orders, sales: r.sales, aov: per(r.sales, r.orders) })), prev, (r) => String(r.key)),
    sort: 'sales', dir: 'desc',
  };
}

/** Each discount an order got: the recorded list, or on orders from before it, the order's title and amount. */
const DISCOUNTS = `CASE WHEN o.discount_lines IS NOT NULL AND json_valid(o.discount_lines) THEN o.discount_lines
  WHEN o.discount_cents > 0 OR o.discount_title IS NOT NULL THEN json_array(json_object('title', o.discount_title, 'amountCents', o.discount_cents))
  ELSE '[]' END`;

async function discountReport(db: D1Database, p: Period, off: number): Promise<Table> {
  const sql = `SELECT COALESCE(json_extract(j.value, '$.code'), '') AS code, COALESCE(json_extract(j.value, '$.title'), '') AS title,
      COUNT(*) AS orders, SUM(COALESCE(json_extract(j.value, '$.amountCents'), 0)) AS amount, SUM(s.sales) AS sales
    FROM (SELECT ${DISCOUNTS} AS d, ${SALES} AS sales ${PAID}) s, json_each(s.d) j GROUP BY 1, 2`;
  type R = { code: string; title: string; orders: number; amount: number; sales: number };
  const [rows, before] = await Promise.all([all<R>(db, sql, ...binds(p, off)), all<R>(db, sql, ...binds({ from: p.prevFrom, to: p.prevTo }, off))]);
  const key = (code: string, title: string) => JSON.stringify([code, title]);
  return {
    columns: [text('name', 'Discount'), text('code', 'Code'), col('orders', 'Orders'), money('amount', 'Amount taken off'), money('sales', 'Sales of those orders'), ...compareCols],
    rows: compared(rows.map((r) => ({ key: key(r.code, r.title), name: r.title || 'Discount', code: r.code, orders: r.orders, amount: r.amount, sales: r.sales })), new Map(before.map((r) => [key(r.code, r.title), r.sales])), (r) => String(r.key)),
    sort: 'amount', dir: 'desc',
  };
}

async function buyersReport(db: D1Database, p: Period, off: number): Promise<Table> {
  // One row per buyer of the period, then whether that buyer had paid for an order before it (by the email's blind index).
  const sql = `WITH b AS (SELECT o.buyer_email_idx AS idx, COUNT(*) AS orders, SUM(${SALES}) AS sales ${PAID} GROUP BY o.buyer_email_idx)
    SELECT CASE WHEN b.idx IS NULL THEN 'unknown'
        WHEN EXISTS (SELECT 1 FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id
          WHERE o.buyer_email_idx = b.idx AND o.status IN ('paid', 'shipped') AND o.balance_open = 0 AND ${sqlDay(PAID_AT)} < ?1) THEN 'returning'
        ELSE 'new' END AS key,
      COUNT(b.idx) AS buyers, SUM(b.orders) AS orders, SUM(b.sales) AS sales
    FROM b GROUP BY 1`;
  type R = { key: string; buyers: number; orders: number; sales: number };
  const [rows, before] = await Promise.all([all<R>(db, sql, ...binds(p, off)), all<R>(db, sql, ...binds({ from: p.prevFrom, to: p.prevTo }, off))]);
  const NAMES: Record<string, string> = { new: 'New buyers', returning: 'Returning buyers', unknown: 'No email on record' };
  return {
    columns: [text('name', 'Buyers'), col('buyers', 'Buyers'), col('orders', 'Orders'), money('sales', 'Sales'), money('aov', 'Average order'), ...compareCols],
    rows: compared(rows.map((r) => ({ key: r.key, name: NAMES[r.key], buyers: r.buyers, orders: r.orders, sales: r.sales, aov: per(r.sales, r.orders) })), new Map(before.map((r) => [r.key, r.sales])), (r) => String(r.key)),
    sort: 'sales', dir: 'desc',
  };
}

/** What is in stock now (at every location, also those that don't sell online, and on the way between them), and how long it lasts at the rate it sold during the period. */
async function stockReport(db: D1Database, p: Period, off: number, cost: boolean, perBtc: number | null): Promise<Table> {
  const [items, sold] = await Promise.all([
    all<{ key: string; name: string; variant: string; sku: string; price: number; unit: string; cost: number | null; units: number }>(db,
      `SELECT i.*, COALESCE((SELECT SUM(l.qty) FROM stock_levels l WHERE l.slug = i.key), s.qty, 0) + COALESCE(w.units, 0) AS units FROM (
         SELECT p.slug AS key, p.name, '' AS variant, '' AS sku, p.price_cents AS price, p.price_unit AS unit, p.cost_cents AS cost
           FROM products p WHERE p.options = '[]' AND p.status <> 'archived' AND p.gift_card = 0 AND p.slug NOT IN (SELECT bundle_slug FROM bundle_items)
         UNION ALL
         SELECT p.slug || ':' || v.id, p.name, v.option1 || COALESCE(' / ' || v.option2, '') || COALESCE(' / ' || v.option3, ''), v.sku, v.price_cents, p.price_unit, COALESCE(v.cost_cents, p.cost_cents)
           FROM products p JOIN product_variants v ON v.product_slug = p.slug WHERE p.options <> '[]' AND p.status <> 'archived' AND p.gift_card = 0
       ) i LEFT JOIN stock s ON s.slug = i.key LEFT JOIN units_moving w ON w.slug = i.key`),
    // Units that left stock, bundle contents included (the order_line_stock view, written out so the period is read first).
    all<{ slug: string; units: number }>(db, `WITH s AS MATERIALIZED (SELECT o.id ${PAID})
      SELECT slug, SUM(units) AS units FROM (
        SELECT l.slug, l.quantity AS units FROM s JOIN order_lines l ON l.order_id = s.id
          WHERE NOT EXISTS (SELECT 1 FROM order_line_components c WHERE c.order_id = l.order_id AND c.line_slug = l.slug)
        UNION ALL
        SELECT c.slug, c.quantity * l.quantity FROM s JOIN order_lines l ON l.order_id = s.id JOIN order_line_components c ON c.order_id = l.order_id AND c.line_slug = l.slug
      ) GROUP BY slug`, ...binds(p, off)),
  ]);
  const out = new Map(sold.map((r) => [r.slug, r.units]));
  // A price set in BTC is stored in sats: shown in the shop currency only while there is a rate.
  const cents = (r: { price: number; unit: string }) => (r.unit !== 'btc' ? r.price : perBtc ? Math.round((r.price * perBtc) / 1e6) : null);
  return {
    columns: [text('name', 'Product'), text('variant', 'Variant'), text('sku', 'SKU'), col('units', 'In stock'), money('value', 'Value at price'),
      ...(cost ? [money('atCost', 'Value at cost')] : []), col('sold', 'Sold in period'), col('cover', 'Days of cover', 'days')],
    rows: items.map((r) => {
      const price = cents(r), n = out.get(r.key) ?? 0;
      return { key: r.key, name: r.name, variant: r.variant, sku: r.sku, units: r.units, value: price === null ? null : price * r.units, ...(cost ? { atCost: r.cost === null ? null : r.cost * r.units } : {}), sold: n, cover: n ? Math.round((r.units * p.days) / n) : null };
    }),
    sort: 'cover', dir: 'asc',
  };
}

export type ReportOpts = { period: Period; by?: string; sort?: string; dir?: string; cost?: boolean; perBtc?: number | null; now?: number };

/** Rows in the asked order. Only a column of the table can be asked for; empty values go last either way. */
export function sortRows(table: Table, sort?: string, dir?: string): Table {
  const by = table.columns.some((c) => c.key === sort) ? sort! : table.sort;
  const d: 'asc' | 'desc' = dir === 'asc' || dir === 'desc' ? dir : by === table.sort ? table.dir : table.columns.find((c) => c.key === by)!.kind === 'text' ? 'asc' : 'desc';
  const sign = d === 'asc' ? 1 : -1;
  const rows = [...table.rows].sort((a, b) => {
    const x = a[by], y = b[by];
    if (x === y) return 0;
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    return sign * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)));
  });
  return { ...table, rows, sort: by, dir: d };
}

export async function report(db: D1Database, id: ReportId, opts: ReportOpts): Promise<Table> {
  const now = opts.now ?? Date.now();
  const off = tzOffset(now);
  const p = opts.period;
  const cost = !!opts.cost;
  const table = await (id === 'time' ? timeReport(db, p, off, byOf(opts.by, p.days))
    : id === 'product' || id === 'variant' ? lineReport(db, p, off, id === 'variant', cost)
    : id === 'country' || id === 'channel' ? splitReport(db, p, off, id)
    : id === 'discount' ? discountReport(db, p, off)
    : id === 'buyers' ? buyersReport(db, p, off)
    : stockReport(db, p, off, cost, opts.perBtc ?? null));
  return sortRows(table, opts.sort, opts.dir);
}

/** The table as CSV. Text goes through the guard against spreadsheet formulas; figures are written as numbers. */
export function reportCsv(table: Table): string {
  const cell = (c: Column, v: string | number | null | undefined) => {
    if (v === null || v === undefined) return '';
    if (c.kind === 'text') return csvLine([v]);
    return c.kind === 'money' ? (Number(v) / 100).toFixed(2) : String(Number(v));
  };
  const head = csvLine(table.columns.map((c) => (c.kind === 'pct' ? `${c.label} %` : c.label)));
  return [head, ...table.rows.slice(0, MAX_ROWS).map((r) => table.columns.map((c) => cell(c, r[c.key])).join(','))].join('\r\n') + '\r\n';
}

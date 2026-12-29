// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Reports staff build themselves (core/reportSpec.ts, migrations/0098). The same paid orders, days and sales as the ready-made
 * reports (lib/reports.ts), so the figures agree. Every piece of SQL is written here; a definition only picks among them, and what
 * it filters by is always bound. Totals only: no name, email or address is read.
 */
import { change, daysBetween } from '../core/analytics';
import { keySlugSql, loadProducts } from '../core/catalog';
import { collectionProducts, loadCollections } from '../core/collections';
import { countryName } from '../core/countries';
import { dim, figure, FILTERS, readSpec, SPEC_LIMITS, withoutCost, type DimId, type FigureId, type FilterId, type Spec } from '../core/reportSpec';
import { readShopStock } from '../core/stock';
import { LANGUAGES } from '../i18n/languages';
import { PAID_AT, SALES, sqlDay, tzOffset } from './analytics';
import { addDays, CHANNELS, CHANNEL_SQL, LINE_COST, MAX_ROWS, type Column, type Period, type Row, type Table } from './reports';

type D1Database = import('@cloudflare/workers-types').D1Database;

const all = async <T>(db: D1Database, sql: string, args: unknown[]) => (await db.prepare(sql).bind(...args).all<T>()).results ?? [];

// ── What a definition can pick ──────────────────────────────────────────
const DAY = sqlDay(PAID_AT);
const MONTH_NO = `CAST(substr(${DAY}, 6, 2) AS INTEGER)`;
/** The same order's earlier self: when another order was paid. */
const PAID_AT_2 = PAID_AT.replaceAll('m.', 'm2.').replaceAll('o.', 'o2.');
/** An order-level value as text; NULL and '' both read as "none". */
const ORDER_SQL: Partial<Record<DimId, string>> = {
  day: DAY,
  week: `date(${DAY}, '-6 days', 'weekday 1')`,
  month: `substr(${DAY}, 1, 7)`,
  quarter: `substr(${DAY}, 1, 4) || '-Q' || ((${MONTH_NO} + 2) / 3)`,
  year: `substr(${DAY}, 1, 4)`,
  weekday: `CAST((CAST(strftime('%w', ${DAY}) AS INTEGER) + 6) % 7 AS TEXT)`,
  hour: `strftime('%H', (${PAID_AT} + ?3) / 1000, 'unixepoch')`,
  country: 'o.buyer_country',
  channel: CHANNEL_SQL,
  market: 'CAST(o.market_id AS TEXT)',
  lang: 'o.lang',
  delivery: 'o.shipping_rate',
  buyer: `CASE WHEN o.buyer_email_idx IS NULL THEN '' WHEN EXISTS (SELECT 1 FROM orders o2 LEFT JOIN cms_order_meta m2 ON m2.order_id = o2.id
      WHERE o2.buyer_email_idx = o.buyer_email_idx AND o2.id <> o.id AND o2.status IN ('paid', 'shipped') AND o2.balance_open = 0 AND ${PAID_AT_2} < ${PAID_AT}) THEN 'repeat' ELSE 'first' END`,
  business: "CASE WHEN o.company_id IS NULL THEN 'private' ELSE 'company' END",
  discounted: "CASE WHEN o.discount_cents > 0 OR o.discount_title IS NOT NULL THEN 'yes' ELSE 'no' END",
};
const ITEM_SQL: Partial<Record<DimId, string>> = {
  product: keySlugSql('l.slug'), variant: 'l.slug', sku: 'cv.sku', type: 'cp.product_type', vendor: 'cp.vendor', ptag: 'pt.value', collection: 'co.handle', tag: 'ot.tag',
};
const LINE_SALES = 'l.line_cents + l.addon_cents - CASE WHEN o.vat_relief_cents > 0 THEN COALESCE(l.vat_cents, 0) ELSE 0 END';
const REFUNDED = 'COALESCE((SELECT SUM(r.amount_cents) FROM order_refunds r WHERE r.order_id = o.id), 0)';
const UNITS = 'COALESCE((SELECT SUM(u.quantity) FROM order_lines u WHERE u.order_id = o.id AND u.gift_card = 0), 0)';
/** The figures read; the ones that divide two others are worked out after (`finish`). */
const ORDER_FIGURES: Partial<Record<FigureId, string>> = {
  orders: 'COUNT(*)', buyers: 'COUNT(DISTINCT o.buyer_email_idx)', units: `SUM(${UNITS})`, sales: `SUM(${SALES})`,
  goods: `SUM(${SALES} - COALESCE(m.shipping_cents, 0) - o.tip_cents - o.duty_cents)`, shipping: 'SUM(COALESCE(m.shipping_cents, 0))', tips: 'SUM(o.tip_cents)', duties: 'SUM(o.duty_cents)',
  discounts: 'SUM(o.discount_cents)', refunds: `SUM(${REFUNDED})`,
  vatInside: "SUM(CASE WHEN o.vat_mode = 'exclusive' THEN 0 ELSE COALESCE(o.vat_cents, 0) END)", vatAdded: "SUM(CASE WHEN o.vat_mode = 'exclusive' THEN COALESCE(o.vat_cents, 0) ELSE 0 END)",
};
const ITEM_FIGURES: Partial<Record<FigureId, string>> = {
  orders: 'COUNT(DISTINCT l.order_id)', buyers: 'COUNT(DISTINCT o.buyer_email_idx)', units: 'SUM(l.quantity)', lineSales: `SUM(${LINE_SALES})`,
  cost: `CASE WHEN COUNT(*) = COUNT(${LINE_COST}) THEN SUM(l.quantity * ${LINE_COST}) END`,
};
const NEEDS: Partial<Record<FigureId, FigureId[]>> = { net: ['sales', 'refunds'], aov: ['sales', 'orders'], perOrder: ['units', 'orders'], avgPrice: ['lineSales', 'units'], profit: ['lineSales', 'cost'], margin: ['lineSales', 'cost'] };

type Raw = Partial<Record<FigureId, number | null>>;
function finish(id: FigureId, r: Raw): number | null {
  const n = (k: FigureId) => Number(r[k] ?? 0), noCost = r.cost === null || r.cost === undefined;
  if (id === 'net') return n('sales') - n('refunds');
  if (id === 'aov') return n('orders') ? Math.round(n('sales') / n('orders')) : 0;
  if (id === 'perOrder') return n('orders') ? Math.round((n('units') / n('orders')) * 10) / 10 : 0;
  if (id === 'avgPrice') return n('units') ? Math.round(n('lineSales') / n('units')) : 0;
  if (id === 'cost') return noCost ? null : n('cost');
  if (id === 'profit') return noCost ? null : n('lineSales') - n('cost');
  if (id === 'margin') return noCost || !n('lineSales') ? null : Math.round(((n('lineSales') - n('cost')) / n('lineSales')) * 1000) / 10;
  return n(id);
}

// ── The query ───────────────────────────────────────────────────────────
type Member = [handle: string, slug: string];
type Span = { from: string; to: string };

function query(spec: Spec, by: readonly DimId[], members: Member[] | null) {
  const binds: unknown[] = [], bind = (v: unknown) => `?${binds.push(v) + 4}`;
  const items = spec.source === 'items', asked = new Set(spec.figures.flatMap((f) => NEEDS[f] ?? [f])), figures = items ? ITEM_FIGURES : ORDER_FIGURES;
  const pairs = members && (by.includes('collection') || spec.filters.collection) ? bind(JSON.stringify(members)) : '';
  const inList = (sql: string, values: readonly string[]) => `COALESCE(${sql}, '') IN (SELECT value FROM json_each(${bind(JSON.stringify(values))}))`;
  /** Whether a product (columns of `a`, its slug as `slug`) fits. */
  const product = (f: FilterId, values: readonly string[], a: string, slug: string): string => {
    if (f === 'product') return inList(slug, values);
    if (f === 'type') return inList(`${a}.product_type`, values);
    if (f === 'vendor') return inList(`${a}.vendor`, values);
    const some = f === 'ptag' ? `SELECT 1 FROM json_each(COALESCE(${a}.tags, '[]')) x WHERE ` : `SELECT 1 FROM json_each(${pairs}) x WHERE json_extract(x.value, '$[1]') = ${slug} AND `;
    const none = f === 'ptag' ? `COALESCE(${a}.tags, '[]') = '[]'` : `NOT EXISTS (SELECT 1 FROM json_each(${pairs}) y WHERE json_extract(y.value, '$[1]') = ${slug})`;
    return `(EXISTS (${some}${inList(f === 'ptag' ? 'x.value' : "json_extract(x.value, '$[0]')", values)})${values.includes('') ? ` OR ${none}` : ''})`;
  };
  const where: string[] = [];
  for (const f of FILTERS) {
    const x = spec.filters[f];
    if (!x) continue;
    const not = x.not ? 'NOT ' : '';
    if (ORDER_SQL[f]) where.push(`${not}${inList(ORDER_SQL[f]!, x.values)}`);
    else if (f === 'tag') where.push(`${not}(EXISTS (SELECT 1 FROM order_tags t WHERE t.order_id = o.id AND ${inList('t.tag', x.values)})${x.values.includes('') ? ' OR NOT EXISTS (SELECT 1 FROM order_tags t WHERE t.order_id = o.id)' : ''})`);
    else if (items) where.push(`${not}${product(f, x.values, 'cp', keySlugSql('l.slug'))}`);
    else where.push(`${not}EXISTS (SELECT 1 FROM order_lines fl LEFT JOIN products fp ON fp.slug = ${keySlugSql('fl.slug')} WHERE fl.order_id = o.id AND fl.gift_card = 0 AND ${product(f, x.values, 'fp', keySlugSql('fl.slug'))})`);
    // Rows by the same thing: only the ones asked for, not the others an order or item is under too.
    if (dim(f).many && by.includes(f)) where.push(`${not}${inList(ITEM_SQL[f]!, x.values)}`);
  }
  if (spec.min !== undefined) where.push(`o.total_cents + COALESCE(m.shipping_cents, 0) >= ${bind(spec.min)}`);
  if (spec.max !== undefined) where.push(`o.total_cents + COALESCE(m.shipping_cents, 0) <= ${bind(spec.max)}`);
  const joins = [
    ...(items ? [`JOIN order_lines l ON l.order_id = o.id AND l.gift_card = 0 LEFT JOIN products cp ON cp.slug = ${keySlugSql('l.slug')}`,
      "LEFT JOIN product_variants cv ON cv.product_slug = cp.slug AND cv.id = substr(l.slug, instr(l.slug || ':', ':') + 1)"] : []),
    ...(by.includes('tag') ? ['LEFT JOIN order_tags ot ON ot.order_id = o.id'] : []),
    ...(by.includes('ptag') ? ["LEFT JOIN json_each(COALESCE(cp.tags, '[]')) pt"] : []),
    ...(by.includes('collection') ? [`LEFT JOIN (SELECT json_extract(value, '$[0]') AS handle, json_extract(value, '$[1]') AS slug FROM json_each(${pairs})) co ON co.slug = ${keySlugSql('l.slug')}`] : []),
  ];
  const cols = [...by.map((d, i) => `COALESCE(${ORDER_SQL[d] ?? ITEM_SQL[d]}, '') AS d${i}`), ...(by.includes('variant') ? ['MAX(l.variant_title) AS vt'] : []), ...[...asked].map((f) => `${figures[f]} AS ${f}`)];
  const sql = `SELECT ${cols.join(', ')} FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id ${joins.join(' ')}
    WHERE o.status IN ('paid', 'shipped') AND o.balance_open = 0 AND o.updated_at >= ?4 AND ${DAY} BETWEEN ?1 AND ?2 ${where.map((w) => `AND ${w}`).join(' ')}
    ${by.length ? `GROUP BY ${by.map((_, i) => i + 1).join(', ')} ORDER BY ${[...asked].find((f) => f !== 'orders') ?? 'orders'} DESC LIMIT ${MAX_ROWS}` : ''}`;
  return (span: Span, off: number) => ({ sql, args: [span.from, span.to, off, addDays(span.from, -3), ...binds] });
}

// ── Names ───────────────────────────────────────────────────────────────
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const FIXED: Partial<Record<DimId, Record<string, string>>> = {
  buyer: { first: 'First order', repeat: 'Repeat order', '': 'No email on record' },
  business: { company: 'Company account', private: 'No company account' },
  discounted: { yes: 'With a discount', no: 'Without a discount' },
  channel: CHANNELS,
  weekday: Object.fromEntries(WEEKDAYS.map((d, i) => [String(i), d])),
};
const LISTS: Partial<Record<DimId, string>> = { market: 'SELECT CAST(id AS TEXT) AS k, name AS v FROM markets', product: 'SELECT slug AS k, name AS v FROM products', collection: 'SELECT handle AS k, title AS v FROM collections' };

async function namesFor(db: D1Database, dims: readonly DimId[]): Promise<Map<DimId, Map<string, string>>> {
  const wanted = [...new Set(dims.map((d) => (d === 'variant' ? 'product' : d)))].filter((d) => LISTS[d]);
  return new Map(await Promise.all(wanted.map(async (d) => [d, new Map((await all<{ k: string; v: string }>(db, LISTS[d]!, [])).map((r) => [r.k, r.v]))] as const)));
}
const NONE = 'None';
function label(d: DimId, key: string, names: Map<DimId, Map<string, string>>, variant?: string | null): string {
  const fixed = FIXED[d];
  if (fixed && Object.hasOwn(fixed, key)) return fixed[key]!;
  if (!key) return NONE;
  if (d === 'country') return countryName(key) || key;
  if (d === 'hour') return `${key}:00`;
  if (d === 'lang') return (Object.hasOwn(LANGUAGES, key) ? LANGUAGES[key as keyof typeof LANGUAGES].name : key) || key;
  if (d === 'variant') { const slug = key.split(':')[0]!; return `${names.get('product')?.get(slug) ?? slug}${variant ? ` — ${variant}` : ''}`; }
  return names.get(d)?.get(key) ?? key;
}

/** Which products each collection holds now. */
async function membership(db: D1Database): Promise<Member[]> {
  const [products, cols] = await Promise.all([loadProducts(db), loadCollections(db)]), stock = (await readShopStock(db, products)).bySlug;
  return cols.flatMap((c) => collectionProducts(c, products, stock).map((p): Member => [c.handle, p.slug]));
}

export type Option = { value: string; label: string };
/** What each filter can be set to: what the shop has, and what its orders hold. */
export async function filterOptions(db: D1Database): Promise<Record<FilterId, Option[]>> {
  const lists = (sql: string) => all<{ v: string }>(db, sql, []).then((r) => r.map((x) => x.v));
  const [countries, delivery, tags, types, vendors, ptags, langs, names] = await Promise.all([
    lists("SELECT DISTINCT buyer_country AS v FROM orders WHERE buyer_country <> '' LIMIT 300"),
    lists("SELECT DISTINCT shipping_rate AS v FROM orders WHERE shipping_rate <> '' ORDER BY 1 LIMIT 200"),
    lists('SELECT DISTINCT tag AS v FROM order_tags ORDER BY 1 LIMIT 500'),
    lists("SELECT DISTINCT product_type AS v FROM products WHERE product_type <> '' ORDER BY 1 LIMIT 500"),
    lists("SELECT DISTINCT vendor AS v FROM products WHERE vendor <> '' ORDER BY 1 LIMIT 500"),
    lists("SELECT DISTINCT j.value AS v FROM products p, json_each(COALESCE(p.tags, '[]')) j ORDER BY 1 LIMIT 500"),
    lists("SELECT DISTINCT lang AS v FROM orders WHERE lang <> '' ORDER BY 1 LIMIT 50"),
    namesFor(db, ['market', 'product', 'collection']),
  ]);
  const plain = (v: string[]): Option[] => [...v.map((x) => ({ value: x, label: x })), ...(v.length ? [{ value: '', label: NONE }] : [])];
  const fixed = (d: DimId): Option[] => Object.entries(FIXED[d]!).map(([value, l]) => ({ value, label: l }));
  const named = (d: DimId): Option[] => { const m = [...(names.get(d) ?? [])].map(([value, l]) => ({ value, label: l })).sort((a, b) => a.label.localeCompare(b.label)); return m.length && d !== 'product' ? [...m, { value: '', label: NONE }] : m; };
  return {
    // As orders hold it: the name, or on some old ones the code.
    country: countries.map((v) => ({ value: v, label: label('country', v, names) })).sort((a, b) => a.label.localeCompare(b.label)), channel: fixed('channel'), market: named('market'),
    lang: langs.map((v) => ({ value: v, label: label('lang', v, names) })), delivery: plain(delivery), buyer: fixed('buyer'), business: fixed('business'), discounted: fixed('discounted'), tag: plain(tags),
    weekday: fixed('weekday'), product: named('product'), type: plain(types), vendor: plain(vendors), ptag: plain(ptags), collection: named('collection'),
  };
}

// ── Running one ─────────────────────────────────────────────────────────
export type Built = { table: Table; totals: Record<string, number | null>; before: Record<string, number | null>; lead: FigureId; truncated: boolean; single: DimId | null };
/** Figures that can be compared as a percentage. */
const lead = (s: Spec): FigureId => (s.sort && s.figures.includes(s.sort as FigureId) ? (s.sort as FigureId) : s.figures.find((f) => figure(f).kind === 'money') ?? s.figures[0]!);
export const canCompare = (s: Spec) => s.by.length > 0 && !s.by.some((d) => dim(d).time);

export async function build(db: D1Database, given: Spec, opts: { period: Period; cost: boolean; now?: number }): Promise<Built> {
  const spec = opts.cost ? given : withoutCost(given), p = opts.period, off = tzOffset(opts.now ?? Date.now()), prev = { from: p.prevFrom, to: p.prevTo };
  const uses = spec.by.includes('collection') || !!spec.filters.collection, top = lead(spec), compare = !!spec.compare && canCompare(spec) && figure(top).kind !== 'pct';
  const [members, names] = await Promise.all([uses ? membership(db) : null, namesFor(db, spec.by)]);
  type R = Raw & { d0?: string; d1?: string; vt?: string | null };
  const rowsOf = query(spec, spec.by, members), totalOf = query(spec, [], members);
  const run = (q: ReturnType<typeof query>, span: Span) => { const { sql, args } = q(span, off); return all<R>(db, sql, args); };
  const [rows, was, total, totalWas] = await Promise.all([spec.by.length ? run(rowsOf, p) : [], compare ? run(rowsOf, prev) : [], run(totalOf, p), run(totalOf, prev)]);
  const figures = (r: Raw) => Object.fromEntries(spec.figures.map((f) => [f, finish(f, r)])) as Record<string, number | null>;
  const keys = (r: R) => spec.by.map((_, i) => String(r[`d${i}` as 'd0'] ?? ''));

  const single = spec.by.length === 1 ? spec.by[0]! : null;
  // A time without a sale is a zero, not a gap.
  if (single && dim(single).time) {
    const found = new Map(rows.map((r) => [r.d0!, r])), all = new Set(daysBetween(p.from, p.to).map((d) => bucket(d, single)));
    rows.splice(0, rows.length, ...[...all].map((d0) => found.get(d0) ?? ({ d0, ...(spec.figures.some((f) => figure(f).cost) ? { cost: 0 } : {}) } as R)));
  }
  const before = new Map(was.map((r) => [JSON.stringify(keys(r)), finish(top, r)]));
  type Made = { row: Row; keys: string[] };
  let made: Made[] = (spec.by.length ? rows : total).map((r) => {
    const k = keys(r), now = finish(top, r), then = before.get(JSON.stringify(k)) ?? 0;
    return { keys: k, row: { key: JSON.stringify(k), ...Object.fromEntries(spec.by.map((d, i) => [d, label(d, k[i]!, names, r.vt)])), ...figures(r), ...(compare ? { before: then, change: change(Number(now ?? 0), Number(then)) } : {}) } };
  });
  const sort = spec.sort && (spec.by.includes(spec.sort as DimId) || spec.figures.includes(spec.sort as FigureId)) ? spec.sort : spec.by[0] && ordered(spec.by[0]) ? spec.by[0] : spec.by.length ? top : 'none';
  const at = spec.by.indexOf(sort as DimId), dir: 'asc' | 'desc' = spec.dir && sort === spec.sort ? spec.dir : at >= 0 ? 'asc' : 'desc', sign = dir === 'asc' ? 1 : -1;
  const text = (a: Made, b: Made, i: number) => (ordered(spec.by[i]!) ? (a.keys[i]! < b.keys[i]! ? -1 : a.keys[i]! > b.keys[i]! ? 1 : 0) : String(a.row[spec.by[i]!]).localeCompare(String(b.row[spec.by[i]!])));
  made.sort((a, b) => {
    if (at >= 0) { const d = sign * text(a, b, at); if (d) return d; } else {
      const x = a.row[sort], y = b.row[sort];
      if (x !== y) { if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1; return sign * (Number(x) - Number(y)); }
    }
    for (let i = 0; i < spec.by.length; i++) if (i !== at) { const d = ordered(spec.by[i]!) ? text(a, b, i) : at >= 0 ? Number(b.row[top] ?? 0) - Number(a.row[top] ?? 0) || text(a, b, i) : text(a, b, i); if (d) return d; }
    return 0;
  });
  const truncated = rows.length >= MAX_ROWS;
  if (spec.top) made = made.slice(0, spec.top);
  const columns: Column[] = [
    ...spec.by.map((d): Column => ({ key: d, label: dim(d).head, kind: 'text' })), ...spec.figures.map((f): Column => ({ key: f, label: figure(f).label, kind: figure(f).kind })),
    ...(compare ? [{ key: 'before', label: `${figure(top).label}, period before`, kind: figure(top).kind }, { key: 'change', label: 'Change', kind: 'pct' }] as Column[] : []),
  ];
  return { table: { columns, rows: made.map((x) => x.row), sort, dir }, totals: figures(total[0] ?? {}), before: figures(totalWas[0] ?? {}), lead: top, truncated, single };
}
/** Rows that have an order of their own: times, weekdays, hours. */
export const ordered = (d: DimId) => !!dim(d).time || d === 'weekday' || d === 'hour';
function bucket(day: string, by: DimId): string {
  if (by === 'week') return addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
  if (by === 'month') return day.slice(0, 7);
  if (by === 'quarter') return `${day.slice(0, 4)}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
  return by === 'year' ? day.slice(0, 4) : day;
}

/** What a report is narrowed down to, in words. */
export async function filterText(db: D1Database, spec: Spec, money: (cents: number) => string): Promise<string[]> {
  const used = FILTERS.filter((f) => spec.filters[f]), names = await namesFor(db, used);
  return [
    ...used.map((f) => { const x = spec.filters[f]!, v = x.values.map((k) => label(f, k, names)); return `${dim(f).label} is ${x.not ? 'not ' : ''}${v.slice(0, 5).join(x.not ? ' and not ' : ' or ')}${v.length > 5 ? ` and ${v.length - 5} more` : ''}`; }),
    ...(spec.min !== undefined ? [`Order total at least ${money(spec.min)}`] : []), ...(spec.max !== undefined ? [`Order total at most ${money(spec.max)}`] : []),
  ];
}

// ── Saved reports ───────────────────────────────────────────────────────
export type Saved = { id: number; name: string; spec: Spec; email: '' | 'weekly' | 'monthly'; createdBy: string; updatedAt: number };
type SavedRow = { id: number; name: string; spec: string; email: Saved['email']; created_by: string; updated_at: number };
const COLS = 'id, name, spec, email, created_by, updated_at';
const parse = (s: string): unknown => { try { return JSON.parse(s); } catch { return null; } };
const toSaved = (r: SavedRow): Saved => ({ id: r.id, name: r.name, spec: readSpec(parse(r.spec)), email: r.email, createdBy: r.created_by, updatedAt: r.updated_at });
export const listSaved = async (db: D1Database): Promise<Saved[]> => (await all<SavedRow>(db, `SELECT ${COLS} FROM custom_reports ORDER BY name COLLATE NOCASE, id`, [])).map(toSaved);
export const getSaved = async (db: D1Database, id: number): Promise<Saved | null> => { const r = await db.prepare(`SELECT ${COLS} FROM custom_reports WHERE id = ?1`).bind(id).first<SavedRow>(); return r ? toSaved(r) : null; };
/** Null: there are as many as there can be, or it is gone. */
export async function saveReport(db: D1Database, id: number | null, name: string, spec: Spec, by: string, now = Date.now()): Promise<number | null> {
  const r = id === null
    ? await db.prepare(`INSERT INTO custom_reports (name, spec, created_by, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?4 WHERE (SELECT COUNT(*) FROM custom_reports) < ${SPEC_LIMITS.reports} RETURNING id`).bind(name, JSON.stringify(spec), by, now).first<{ id: number }>()
    : await db.prepare('UPDATE custom_reports SET name = ?2, spec = ?3, updated_at = ?4 WHERE id = ?1 RETURNING id').bind(id, name, JSON.stringify(spec), now).first<{ id: number }>();
  return r?.id ?? null;
}
export const deleteSaved = (db: D1Database, id: number) => db.batch([db.prepare('DELETE FROM custom_reports WHERE id = ?1').bind(id), db.prepare("DELETE FROM report_sends WHERE period LIKE ?1").bind(`%:r${id}`)]);
export const setEmail = (db: D1Database, id: number, email: Saved['email']) => db.prepare('UPDATE custom_reports SET email = ?2 WHERE id = ?1').bind(id, email).run();

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What a report staff build themselves can hold (Analytics → Reports → Your reports; lib/reportBuilder.ts reads the figures).
 * A definition names groupings, figures and filters from the lists below, and the values to filter by. Anything else is dropped
 * when it is read, so an old or damaged definition gives a smaller report, never an error.
 */
export type Source = 'orders' | 'items';
export type Kind = 'text' | 'int' | 'money' | 'pct' | 'dec';

type Dim = { label: string; head: string; only?: 'items'; time?: true; many?: true };
/** What rows can be. `many`: an order or item can be under several of them. */
export const DIMS = {
  day: { label: 'Day', head: 'Day', time: true },
  week: { label: 'Week', head: 'Week of', time: true },
  month: { label: 'Month', head: 'Month', time: true },
  quarter: { label: 'Quarter', head: 'Quarter', time: true },
  year: { label: 'Year', head: 'Year', time: true },
  weekday: { label: 'Day of the week', head: 'Day of the week' },
  hour: { label: 'Hour of the day', head: 'Hour' },
  country: { label: 'Country', head: 'Country' },
  channel: { label: 'Sales channel', head: 'Channel' },
  market: { label: 'Market', head: 'Market' },
  lang: { label: 'Language of the order', head: 'Language' },
  delivery: { label: 'Delivery method', head: 'Delivery method' },
  buyer: { label: 'First or repeat order', head: 'Order' },
  business: { label: 'Business or private', head: 'Buyer' },
  discounted: { label: 'With or without a discount', head: 'Discount' },
  tag: { label: 'Order tag', head: 'Order tag', many: true },
  product: { label: 'Product', head: 'Product', only: 'items' },
  variant: { label: 'Variant', head: 'Variant', only: 'items' },
  sku: { label: 'SKU', head: 'SKU', only: 'items' },
  type: { label: 'Product type', head: 'Product type', only: 'items' },
  vendor: { label: 'Vendor', head: 'Vendor', only: 'items' },
  ptag: { label: 'Product tag', head: 'Product tag', only: 'items', many: true },
  collection: { label: 'Collection', head: 'Collection', only: 'items', many: true },
} as const satisfies Record<string, Dim>;
export type DimId = keyof typeof DIMS;
export const dim = (id: DimId): Dim => DIMS[id];

type Figure = { label: string; kind: Kind; in: readonly Source[]; cost?: true };
/** The figures of a row, in the order they are shown. */
export const FIGURES = {
  orders: { label: 'Orders', kind: 'int', in: ['orders', 'items'] },
  buyers: { label: 'Buyers', kind: 'int', in: ['orders', 'items'] },
  units: { label: 'Units', kind: 'int', in: ['orders', 'items'] },
  sales: { label: 'Sales', kind: 'money', in: ['orders'] },
  goods: { label: 'Goods', kind: 'money', in: ['orders'] },
  shipping: { label: 'Shipping', kind: 'money', in: ['orders'] },
  tips: { label: 'Tips', kind: 'money', in: ['orders'] },
  duties: { label: 'Import duties', kind: 'money', in: ['orders'] },
  discounts: { label: 'Discounts given', kind: 'money', in: ['orders'] },
  vatInside: { label: 'VAT inside sales', kind: 'money', in: ['orders'] },
  vatAdded: { label: 'VAT added on top', kind: 'money', in: ['orders'] },
  refunds: { label: 'Refunds of these orders', kind: 'money', in: ['orders'] },
  net: { label: 'Sales less refunds', kind: 'money', in: ['orders'] },
  aov: { label: 'Average order', kind: 'money', in: ['orders'] },
  perOrder: { label: 'Units per order', kind: 'dec', in: ['orders', 'items'] },
  lineSales: { label: 'Line sales', kind: 'money', in: ['items'] },
  avgPrice: { label: 'Average price', kind: 'money', in: ['items'] },
  cost: { label: 'Cost', kind: 'money', in: ['items'], cost: true },
  profit: { label: 'Profit', kind: 'money', in: ['items'], cost: true },
  margin: { label: 'Margin', kind: 'pct', in: ['items'], cost: true },
} as const satisfies Record<string, Figure>;
export type FigureId = keyof typeof FIGURES;
export const figure = (id: FigureId): Figure => FIGURES[id];

/** What can be filtered by. With orders counted, a product filter means "orders that hold such an item". */
export const FILTERS = ['country', 'channel', 'market', 'lang', 'delivery', 'buyer', 'business', 'discounted', 'tag', 'weekday', 'product', 'type', 'vendor', 'ptag', 'collection'] as const satisfies readonly DimId[];
export type FilterId = (typeof FILTERS)[number];
export type Filter = { not?: true; values: string[] };

export const SPEC_LIMITS = { reports: 100, figures: 10, values: 50, value: 200, rows: 1000, name: 80 };
export const PERIODS = ['7d', '30d', '90d', '12m', 'month', 'last-month', 'year'] as const;

export type Spec = {
  source: Source;
  /** One or two groupings; none gives a single row. */
  by: DimId[];
  figures: FigureId[];
  filters: Partial<Record<FilterId, Filter>>;
  /** Order total, in cents. */
  min?: number;
  max?: number;
  period: string;
  /** Next to the first figure: the period before, and the change. */
  compare?: true;
  sort?: string;
  dir?: 'asc' | 'desc';
  /** Only the first so many rows. */
  top?: number;
};

const has = <T extends object>(o: T, k: unknown): k is keyof T => typeof k === 'string' && Object.hasOwn(o, k);
export const dimFits = (id: DimId, source: Source) => source === 'items' || dim(id).only !== 'items';
export const figureFits = (id: FigureId, source: Source) => figure(id).in.includes(source);
const cents = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1e12 ? v : undefined);

/** A definition as saved or sent, made fit to run. Unknown names are left out. */
export function readSpec(raw: unknown): Spec {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>, list = (v: unknown) => (Array.isArray(v) ? v : []);
  const source: Source = o.source === 'items' ? 'items' : 'orders';
  const by = [...new Set(list(o.by).filter((x): x is DimId => has(DIMS, x) && dimFits(x, source)))].slice(0, 2);
  const wanted = new Set(list(o.figures)), figures = (Object.keys(FIGURES) as FigureId[]).filter((x) => wanted.has(x) && figureFits(x, source)).slice(0, SPEC_LIMITS.figures);
  const filters: Spec['filters'] = {}, given = (o.filters && typeof o.filters === 'object' ? o.filters : {}) as Record<string, { not?: unknown; values?: unknown } | null>;
  for (const f of FILTERS) {
    const values = [...new Set(list(Object.hasOwn(given, f) ? given[f]?.values : null).filter((v): v is string => typeof v === 'string' && v.length <= SPEC_LIMITS.value))].slice(0, SPEC_LIMITS.values);
    if (values.length) filters[f] = { ...(given[f]!.not ? { not: true as const } : {}), values };
  }
  const spec: Spec = { source, by, figures: figures.length ? figures : [source === 'items' ? 'lineSales' : 'sales'], filters, period: (PERIODS as readonly unknown[]).includes(o.period) ? String(o.period) : '30d' };
  const min = cents(o.min), max = cents(o.max);
  if (min !== undefined) spec.min = min;
  if (max !== undefined) spec.max = max;
  if (o.compare) spec.compare = true;
  if (typeof o.sort === 'string' && (by.includes(o.sort as DimId) || spec.figures.includes(o.sort as FigureId))) spec.sort = o.sort;
  if (spec.sort && (o.dir === 'asc' || o.dir === 'desc')) spec.dir = o.dir;
  if (typeof o.top === 'number' && Number.isInteger(o.top) && o.top >= 1 && o.top <= SPEC_LIMITS.rows) spec.top = o.top;
  return spec;
}

/** The same report for staff who may not see what products cost. */
export const withoutCost = (s: Spec): Spec => {
  const figures = s.figures.filter((x) => !figure(x).cost);
  const out: Spec = { ...s, figures: figures.length ? figures : ['lineSales'] };
  if (out.sort && has(FIGURES, out.sort) && figure(out.sort).cost) { delete out.sort; delete out.dir; }
  return out;
};

/** Where to start: a report filled in, to look at, change and save. */
export const STARTS: Record<string, { label: string; name: string; spec: Spec }> = {
  best: { label: 'Best sellers by country', name: 'Best sellers by country', spec: { source: 'items', by: ['country', 'product'], figures: ['orders', 'units', 'lineSales'], filters: {}, period: '90d', sort: 'lineSales', dir: 'desc', top: 50 } },
  profit: { label: 'Profit by product type', name: 'Profit by product type', spec: { source: 'items', by: ['type'], figures: ['units', 'lineSales', 'cost', 'profit', 'margin'], filters: {}, period: '90d', compare: true, sort: 'profit', dir: 'desc' } },
  repeat: { label: 'First and repeat orders by month', name: 'First and repeat orders by month', spec: { source: 'orders', by: ['month', 'buyer'], figures: ['orders', 'sales', 'aov'], filters: {}, period: '12m' } },
  hours: { label: 'When people buy', name: 'When people buy', spec: { source: 'orders', by: ['hour'], figures: ['orders', 'sales'], filters: { channel: { not: true, values: ['pos'] } }, period: '90d' } },
  delivery: { label: 'Delivery methods by country', name: 'Delivery methods by country', spec: { source: 'orders', by: ['country', 'delivery'], figures: ['orders', 'sales', 'shipping'], filters: {}, period: '90d' } },
};

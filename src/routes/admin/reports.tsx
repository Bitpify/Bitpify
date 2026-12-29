// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { change } from '../../core/analytics';
import { flash } from '../../lib/auth';
import { getDisplayRate } from '../../lib/btcRate';
import { can, isOwner } from '../../lib/permissions';
import { reportFrequency, setReportFrequency } from '../../lib/reportEmail';
import { byOf, PRESETS, periodOf, report, reportCsv, REPORTS, totals, type Column, type ReportId, type Row, type Table } from '../../lib/reports';
import { money, str } from '../../lib/util';
import { Amount, PageHeader } from '../../views/ui';
import { BarChart, Ranked } from './analytics';
import { logActivity, render } from './common';
import type { Context } from 'hono';

/**
 * Analytics → Reports (lib/reports.ts): totals over a chosen period, compared with the period before it, sortable and
 * downloadable as CSV. Profit and cost columns only with the Cost per item permission.
 */
const r = new Hono<AppEnv>();

/** Rows the page shows; the CSV file holds them all. */
const SHOWN = 200;

export const num = (n: number) => new Intl.NumberFormat('en-US').format(n);
export const SALES_NOTE = 'Sales: paid orders by payment date, in the shop’s time zone, with shipping, tips and import duties collected, without gift card sales (they count when a card is spent) and without VAT added on top of prices. Refunds are not taken off. It is the same figure as on the Analytics page.';

function request(c: Context<AppEnv>) {
  const id: ReportId = REPORTS.find((x) => x.id === c.req.query('report'))?.id ?? 'time';
  const period = periodOf({ range: c.req.query('range'), from: c.req.query('from'), to: c.req.query('to') });
  return { id, period, opts: { period, by: c.req.query('by'), sort: c.req.query('sort'), dir: c.req.query('dir'), cost: can(c.var.admin!, 'cost'), perBtc: getDisplayRate()?.perBtc ?? null } };
}

/** The page's address with some of its choices changed. */
const href = (q: Record<string, string>, patch: Record<string, string>, path = '') =>
  `/admin/analytics/reports${path}?${new URLSearchParams(Object.entries({ ...q, ...patch }).filter(([, v]) => v))}`;

export const cell = (c: Column, v: Row[string]) => {
  if (v === null || v === undefined) return '—';
  if (c.kind === 'money') return money(Number(v));
  if (c.kind === 'pct') return `${Number(v) > 0 && c.key === 'change' ? '+' : ''}${v}%`;
  if (c.kind === 'days' || c.kind === 'dec') return num(Number(v));
  return c.kind === 'int' ? num(Number(v)) : String(v);
};

export const ReportTabs = ({ on, q = {} }: { on: string; q?: Record<string, string> }) => (
  <nav class="tabs" aria-label="Report">
    {REPORTS.map((x) => <a href={href(q, { report: x.id, sort: '', dir: '' })} class={x.id === on ? 'on' : ''} aria-current={x.id === on ? 'page' : undefined}>{x.label}</a>)}
    <a href="/admin/analytics/reports/custom" class={on === 'custom' ? 'on' : ''} aria-current={on === 'custom' ? 'page' : undefined}>Your reports</a>
  </nav>
);

/** What each figure of a report means, printed under it. */
const DEFINITIONS: Record<ReportId, string[]> = {
  time: ['Goods: what was paid for items after discounts. Shipping: what was charged for delivery. Tips: what buyers added.', 'VAT inside sales: the tax contained in tax-inclusive prices. VAT added on top: tax charged in addition to prices; it is not part of Sales.', 'Refunds issued: refunds made on these days, whenever the order was paid. They are not taken off Sales.'],
  product: ['Line sales: price times quantity of each item sold, before discounts, without shipping, tips and gift cards. They do not add up to Sales.', 'Profit: line sales less what each unit cost on the day of the sale, or costs today for sales from before that was kept. Discounts, shipping, tax and refunds are not taken off. A dash: the product has no cost.'],
  variant: ['Line sales: price times quantity of each item sold, before discounts, without shipping, tips and gift cards. They do not add up to Sales.', 'Profit: line sales less what each unit cost on the day of the sale, or costs today for sales from before that was kept. Discounts, shipping, tax and refunds are not taken off. A dash: the variant has no cost.'],
  country: ['The country the buyer gave at checkout.'],
  discount: ['An order with two discounts counts under both, so the rows can add up to more than Sales. Free shipping shows 0 as its amount.'],
  channel: ['Online store, orders staff created in the admin, point of sale, a shop front of your own (Storefront API), and orders an AI assistant prepared.'],
  buyers: ['A returning buyer had paid for an order before the period began; a new buyer had not. Buyers are told apart by their email address, which stays encrypted. An order whose email was erased counts under “No email on record”.'],
  stock: ['In stock and its value are as of now. Value at price uses today’s price. Bundles have no stock of their own; what their sales took from items counts under Sold.', 'Days of cover: units in stock divided by the average units sold per day in the period. A dash: nothing sold.'],
};

r.get('/export.csv', async (c) => {
  const { id, period, opts } = request(c);
  const table = await report(c.env.DB, id, opts);
  await logActivity(c, `report exported: ${id} ${period.from} to ${period.to}`);
  return c.body(reportCsv(table), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="report-${id}-${period.from}-${period.to}.csv"` });
});

r.post('/email', async (c) => {
  if (!isOwner(c.var.admin)) return c.text('Forbidden', 403);
  const v = await setReportFrequency(c.env.DB, str((await c.req.parseBody()).frequency, 10));
  await logActivity(c, `report email: ${v || 'off'}`);
  flash(c, 'ok', v ? `Report email set to ${v}.` : 'Report email turned off.');
  return c.redirect('/admin/analytics/reports', 303);
});

const Figures = ({ table, q }: { table: Table; q: Record<string, string> }) => (
  <div class="card card-flush" style="overflow-x:auto">
    {table.rows.length ? (
      <table class="tbl">
        <thead><tr>{table.columns.map((col) => {
          const on = table.sort === col.key;
          return (
            <th class={col.kind === 'text' ? '' : 'num'} aria-sort={on ? (table.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
              <a href={href(q, { sort: col.key, dir: on && table.dir === 'desc' ? 'asc' : 'desc' })}>{col.label}{on ? (table.dir === 'asc' ? ' ↑' : ' ↓') : ''}</a>
            </th>
          );
        })}</tr></thead>
        <tbody>{table.rows.slice(0, SHOWN).map((row) => <tr>{table.columns.map((col) => <td class={col.kind === 'text' ? '' : 'num'}>{cell(col, row[col.key])}</td>)}</tr>)}</tbody>
      </table>
    ) : <div class="empty"><b>Nothing to report for this period</b><a href={href(q, { range: '12m', from: '', to: '' })}>Show the last 12 months</a></div>}
    {table.rows.length > SHOWN ? <p class="hint" style="padding:0 16px">Showing {SHOWN} of {num(table.rows.length)} rows. Sort to find others, or export them all.</p> : null}
  </div>
);

/** A chart over the figures: sales per bucket, or the ten largest rows. */
const Chart = ({ id, table }: { id: ReportId; table: Table }) => {
  if (!table.rows.length || id === 'stock' || id === 'buyers') return null;
  if (id === 'time') {
    const inOrder = [...table.rows].sort((a, b) => String(a.period).localeCompare(String(b.period)));
    // More bars than the chart can draw would be slivers.
    if (inOrder.length > 120) return null;
    return <BarChart id="c-report" title="Sales" points={inOrder.map((x) => ({ label: String(x.period).slice(String(x.period).length > 7 ? 5 : 0), tip: `${x.period}: ${money(Number(x.sales))}`, value: Number(x.sales) }))} fmt={(n) => money(n).replace(/\.00$/, '')} />;
  }
  const value = id === 'discount' ? 'amount' : 'sales';
  const rows = [...table.rows].sort((a, b) => Number(b[value]) - Number(a[value])).slice(0, 10)
    .map((x) => ({ label: [x.name, x.variant].filter(Boolean).join(' — '), value: Number(x[value]) }));
  return <Ranked title="Top 10" rows={rows} unit={id === 'discount' ? 'amount taken off' : 'sales'} empty="" fmt={money} />;
};

r.get('/', async (c) => {
  const { id, period, opts } = request(c);
  const [table, t, prev, frequency] = await Promise.all([
    report(c.env.DB, id, opts),
    totals(c.env.DB, period),
    totals(c.env.DB, { from: period.prevFrom, to: period.prevTo }),
    isOwner(c.var.admin) ? reportFrequency(c.env.DB) : Promise.resolve(null),
  ]);
  const by = byOf(opts.by, period.days);
  const q: Record<string, string> = { report: id, range: period.preset, ...(period.preset === 'custom' ? { from: period.from, to: period.to } : {}), ...(opts.by ? { by } : {}), ...(opts.sort ? { sort: table.sort, dir: table.dir } : {}) };
  const Tile = ({ label, value, now, was }: { label: string; value: unknown; now: number; was: number }) => {
    const d = change(now, was);
    return (
      <div class="card kpi">
        <span class="kpi-label">{label}</span>
        <b class="kpi-value">{value as string}</b>
        <span class={`kpi-delta ${d === null || d === 0 ? 'subtle' : d > 0 ? 'up' : 'down'}`}>{d === null ? 'no earlier data' : `${d > 0 ? '↑ ' : d < 0 ? '↓ ' : ''}${Math.abs(d)}% vs previous period`}</span>
      </div>
    );
  };
  const aov = (x: { sales: number; orders: number }) => (x.orders ? Math.round(x.sales / x.orders) : 0);
  return render(c, 'Reports', 'analytics', (
    <div class="page">
      <PageHeader title="Reports" back="/admin/analytics" sub={`${period.from} to ${period.to}, compared with ${period.prevFrom} to ${period.prevTo}`}>
        <a class="btn" href={href(q, {}, '/export.csv')}>Export CSV</a>
      </PageHeader>
      <ReportTabs on={id} q={q} />
      <form class="card hstack" method="get" action="/admin/analytics/reports" data-nosavebar style="flex-wrap:wrap;align-items:flex-end">
        <input type="hidden" name="report" value={id} />
        <div class="field m-0"><label for="r-range">Period</label><select id="r-range" name="range" data-no-dirty>{PRESETS.map((p) => <option value={p.id} selected={p.id === period.preset}>{p.label}</option>)}</select></div>
        <div class="field m-0"><label for="r-from">From</label><input id="r-from" type="date" name="from" value={period.from} data-no-dirty /></div>
        <div class="field m-0"><label for="r-to">To</label><input id="r-to" type="date" name="to" value={period.to} data-no-dirty /></div>
        {id === 'time' ? <div class="field m-0"><label for="r-by">Group by</label><select id="r-by" name="by" data-no-dirty><option value="day" selected={by === 'day'}>Day</option><option value="week" selected={by === 'week'}>Week</option><option value="month" selected={by === 'month'}>Month</option></select></div> : null}
        <button class="btn" type="submit">Show</button>
        <span class="hint">From and To apply when Period is Custom.</span>
      </form>
      <div class="kpis">
        <Tile label="Sales" value={<Amount cents={t.sales} short />} now={t.sales} was={prev.sales} />
        <Tile label="Paid orders" value={num(t.orders)} now={t.orders} was={prev.orders} />
        <Tile label="Average order value" value={<Amount cents={aov(t)} short />} now={aov(t)} was={aov(prev)} />
        <Tile label="Refunds issued" value={<Amount cents={t.refunds} short />} now={t.refunds} was={prev.refunds} />
      </div>
      <Chart id={id} table={table} />
      <Figures table={table} q={q} />
      <p class="hint mt-12">{SALES_NOTE}</p>
      {DEFINITIONS[id].map((x) => <p class="hint">{x}</p>)}
      {frequency === null ? null : (
        <form class="card" method="post" action="/admin/analytics/reports/email">
          <h2 class="mb-8">Report by email</h2>
          <div class="field"><label for="r-mail">Send a summary to the owner accounts</label>
            <select id="r-mail" name="frequency">
              <option value="" selected={!frequency}>Off</option>
              <option value="weekly" selected={frequency === 'weekly'}>Every week (Monday to Sunday)</option>
              <option value="monthly" selected={frequency === 'monthly'}>Every month</option>
            </select>
            <span class="hint">Sales, orders, refunds and the top products. The first one, for the last full week or month, goes out within 10 minutes. Needs email to be set up.</span></div>
          <button class="btn" type="submit">Save</button>
        </form>
      )}
    </div>
  ));
});

export default r;

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { change } from '../../core/analytics';
import { dim, DIMS, figure, FIGURES, FILTERS, PERIODS, readSpec, SPEC_LIMITS, STARTS, withoutCost, type DimId, type FigureId, type Spec } from '../../core/reportSpec';
import { flash } from '../../lib/auth';
import { can, isOwner } from '../../lib/permissions';
import { build, deleteSaved, filterOptions, filterText, getSaved, listSaved, saveReport, setEmail, type Built, type Saved } from '../../lib/reportBuilder';
import { MAX_ROWS, PRESETS, periodOf, reportCsv, type Period } from '../../lib/reports';
import { centsToInput, fmtDate, money, parseMoney, str } from '../../lib/util';
import type { AppEnv } from '../../types';
import { Banner, PageHeader } from '../../views/ui';
import { BarChart, Ranked } from './analytics';
import { logActivity, render, who } from './common';
import { cell, num, ReportTabs, SALES_NOTE } from './reports';

/**
 * Analytics → Reports → Your reports: staff put a report together from a fixed list (core/reportSpec.ts), look at it, and save it for
 * everyone who sees Analytics. Cost, profit and margin only with the Cost per item permission; emailing one is the owner's.
 */
const r = new Hono<AppEnv>();
const HOME = '/admin/analytics/reports/custom';
/** Rows the page shows; the CSV file holds them all. */
const SHOWN = 200;
const PERIOD_LABEL = Object.fromEntries(PRESETS.map((p) => [p.id, p.label])) as Record<string, string>;

const seesCost = (c: Context<AppEnv>) => can(c.var.admin!, 'cost');
const fmtOf = (kind: string) => (v: number) => (kind === 'money' ? money(v) : kind === 'pct' ? `${v}%` : num(v));

// ── The figures ─────────────────────────────────────────────────────────
const Result = ({ b, sortHref }: { b: Built; sortHref?: (key: string, dir: 'asc' | 'desc') => string }) => {
  const { table, totals, before, lead } = b, rows = table.rows, grouped = table.columns.some((x) => x.kind === 'text'), figures = table.columns.filter((x) => x.key in totals), f = figure(lead);
  const label = (row: (typeof rows)[number]) => table.columns.filter((x) => x.kind === 'text').map((x) => row[x.key]).join(' — ');
  const chart = !grouped || rows.length < 2 ? null
    : b.single && dim(b.single).time ? (rows.length > 120 ? null : <BarChart id="c-report" title={f.label} points={[...rows].sort((x, y) => String(x[b.single!]).localeCompare(String(y[b.single!]))).map((x) => ({ label: String(x[b.single!]).slice(String(x[b.single!]).length > 7 ? 5 : 0), tip: `${x[b.single!]}: ${fmtOf(f.kind)(Number(x[lead] ?? 0))}`, value: Number(x[lead] ?? 0) }))} fmt={(n) => fmtOf(f.kind)(n).replace(/\.00$/, '')} />)
    : b.single === 'hour' || b.single === 'weekday' ? <BarChart id="c-report" title={f.label} points={[...rows].sort((x, y) => String(x.key).localeCompare(String(y.key))).map((x) => ({ label: String(x[b.single!]).slice(0, 5), tip: `${x[b.single!]}: ${fmtOf(f.kind)(Number(x[lead] ?? 0))}`, value: Number(x[lead] ?? 0) }))} fmt={(n) => fmtOf(f.kind)(n).replace(/\.00$/, '')} />
    : <Ranked title="Top 10" unit={f.label.toLowerCase()} empty="" fmt={fmtOf(f.kind)} rows={[...rows].filter((x) => Number(x[lead] ?? 0) > 0).sort((x, y) => Number(y[lead] ?? 0) - Number(x[lead] ?? 0)).slice(0, 10).map((x) => ({ label: label(x), value: Number(x[lead]) }))} />;
  return (
    <>
      <div class="kpis">
        {figures.slice(0, 6).map((x) => {
          const d = totals[x.key] === null || x.kind === 'pct' ? undefined : change(Number(totals[x.key]), Number(before[x.key] ?? 0));
          return (
            <div class="card kpi"><span class="kpi-label">{x.label}</span><b class="kpi-value">{cell(x, totals[x.key]!)}</b>
              <span class={`kpi-delta ${!d ? 'subtle' : d > 0 ? 'up' : 'down'}`}>{d === undefined ? (x.kind === 'pct' && before[x.key] !== null && before[x.key] !== undefined ? `${before[x.key]}% in the period before` : 'nothing to compare') : d === null ? 'no earlier data' : `${d > 0 ? '↑ ' : d < 0 ? '↓ ' : ''}${Math.abs(d)}% vs previous period`}</span></div>
          );
        })}
      </div>
      {chart}
      {grouped ? (
        <div class="card card-flush" style="overflow-x:auto">
          {rows.length ? (
            <table class="tbl">
              <thead><tr>{table.columns.map((x) => {
                const on = table.sort === x.key, can = sortHref && x.key !== 'before' && x.key !== 'change';
                const text = <>{x.label}{on ? (table.dir === 'asc' ? ' ↑' : ' ↓') : ''}</>;
                return <th class={x.kind === 'text' ? '' : 'num'} aria-sort={on ? (table.dir === 'asc' ? 'ascending' : 'descending') : undefined}>{can ? <a href={sortHref(x.key, on ? (table.dir === 'desc' ? 'asc' : 'desc') : x.kind === 'text' ? 'asc' : 'desc')}>{text}</a> : text}</th>;
              })}</tr></thead>
              <tbody>{rows.slice(0, SHOWN).map((row) => <tr>{table.columns.map((x) => <td class={x.kind === 'text' ? '' : 'num'}>{cell(x, row[x.key]!)}</td>)}</tr>)}</tbody>
              <tfoot><tr>{table.columns.map((x, i) => <td class={x.kind === 'text' ? '' : 'num'}><b>{i === 0 ? 'Total' : x.key in totals ? cell(x, totals[x.key]!) : ''}</b></td>)}</tr></tfoot>
            </table>
          ) : <div class="empty"><b>Nothing to report</b><span>No paid order fits in this period. Pick a longer one, or fewer filters.</span></div>}
          {rows.length > SHOWN ? <p class="hint" style="padding:0 16px">Showing {SHOWN} of {num(rows.length)} rows. Export them to see all.</p> : null}
        </div>
      ) : null}
      {b.truncated ? <Banner tone="warn" title={`More than ${num(MAX_ROWS)} rows: only the largest are here.`}>The total counts everything. Narrow the report down with a filter or a shorter period.</Banner> : null}
    </>
  );
};

/** What the figures of this report mean. */
const Notes = ({ spec, narrowed }: { spec: Spec; narrowed: string[] }) => (
  <>
    {narrowed.length ? <p class="hint mt-12">Only: {narrowed.join('; ')}.</p> : null}
    {spec.source === 'orders' ? <p class="hint mt-12">{SALES_NOTE}{spec.figures.some((x) => x === 'refunds' || x === 'net') ? ' “Refunds of these orders” are all refunds made for the orders in the report, also later ones.' : ''}</p>
      : <p class="hint mt-12">Line sales: price times quantity of each item sold, before discounts, without shipping, tips and gift cards. They do not add up to Sales.{spec.figures.some((x) => figure(x).cost) ? ' Cost: what each item cost on the day of the sale, or today for sales from before that was kept. A dash: an item has no cost.' : ''}</p>}
    {spec.by.some((d) => dim(d).many) ? <p class="hint">An order or item with two tags or collections counts under each, so the rows can add up to more than the total.</p> : null}
    {spec.by.includes('collection') || spec.filters.collection || (['type', 'vendor', 'ptag'] as const).some((d) => spec.by.includes(d) || spec.filters[d]) ? <p class="hint">Product type, vendor, tags and collections are those the product has now, not on the day of the sale.</p> : null}
  </>
);

// ── The form ────────────────────────────────────────────────────────────
type Form = { all: (k: string) => string[]; one: (k: string) => string };
const fromQuery = (c: Context<AppEnv>): Form => { const q = new URL(c.req.url).searchParams; return { all: (k) => q.getAll(k), one: (k) => q.get(k) ?? '' }; };
async function fromBody(c: Context<AppEnv>): Promise<Form> {
  const b = await c.req.parseBody({ all: true }), all = (k: string) => [b[k] ?? []].flat().map(String);
  return { all, one: (k) => all(k)[0] ?? '' };
}
function specOf(f: Form): { spec: Spec; error?: string } {
  const cents = (k: string) => { const v = str(f.one(k), 20); return v ? parseMoney(v) : undefined; }, min = cents('min'), max = cents('max'), top = str(f.one('top'), 6);
  const spec = readSpec({
    source: f.one('source'), by: [f.one('by1'), f.one('by2')], figures: f.all('fig'), period: f.one('period'), compare: !!f.one('compare'), sort: f.one('sort'), dir: f.one('dir'), top: /^\d+$/.test(top) ? Number(top) : undefined, min, max,
    filters: Object.fromEntries(FILTERS.map((k) => [k, { not: f.one(`n_${k}`) === 'not', values: f.all(`f_${k}`) }])),
  });
  const error = min === null || max === null ? 'Enter the order total as an amount, like 50 or 49.90.' : min !== undefined && max !== undefined && min > max ? 'The lowest order total is above the highest.'
    : top && spec.top === undefined ? `Enter a number of rows from 1 to ${SPEC_LIMITS.rows}, or leave it empty.` : undefined;
  return error ? { spec, error } : { spec };
}

async function editor(c: Context<AppEnv>, saved: Saved | null, name: string, full: Spec, o: { error?: string; show: boolean }) {
  const cost = seesCost(c), spec = cost ? full : withoutCost(full), hidden = !cost && full.figures.some((x) => figure(x).cost);
  const period = periodOf({ range: spec.period });
  const [options, result, narrowed] = await Promise.all([filterOptions(c.env.DB), o.show && !o.error ? build(c.env.DB, spec, { period, cost }) : null, filterText(c.env.DB, spec, money)]);
  const here = saved ? `${HOME}/${saved.id}/edit` : `${HOME}/new`;
  const Group = ({ id, value, none }: { id: string; value: DimId | undefined; none: string }) => {
    const opt = (k: DimId) => <option value={k} selected={value === k}>{dim(k).label}</option>, ids = Object.keys(DIMS) as DimId[];
    return (
      <select id={id} name={id === 'rb-by1' ? 'by1' : 'by2'}><option value="">{none}</option>
        <optgroup label="Time">{ids.filter((k) => dim(k).time || k === 'weekday' || k === 'hour').map(opt)}</optgroup>
        <optgroup label="Order">{ids.filter((k) => !dim(k).only && !dim(k).time && k !== 'weekday' && k !== 'hour').map(opt)}</optgroup>
        <optgroup label="Item (when items are counted)" data-when="rb-source" data-when-value="items" disabled={spec.source !== 'items'}>{ids.filter((k) => dim(k).only).map(opt)}</optgroup>
      </select>
    );
  };
  const Fig = ({ k }: { k: FigureId }) => {
    const only = figure(k).in.length === 1 ? figure(k).in[0]! : null;
    return <label class="check" {...(only ? { 'data-when': 'rb-source', 'data-when-value': only, hidden: only !== spec.source } : {})}><input type="checkbox" name="fig" value={k} checked={spec.figures.includes(k)} /> {figure(k).label}</label>;
  };
  if (o.error) c.set('flash', { kind: 'err', msg: o.error });
  return render(c, saved ? `Edit ${saved.name}` : 'Create report', 'analytics', (
    <div class="page">
      <PageHeader title={saved ? `Edit ${saved.name}` : 'Create report'} back={saved ? `${HOME}/${saved.id}` : HOME} sub="Choose what to count and how to split it. Preview shows it; nothing is saved until you save." />
      {hidden ? <Banner tone="info" title="This report also has cost figures.">They stay in it. Only staff with the Cost per item permission see them.</Banner> : null}
      <form method="post" action={here} id="report-form" data-nosavebar>
        <div class="card">
          <div class="row">
            <div class="field flex-1"><label for="rb-name">Name</label><input id="rb-name" type="text" name="name" value={name} maxlength={SPEC_LIMITS.name} placeholder="Best sellers in France" /></div>
            <div class="field flex-1"><label for="rb-source">What to count</label><select id="rb-source" name="source"><option value="orders" selected={spec.source === 'orders'}>Orders</option><option value="items" selected={spec.source === 'items'}>Items sold</option></select></div>
          </div>
          <div class="row3">
            <div class="field"><label for="rb-by1">One row for each</label><Group id="rb-by1" value={spec.by[0]} none="Nothing: one total" /></div>
            <div class="field"><label for="rb-by2">Then split by</label><Group id="rb-by2" value={spec.by[1]} none="Nothing" /></div>
            <div class="field"><label for="rb-period">Period</label><select id="rb-period" name="period">{PERIODS.map((p) => <option value={p} selected={spec.period === p}>{PERIOD_LABEL[p]}</option>)}</select></div>
          </div>
          <fieldset class="perm-grid"><legend>Figures (up to {SPEC_LIMITS.figures})</legend>{(Object.keys(FIGURES) as FigureId[]).filter((k) => cost || !figure(k).cost).map((k) => <Fig k={k} />)}</fieldset>
        </div>
        <details class="card" open={narrowed.length > 0}>
          <summary><b>Only some orders or items</b>{narrowed.length ? <span class="muted"> ({narrowed.length})</span> : <span class="muted">: everything counts</span>}</summary>
          <p class="hint">Everything you fill in has to be true. With orders counted, a product filter keeps the orders that hold such an item.</p>
          <div class="row">
            <div class="field flex-1"><label for="rb-min">Order total at least</label><input id="rb-min" type="text" inputmode="decimal" name="min" value={spec.min === undefined ? '' : centsToInput(spec.min)} /></div>
            <div class="field flex-1"><label for="rb-max">Order total at most</label><input id="rb-max" type="text" inputmode="decimal" name="max" value={spec.max === undefined ? '' : centsToInput(spec.max)} /></div>
          </div>
          <div class="rb-filters">
            {FILTERS.map((k) => {
              const on = spec.filters[k], given = options[k], extra = (on?.values ?? []).filter((v) => !given.some((x) => x.value === v)), list = [...given, ...extra.map((v) => ({ value: v, label: v || 'None' }))];
              return list.length ? (
                <div class="field"><label for={`rb-f-${k}`}>{dim(k).label}</label>
                  <select name={`n_${k}`} aria-label={`${dim(k).label}: keep or leave out`}><option value="">is one of</option><option value="not" selected={!!on?.not}>is none of</option></select>
                  <select id={`rb-f-${k}`} name={`f_${k}`} multiple size={3} data-picker={k === 'product' ? 'products' : 'choices'}>{list.map((x) => <option value={x.value} selected={!!on?.values.includes(x.value)}>{x.label}</option>)}</select>
                </div>
              ) : null;
            })}
          </div>
        </details>
        <details class="card" open={!!(spec.sort || spec.top || spec.compare)}>
          <summary><b>Order of the rows</b></summary>
          <div class="row3 mt-8">
            <div class="field"><label for="rb-sort">Sort by</label><select id="rb-sort" name="sort"><option value="">What fits</option>
              <optgroup label="Rows">{(Object.keys(DIMS) as DimId[]).map((k) => <option value={k} selected={spec.sort === k}>{dim(k).label}</option>)}</optgroup>
              <optgroup label="Figures">{(Object.keys(FIGURES) as FigureId[]).filter((k) => cost || !figure(k).cost).map((k) => <option value={k} selected={spec.sort === k}>{figure(k).label}</option>)}</optgroup></select>
              <span class="hint">Something the report has. Otherwise it is left out.</span></div>
            <div class="field"><label for="rb-dir">Direction</label><select id="rb-dir" name="dir"><option value="">What fits</option><option value="desc" selected={spec.dir === 'desc'}>Largest or latest first</option><option value="asc" selected={spec.dir === 'asc'}>Smallest or first first</option></select></div>
            <div class="field"><label for="rb-top">Only the first rows</label><input id="rb-top" type="number" name="top" min="1" max={String(SPEC_LIMITS.rows)} value={spec.top === undefined ? '' : String(spec.top)} placeholder="All" /></div>
          </div>
          <label class="check"><input type="checkbox" name="compare" value="1" checked={!!spec.compare} /><span>Show the period before next to the main figure<span class="hint" style="display:block">Not when the rows are days, weeks, months, quarters or years. The totals on top are always compared.</span></span></label>
        </details>
        <div class="hstack mt-12 mb-12">
          <button class="btn" type="submit" formmethod="get" formaction={here} name="show" value="1" formnovalidate>Preview</button>
          <button class="btn btn-primary" type="submit">{saved ? 'Save report' : 'Create report'}</button>
        </div>
      </form>
      {result ? <section aria-label="Preview" id="preview"><h2 class="mb-8">Preview: {period.from} to {period.to}</h2><Result b={result} /><Notes spec={spec} narrowed={narrowed} /></section> : null}
    </div>
  ));
}

const parsed = (c: Context<AppEnv>) => { const start = c.req.query('start') ?? ''; return Object.hasOwn(STARTS, start) ? STARTS[start]! : null; };
r.get('/new', async (c) => {
  const start = parsed(c), f = fromQuery(c);
  if (start) return editor(c, null, start.name, start.spec, { show: true });
  if (!c.req.query('show')) return editor(c, null, '', readSpec({ figures: ['orders', 'sales'], by: ['month'], period: '12m' }), { show: true });
  const { spec, error } = specOf(f);
  return editor(c, null, str(f.one('name'), SPEC_LIMITS.name), spec, { error, show: true });
});

async function submit(c: Context<AppEnv>, saved: Saved | null) {
  const f = await fromBody(c), name = str(f.one('name'), SPEC_LIMITS.name).trim(), { spec, error } = specOf(f);
  // Staff who don't see costs don't take the cost figures out by saving.
  if (!seesCost(c)) {
    const kept = saved?.spec.source === spec.source ? saved.spec.figures.filter((x) => figure(x).cost) : [];
    spec.figures = [...spec.figures.filter((x) => !figure(x).cost), ...kept];
    // Sorted by one of those, and nothing else picked: it stays so.
    const by = saved?.spec.sort;
    if (!spec.sort && by && kept.includes(by as FigureId)) { spec.sort = by; if (saved.spec.dir) spec.dir = saved.spec.dir; }
    if (!spec.figures.length) spec.figures = [spec.source === 'items' ? 'lineSales' : 'sales'];
  }
  if (error || !name) return editor(c, saved, name, spec, { error: error ?? 'Give the report a name.', show: false });
  const id = await saveReport(c.env.DB, saved?.id ?? null, name, readSpec(spec), who(c));
  if (id === null) { flash(c, 'err', saved ? 'The report is gone.' : `The limit is ${SPEC_LIMITS.reports} reports. Delete one first.`); return c.redirect(HOME, 303); }
  await logActivity(c, `report ${saved ? 'edited' : 'created'}: ${name}`);
  flash(c, 'ok', saved ? 'Report saved.' : 'Report created. Everyone who sees Analytics can open it.');
  return c.redirect(`${HOME}/${id}`, 303);
}
r.post('/new', (c) => submit(c, null));

r.get('/', async (c) => {
  const list = await listSaved(c.env.DB);
  return render(c, 'Your reports', 'analytics', (
    <div class="page">
      <PageHeader title="Reports" back="/admin/analytics" sub="Reports you put together yourself. Everyone who sees Analytics can open them.">{list.length < SPEC_LIMITS.reports ? <a class="btn btn-primary" href={`${HOME}/new`}>Create report</a> : null}</PageHeader>
      <ReportTabs on="custom" />
      {list.length ? (
        <div class="card card-flush"><table class="tbl"><thead><tr><th>Report</th><th>Counts</th><th>Rows</th><th>Period</th><th>Changed</th></tr></thead>
          <tbody>{list.map((x) => <tr><td><a href={`${HOME}/${x.id}`}><b>{x.name}</b></a>{x.email ? <> <span class="badge">{x.email === 'weekly' ? 'Emailed weekly' : 'Emailed monthly'}</span></> : null}</td><td>{x.spec.source === 'items' ? 'Items sold' : 'Orders'}</td><td>{x.spec.by.map((d) => dim(d).label).join(', ') || 'One total'}</td><td>{PERIOD_LABEL[x.spec.period]}</td><td>{fmtDate(x.updatedAt)}{x.createdBy ? <span class="muted"> · made by {x.createdBy}</span> : null}</td></tr>)}</tbody></table></div>
      ) : null}
      <div class={`card${list.length ? '' : ' empty'}`}>
        {list.length ? <h2 class="mb-8">Start from an example</h2> : <><b>No reports yet</b><span>Start from an example, or from scratch.</span></>}
        <div class="hstack mt-8" style={`flex-wrap:wrap${list.length ? '' : ';justify-content:center'}`}>{Object.entries(STARTS).filter(([, x]) => seesCost(c) || !x.spec.figures.some((k) => figure(k).cost)).map(([k, x]) => <a class="btn" href={`${HOME}/new?start=${k}`}>{x.label}</a>)}</div>
      </div>
    </div>
  ));
});

/** A saved report, with the period and order of rows the address asks for. */
function asked(c: Context<AppEnv>, x: Saved): { spec: Spec; period: Period; q: Record<string, string> } {
  const range = c.req.query('range') || x.spec.period, period = periodOf({ range, from: c.req.query('from'), to: c.req.query('to') });
  const sort = c.req.query('sort') ?? '', dir = c.req.query('dir') ?? '', spec = sort ? readSpec({ ...x.spec, sort, dir }) : x.spec;
  return { spec, period, q: { range: period.preset, ...(period.preset === 'custom' ? { from: period.from, to: period.to } : {}), ...(sort && spec.sort === sort ? { sort, dir: spec.dir ?? '' } : {}) } };
}
const url = (id: number, q: Record<string, string>, path = '') => `${HOME}/${id}${path}?${new URLSearchParams(Object.entries(q).filter(([, v]) => v))}`;
const one = async (c: Context<AppEnv>) => getSaved(c.env.DB, Number(c.req.param('id')));

r.get('/:id{[0-9]+}', async (c) => {
  const x = await one(c);
  if (!x) return c.notFound();
  const cost = seesCost(c), { spec: full, period, q } = asked(c, x), spec = cost ? full : withoutCost(full);
  const [b, narrowed] = await Promise.all([build(c.env.DB, spec, { period, cost }), filterText(c.env.DB, spec, money)]);
  return render(c, x.name, 'analytics', (
    <div class="page">
      <PageHeader title={x.name} back={HOME} sub={`${period.from} to ${period.to}, compared with ${period.prevFrom} to ${period.prevTo}`}>
        <a class="btn" href={url(x.id, q, '/export.csv')}>Export CSV</a><a class="btn" href={`${HOME}/${x.id}/edit`}>Edit</a>
      </PageHeader>
      <form class="card hstack" method="get" action={`${HOME}/${x.id}`} data-nosavebar style="flex-wrap:wrap;align-items:flex-end">
        <div class="field m-0"><label for="r-range">Period</label><select id="r-range" name="range" data-no-dirty>{PRESETS.map((p) => <option value={p.id} selected={p.id === period.preset}>{p.label}</option>)}</select></div>
        <div class="field m-0"><label for="r-from">From</label><input id="r-from" type="date" name="from" value={period.from} data-no-dirty /></div>
        <div class="field m-0"><label for="r-to">To</label><input id="r-to" type="date" name="to" value={period.to} data-no-dirty /></div>
        <button class="btn" type="submit">Show</button>
        <span class="hint">From and To apply when Period is Custom. The saved period stays as it is.</span>
      </form>
      <Result b={b} sortHref={(sort, dir) => url(x.id, { ...q, sort, dir })} />
      <Notes spec={spec} narrowed={narrowed} />
      {isOwner(c.var.admin) ? (
        <form class="card" method="post" action={`${HOME}/${x.id}/email`}>
          <h2 class="mb-8">Send it by email</h2>
          <div class="field"><label for="r-mail">Send this report to the owner accounts</label>
            <select id="r-mail" name="frequency"><option value="" selected={!x.email}>Off</option><option value="weekly" selected={x.email === 'weekly'}>Every week (Monday to Sunday)</option><option value="monthly" selected={x.email === 'monthly'}>Every month</option></select>
            <span class="hint">The last full week or month, whatever period the report has: the totals and the first 20 rows, with a link to the rest. The first one goes out within 10 minutes. Needs email to be set up.</span></div>
          <button class="btn" type="submit">Save</button>
        </form>
      ) : null}
      <div class="hstack mt-12">
        <form class="inline" method="post" action={`${HOME}/${x.id}/copy`}><button class="btn" type="submit">Duplicate</button></form>
        <form class="inline" method="post" action={`${HOME}/${x.id}/delete`} data-confirm="Delete this report? Your orders and figures stay."><button class="btn btn-critical" type="submit">Delete</button></form>
      </div>
    </div>
  ));
});

r.get('/:id{[0-9]+}/export.csv', async (c) => {
  const x = await one(c);
  if (!x) return c.notFound();
  const { spec, period } = asked(c, x), b = await build(c.env.DB, spec, { period, cost: seesCost(c) });
  await logActivity(c, `report exported: ${x.name} ${period.from} to ${period.to}`);
  const file = x.name.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60) || 'report';
  return c.body(reportCsv(b.table), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${file}-${period.from}-${period.to}.csv"` });
});

r.get('/:id{[0-9]+}/edit', async (c) => {
  const x = await one(c);
  if (!x) return c.notFound();
  if (!c.req.query('show')) return editor(c, x, x.name, x.spec, { show: true });
  const f = fromQuery(c), { spec, error } = specOf(f);
  return editor(c, x, str(f.one('name'), SPEC_LIMITS.name), spec, { error, show: true });
});
r.post('/:id{[0-9]+}/edit', async (c) => { const x = await one(c); return x ? submit(c, x) : c.notFound(); });

r.post('/:id{[0-9]+}/copy', async (c) => {
  const x = await one(c);
  if (!x) return c.notFound();
  const name = `${x.name.slice(0, SPEC_LIMITS.name - 7)} (copy)`, id = await saveReport(c.env.DB, null, name, x.spec, who(c));
  if (id === null) { flash(c, 'err', `The limit is ${SPEC_LIMITS.reports} reports. Delete one first.`); return c.redirect(`${HOME}/${x.id}`, 303); }
  await logActivity(c, `report created: ${name}`);
  flash(c, 'ok', 'Report duplicated. This is the copy.');
  return c.redirect(`${HOME}/${id}/edit`, 303);
});
r.post('/:id{[0-9]+}/delete', async (c) => {
  const x = await one(c);
  if (!x) return c.notFound();
  await deleteSaved(c.env.DB, x.id);
  await logActivity(c, `report deleted: ${x.name}`);
  flash(c, 'ok', 'Report deleted.');
  return c.redirect(HOME, 303);
});
r.post('/:id{[0-9]+}/email', async (c) => {
  if (!isOwner(c.var.admin)) return c.text('Forbidden', 403);
  const x = await one(c);
  if (!x) return c.notFound();
  const v = str((await c.req.parseBody()).frequency, 10), email: Saved['email'] = v === 'weekly' || v === 'monthly' ? v : '';
  await setEmail(c.env.DB, x.id, email);
  await logActivity(c, `report email of ${x.name}: ${email || 'off'}`);
  flash(c, 'ok', email ? `Report email set to ${email}.` : 'Report email turned off.');
  return c.redirect(`${HOME}/${x.id}`, 303);
});

export default r;

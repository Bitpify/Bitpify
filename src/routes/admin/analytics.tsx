// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv } from '../../types';
import { countryName } from '../../core/countries';
import { analyticsReport, RANGES, type RangeId, type Report } from '../../lib/analytics';
import { money } from '../../lib/util';
import { Amount, amountText, PageHeader } from '../../views/ui';
import { btcScale, centsToSats, getDisplayRate } from '../../lib/btcRate';
import type { Child } from 'hono/jsx';
import { render } from './common';

/**
 * Analytics (Shopify: Analytics → Overview). Visits come from the cookieless
 * beacon (core/analytics.ts); sales and orders from the orders table.
 */
const r = new Hono<AppEnv>();

const num = (n: number) => new Intl.NumberFormat('en-US').format(n);
const pct = (n: number) => `${n.toFixed(n < 10 ? 2 : 1)}%`;

const Delta = ({ v, invert = false }: { v: number | null; invert?: boolean }) => {
  if (v === null) return <span class="kpi-delta subtle">no earlier data</span>;
  const up = v > 0, flat = v === 0;
  const good = flat ? null : up !== invert;
  return <span class={`kpi-delta ${good === null ? 'subtle' : good ? 'up' : 'down'}`}>{flat ? '→' : up ? '↑' : '↓'} {Math.abs(v)}% <span class="subtle">vs previous period</span></span>;
};

const Tile = ({ label, value, delta, hint }: { label: string; value: Child; delta: number | null; hint?: string }) => (
  <div class="card kpi">
    <span class="kpi-label" title={hint}>{label}</span>
    <b class="kpi-value">{value}</b>
    <Delta v={delta} />
  </div>
);

type Point = { label: string; tip: string; value: number };

/** Group daily points into weeks or months for long ranges. */
function buckets(rep: Report, pick: (d: Report['daily'][number]) => number, fmt: (n: number) => string): Point[] {
  const days = rep.daily;
  const label = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
  if (days.length <= 31) return days.map((d) => ({ label: label(d.day, { day: 'numeric', month: 'short' }), tip: `${label(d.day, { weekday: 'short', day: 'numeric', month: 'short' })}: ${fmt(pick(d))}`, value: pick(d) }));
  const groups = new Map<string, { first: string; last: string; value: number }>();
  for (const d of days) {
    const key = days.length > 120 ? d.day.slice(0, 7) : (() => { const t = new Date(`${d.day}T00:00:00Z`); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); })();
    const g = groups.get(key) ?? { first: d.day, last: d.day, value: 0 };
    groups.set(key, { first: g.first, last: d.day, value: g.value + pick(d) });
  }
  return [...groups.values()].map((g) => days.length > 120
    ? { label: label(g.first, { month: 'short' }), tip: `${label(g.first, { month: 'long', year: 'numeric' })}: ${fmt(g.value)}`, value: g.value }
    : { label: label(g.first, { day: 'numeric', month: 'short' }), tip: `Week of ${label(g.first, { day: 'numeric', month: 'short' })}: ${fmt(g.value)}`, value: g.value });
}

/** A single-series bar chart: thin bars, rounded data ends, recessive grid, hover tooltip. */
export const BarChart = ({ title, points, fmt, id }: { title: string; points: Point[]; fmt: (n: number) => string; id: string }) => {
  const W = 720, H = 200, padL = 52, padB = 26, padT = 10;
  const max = Math.max(...points.map((p) => p.value), 0);
  const step = (() => { if (!max) return 1; const raw = max / 3; const m = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((x) => x * m).find((x) => x >= raw)!; })();
  const top = step * 3 || 1;
  const plotW = W - padL, plotH = H - padB - padT;
  const slot = plotW / Math.max(points.length, 1);
  const bw = Math.max(2, Math.min(28, slot - 2));
  const y = (v: number) => padT + plotH - (v / top) * plotH;
  const every = Math.ceil(points.length / 8);
  return (
    <figure class="card an-chart" aria-labelledby={`${id}-t`}>
      <figcaption id={`${id}-t`} class="chart-title">{title}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, bar chart`} preserveAspectRatio="none" class="chart-svg">
        {[0, 1, 2, 3].map((i) => (
          <g>
            <line x1={padL} x2={W} y1={y(step * i)} y2={y(step * i)} class={i ? 'grid' : 'axis'} />
            <text x={padL - 8} y={y(step * i) + 4} text-anchor="end" class="tick">{max ? fmt(step * i) : i ? '' : fmt(0)}</text>
          </g>
        ))}
        {points.map((p, i) => {
          const x = padL + i * slot + (slot - bw) / 2;
          const h = Math.max(0, y(0) - y(p.value));
          const rr = Math.min(4, bw / 2, h);
          const d = h > 0 ? `M${x},${y(0)} V${y(p.value) + rr} Q${x},${y(p.value)} ${x + rr},${y(p.value)} H${x + bw - rr} Q${x + bw},${y(p.value)} ${x + bw},${y(p.value) + rr} V${y(0)} Z` : '';
          return (
            <g class="bar" data-tip={p.tip}>
              <rect x={padL + i * slot} y={padT} width={slot} height={plotH} class="hit"><title>{p.tip}</title></rect>
              {d ? <path d={d} class="mark" /> : null}
              {i % every === 0 ? <text x={padL + i * slot + slot / 2} y={H - 8} text-anchor="middle" class="tick">{p.label}</text> : null}
            </g>
          );
        })}
        {max ? null : <text x={padL + plotW / 2} y={padT + plotH / 2} text-anchor="middle" class="tick">No data in this period</text>}
      </svg>
      <div class="chart-tip" hidden></div>
    </figure>
  );
};


/** Ranked list with a share bar (the table is the view; the bar is a reading aid). */
export const Ranked = ({ title, rows, unit, empty, labelOf, fmt = num }: { title: string; rows: { label: string; value: number; extra?: number }[]; unit: string; empty: string; labelOf?: (s: string) => string; fmt?: (n: number) => string }) => {
  const max = Math.max(1, ...rows.map((x) => x.value));
  return (
    <div class="card card-flush">
      <div class="card-h" style="padding:14px 16px 0"><h2>{title}</h2><span class="muted fs-12">{unit}</span></div>
      {rows.length ? (
        <table class="tbl ranked">
          <tbody>{rows.map((x) => (
            <tr>
              <td><div class="share" style={`width:${Math.max(2, (x.value / max) * 100).toFixed(1)}%`} aria-hidden="true"></div><span class="share-label">{labelOf ? labelOf(x.label) : x.label}</span></td>
              <td class="num">{fmt(x.value)}</td>
            </tr>
          ))}</tbody>
        </table>
      ) : <p class="muted" style="padding:0 16px 14px">{empty}</p>}
    </div>
  );
};

r.get('/', async (c) => {
  const range = (RANGES.find((x) => x.id === c.req.query('range'))?.id ?? '30d') as RangeId;
  const rep = await analyticsReport(c.env.DB, range);
  const t = rep.totals;
  const f0 = rep.funnel[0].value || 0;
  const salesPoints = buckets(rep, (d) => d.sales, amountText);
  const rate = getDisplayRate();
  const scale = rate ? btcScale(centsToSats(Math.max(0, ...salesPoints.map((p) => p.value)), rate.perBtc)) : null;
  const salesTick = (n: number) => (rate && scale ? scale(centsToSats(n, rate.perBtc)) : n >= 100_000 ? `${Math.round(n / 100_000)}k` : money(n).replace(/\.00$/, ''));
  const DEVICE: Record<string, string> = { desktop: 'Desktop', mobile: 'Mobile', tablet: 'Tablet', '': 'Unknown' };
  return render(c, 'Analytics', 'analytics', (
    <div class="page">
      <PageHeader title="Analytics" sub="Visits are counted without cookies and without storing IP addresses. A visitor counts once per day.">
        <nav class="tabs" aria-label="Date range">
          {RANGES.map((x) => <a href={`/admin/analytics?range=${x.id}`} class={x.id === range ? 'on' : ''} aria-current={x.id === range ? 'page' : undefined}>{x.label}</a>)}
        </nav>
        <a class="btn" href={`/admin/analytics/reports?range=${range}`}>Reports</a>
      </PageHeader>
      <div class="kpis">
        <Tile label="Visitors" value={num(t.visitors)} delta={rep.changes.visitors} hint="Unique visitors per day, added up" />
        <Tile label="Page views" value={num(t.views)} delta={rep.changes.views} />
        <Tile label="Order requests" value={num(t.orders)} delta={rep.changes.orders} />
        <Tile label="Conversion rate" value={pct(t.conversion)} delta={rep.changes.conversion} hint="Order requests per visitor, without counter sales" />
        <Tile label="Sales" value={<Amount cents={t.sales} short />} delta={rep.changes.sales} hint="Paid orders, by payment date, shipping included" />
        <Tile label="Average order value" value={<Amount cents={t.aov} short />} delta={rep.changes.aov} />
      </div>
      <div class="charts">
        <BarChart id="c-visitors" title="Visitors" points={buckets(rep, (d) => d.visitors, num)} fmt={(n) => num(Math.round(n))} />
        <BarChart id="c-sales" title="Sales" points={salesPoints} fmt={salesTick} />
      </div>
      <div class="cols-2">
        <div class="card">
          <div class="card-h"><h2>Conversion funnel</h2><span class="muted fs-12">visitors · share of visitors</span></div>
          {rep.funnel.map((s) => (
            <div class="funnel-row">
              <span>{s.label}</span>
              <div class="funnel-bar"><div style={`width:${f0 && s.value ? Math.max(1, (s.value / f0) * 100).toFixed(1) : 0}%`}></div></div>
              <b class="num">{num(s.value)}</b>
              <span class="muted num">{f0 ? pct((s.value / f0) * 100) : '—'}</span>
            </div>
          ))}
          <p class="hint mt-12">Order requests and payments are counted by date, so a payment can land in a later period than its visit.</p>
        </div>
        <div class="card card-flush">
          <div class="card-h" style="padding:14px 16px 0"><h2>Products</h2></div>
          {rep.products.length ? (
            <table class="tbl">
              <thead><tr><th>Product</th><th class="num">Viewed</th><th class="num">Carted</th><th class="num">Sold</th><th class="num">Sales</th></tr></thead>
              <tbody>{rep.products.map((p) => <tr><td>{p.name}</td><td class="num">{num(p.views)}</td><td class="num">{num(p.carts)}</td><td class="num">{num(p.units)}</td><td class="num">{money(p.revenue)}</td></tr>)}</tbody>
            </table>
          ) : <p class="muted" style="padding:0 16px 14px">No product views or sales in this period.</p>}
        </div>
      </div>
      <div class="cols-3">
        <Ranked title="Top pages" rows={rep.pages} unit="visitors" empty="No visits yet. They show up here once people open your shop." />
        <Ranked title="Referrers" rows={rep.referrers} unit="visitors" empty="No visits yet. They show up here once people open your shop." labelOf={(s) => s || 'Direct / none'} />
        <Ranked title="Countries" rows={rep.countries} unit="visitors" empty="No visits yet. They show up here once people open your shop." labelOf={(s) => (s ? countryName(s) : 'Unknown')} />
        <Ranked title="Devices" rows={rep.devices} unit="visitors" empty="No visits yet. They show up here once people open your shop." labelOf={(s) => DEVICE[s] ?? s} />
        {rep.sources.length ? <Ranked title="Campaigns (utm_source)" rows={rep.sources} unit="visitors" empty="" /> : null}
      </div>
      <p class="hint">Days run in the shop's time zone. Staff browsers, the theme editor and known bots aren't counted. Visit data is kept for 400 days.</p>
    </div>
  ));
});

export default r;

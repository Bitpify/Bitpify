// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { formatRate } from '../../core/vat';
import { canOpen } from '../../lib/permissions';
import { loadTaxReport, parsePeriod, presets, reportCountry, taxReportCsv, type VatLine } from '../../lib/taxReport';
import { fmtDate, money } from '../../lib/util';
import { EmptyState, PageHeader } from '../../views/ui';
import { logAccess, render } from './common';

const r = new Hono<AppEnv>();
const PATH = '/admin/settings/taxes/report';
const CSV_LIMIT = 5000;

const rateLabel = (l: VatLine) => (l.reverse ? 'Reverse charge' : l.rateBps === null ? 'No VAT' : formatRate(l.rateBps));

r.get('/report', async (c) => {
  const period = parsePeriod(c.req.query('from'), c.req.query('to'));
  const rep = await loadTaxReport(c.env.DB, period);
  // The list opens buyers' company names and VAT numbers.
  if (rep.reverse.some((x) => x.vatId)) await logAccess(c, 'Viewed tax report', `${period.from} to ${period.to}`);
  const query = `from=${period.from}&to=${period.to}`;
  const currencies = [...new Set(rep.lines.map((l) => l.currency))];
  const sum = (cur: string, f: (l: VatLine) => number) => rep.lines.filter((l) => l.currency === cur).reduce((n, l) => n + f(l), 0);
  return render(c, 'Tax report', 'settings', (
    <div class="page">
      <PageHeader title="Tax report" back="/admin/settings/taxes" sub="Paid orders by the day they were paid, per delivery country and VAT rate.">
        {canOpen(c.var.admin!, `${PATH}.csv`) ? <a class="btn" href={`${PATH}.csv?${query}`}>Export</a> : null}
      </PageHeader>
      <form class="card" method="get" action={PATH}>
        <div class="row">
          <div class="field"><label for="tr-from">From</label><input id="tr-from" type="date" name="from" value={period.from} required /></div>
          <div class="field"><label for="tr-to">To</label><input id="tr-to" type="date" name="to" value={period.to} required /></div>
        </div>
        <div class="spread"><span class="hstack" style="flex-wrap:wrap">{presets().map((p) => <a class={`chip${p.from === period.from && p.to === period.to ? ' on' : ''}`} href={`${PATH}?from=${p.from}&to=${p.to}`}>{p.label}</a>)}</span><button class="btn" type="submit">Show</button></div>
      </form>
      <div class="card card-flush">
        <div class="card-h" style="padding-bottom:12px"><h2>VAT by country and rate</h2></div>
        {rep.lines.length ? (
          <table class="tbl">
            <thead><tr><th>Country</th><th>Rate</th><th class="num">Orders</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Gross</th></tr></thead>
            <tbody>
              {rep.lines.map((l) => (
                <tr><td>{reportCountry(l.country)}</td><td>{rateLabel(l)}</td><td class="num">{l.orders}</td><td class="num">{money(l.netCents, l.currency)}</td><td class="num">{money(l.vatCents, l.currency)}</td><td class="num">{money(l.netCents + l.vatCents, l.currency)}</td></tr>
              ))}
              {currencies.map((cur) => (
                <tr class="fw-6"><td colspan={3}>Total{currencies.length > 1 ? ` ${cur}` : ''}</td><td class="num">{money(sum(cur, (l) => l.netCents), cur)}</td><td class="num">{money(sum(cur, (l) => l.vatCents), cur)}</td><td class="num">{money(sum(cur, (l) => l.netCents + l.vatCents), cur)}</td></tr>
              ))}
            </tbody>
          </table>
        ) : <EmptyState title="No paid orders in this period">Pick other dates above. An order counts on the day it was paid.</EmptyState>}
        <p class="hint" style="padding:0 16px 14px">Shipping is included; tips and gift cards sold are not. An order with several rates counts in each of their rows. Refunds and returns are not deducted.</p>
      </div>
      {rep.reverse.length ? (
        <div class="card card-flush">
          <div class="card-h" style="padding-bottom:12px"><h2>Reverse charge</h2></div>
          <table class="tbl">
            <thead><tr><th>Order</th><th>Paid</th><th>Country</th><th>Company</th><th>VAT number</th><th>VIES consultation</th><th class="num">Net</th></tr></thead>
            <tbody>
              {rep.reverse.map((l) => (
                <tr>
                  <td class="nowrap"><a class="mono" href={`/admin/orders/${l.id}`}>{l.id}</a></td><td class="nowrap">{fmtDate(l.paidAt, false)}</td><td>{reportCountry(l.country)}</td>
                  <td>{l.company || <span class="muted">{l.erased ? 'Erased' : '—'}</span>}</td><td class="mono">{l.vatId || <span class="muted">{l.erased ? 'Erased' : '—'}</span>}</td>
                  <td>{l.check ? <>{fmtDate(l.check.at, false)}{l.check.id ? <div class="subtle mono fs-12">{l.check.id}</div> : null}</> : '—'}</td><td class="num">{money(l.netCents, l.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p class="hint" style="padding:0 16px 14px">{rep.moreReverse ? 'Only the first orders are shown; the export has more. ' : ''}Company names and VAT numbers are erased with the buyer’s other details (Settings → Privacy & data), so export each period before then.</p>
        </div>
      ) : null}
      {rep.deposits.length ? (
        <div class="card card-flush">
          <div class="card-h" style="padding-bottom:12px"><h2>Pre-order deposits received in this period</h2></div>
          <table class="tbl">
            <thead><tr><th>Country</th><th class="num">Orders</th><th class="num">Amount</th></tr></thead>
            <tbody>{rep.deposits.map((l) => <tr><td>{reportCountry(l.country)}</td><td class="num">{l.orders}</td><td class="num">{money(l.cents, l.currency)}</td></tr>)}</tbody>
          </table>
          <p class="hint" style="padding:0 16px 14px">Not included above: these orders count on the day the rest is paid. In many countries, the EU among them, VAT on a payment in advance is usually due when it arrives. Ask your accountant how to report it.</p>
        </div>
      ) : null}
      {rep.onTerms.length ? (
        <div class="card card-flush">
          <div class="card-h" style="padding-bottom:12px"><h2>Sold on payment terms in this period, not paid in it</h2></div>
          <table class="tbl">
            <thead><tr><th>Country</th><th class="num">Orders</th><th class="num">VAT in it</th><th class="num">Amount</th></tr></thead>
            <tbody>{rep.onTerms.map((l) => <tr><td>{reportCountry(l.country)}</td><td class="num">{l.orders}</td><td class="num">{money(l.vatCents, l.currency)}</td><td class="num">{money(l.cents, l.currency)}</td></tr>)}</tbody>
          </table>
          <p class="hint" style="padding:0 16px 14px">Not included above: these orders count on the day they are paid. Unless you account for VAT when you are paid, it is usually due when the goods are delivered or invoiced. Ask your accountant how to report it.</p>
        </div>
      ) : null}
      {rep.refunds.length ? (
        <div class="card card-flush">
          <div class="card-h" style="padding-bottom:12px"><h2>Refunds sent in this period</h2></div>
          <table class="tbl">
            <thead><tr><th>Country</th><th class="num">Refunds</th><th class="num">Amount</th></tr></thead>
            <tbody>{rep.refunds.map((l) => <tr><td>{reportCountry(l.country)}</td><td class="num">{l.refunds}</td><td class="num">{money(l.cents, l.currency)}</td></tr>)}</tbody>
          </table>
          <p class="hint" style="padding:0 16px 14px">Not deducted above: a refund does not record which items or VAT rates it is for. Work out the VAT to correct with your accountant.</p>
        </div>
      ) : null}
      <p class="hint">This report is a help for your bookkeeping, not tax advice.</p>
    </div>
  ));
});

r.get('/report.csv', async (c) => {
  const period = parsePeriod(c.req.query('from'), c.req.query('to'));
  const rep = await loadTaxReport(c.env.DB, period, { reverseLimit: CSV_LIMIT });
  await logAccess(c, 'Exported tax report CSV', `${period.from} to ${period.to}, ${rep.reverse.length} reverse-charge orders`);
  if (rep.moreReverse) return c.text(`More than ${CSV_LIMIT} reverse-charge orders in this period. Export a shorter one.`, 400);
  return c.body(taxReportCsv(rep), 200, {
    'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store',
    'content-disposition': `attachment; filename="tax-report-${period.from}-to-${period.to}.csv"`,
  });
});

export default r;

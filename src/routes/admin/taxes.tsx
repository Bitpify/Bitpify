// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { saveSettings } from '../../lib/settings';
import { now } from '../../lib/util';
import { PageHeader, Annotated } from '../../views/ui';
import { COUNTRIES, countryCode, countryName } from '../../core/countries';
import { formatRate, loadTaxRates, taxMode } from '../../core/vat';
import { loadTaxClasses } from '../../core/orderTax';
import { canOpen } from '../../lib/permissions';
import { render } from './common';
import report from './taxReport';
import duties, { DutiesCard } from './duties';
import { loadDutyRules } from '../../core/duties';
import setup, { BusinessCard, ClassesCard } from './taxSetup';
import { classUse } from '../../lib/taxClasses';

const r = new Hono<AppEnv>();
r.route('/', report);
r.route('/', setup);
r.route('/duties', duties);

/** "19" or "5,5" → 1900/550. Anything a rate cannot be: null. */
const bpsOf = (v: string): number | null => {
  const n = Number(String(v).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100);
};

const MODES: Array<[TaxModeValue, string, string]> = [
  ['off', 'Don’t charge VAT', 'Not VAT registered, or you handle tax outside the shop. No VAT is calculated, charged or shown; saved rates are kept for later.'],
  ['inclusive', 'Prices include VAT', 'EU-style: the listed cents already contain the tax, and checkout, receipts and invoices show the VAT inside the total.'],
  ['exclusive', 'Add VAT at checkout', 'US-style: listed prices are pre-tax, and the buyer’s country’s rate is added to the invoice at checkout.'],
];
type TaxModeValue = 'off' | 'inclusive' | 'exclusive';

r.get('/', async (c) => {
  const [rates, classes, used, dutyRules] = await Promise.all([loadTaxRates(c.env.DB), loadTaxClasses(c.env.DB), classUse(c.env.DB), loadDutyRules(c.env.DB)]);
  const byCode = new Map(rates.map((x) => [x.country, x]));
  const mode = taxMode(c.var.settings);
  const rows = rates.map((x) => ({ ...x, name: countryName(x.country) ?? x.country }));
  const pickable = COUNTRIES.filter((x) => !byCode.has(x.code));
  return render(c, 'Taxes and duties', 'settings', (
    <div class="page">
      <PageHeader title="Taxes and duties" back="/admin/settings" sub="How VAT is charged and shown at checkout, on receipts and on invoices.">
        {canOpen(c.var.admin!, '/admin/settings/taxes/report') ? <a class="btn" href="/admin/settings/taxes/report">Report</a> : null}
      </PageHeader>
      <Annotated id="tax-calc" title="Tax calculations" about="Choose how prices and VAT work in this shop. A change applies to new orders; existing receipts keep their VAT.">
      <form class="card" method="post" action="/admin/settings/taxes/mode">
        <fieldset class="choice-list">
          <legend class="sr-only">How this shop handles VAT</legend>
          {MODES.map(([value, title, desc]) => (
            <label class="choice">
              <input type="radio" name="mode" value={value} checked={mode === value} />
              <span><span class="fw-6">{title}</span><span class="hint">{desc}</span></span>
            </label>
          ))}
        </fieldset>
        <div class="card-f"><button class="btn btn-primary" type="submit">Save</button></div>
      </form>
      </Annotated>
      <Annotated id="tax-rates" title="VAT rates" about={`${rows.length} ${rows.length === 1 ? 'country' : 'countries'}. Countries without a rate are not taxed.`}>
      <div class="card card-flush">
        <p class="muted" style="padding:14px 16px 12px;margin:0">
          {mode === 'off'
            ? 'VAT collection is off, so these rates are kept but not used.'
            : mode === 'exclusive'
              ? 'The buyer’s shipping country decides the rate added at checkout.'
              : 'Prices already contain VAT: the rate decides how much of the total is shown as VAT, by the buyer’s shipping country.'}
        </p>
        {rows.length ? (
          <table class="tbl">
            <thead><tr><th>Country</th><th style="width:150px">Rate</th><th style="width:1%"></th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr>
                  <td><span class="fw-6">{row.name}</span> <span class="subtle mono fs-12">{row.country}</span></td>
                  <td>
                    <form id={`tax-${row.country}`} method="post" action="/admin/settings/taxes" class="hstack">
                      <input type="hidden" name="country" value={row.country} />
                      <input style="width:80px" type="text" inputmode="decimal" name="rate" value={formatRate(row.rateBps).replace('%', '')} aria-label={`VAT percent for ${row.name}`} />
                      <span class="muted">%</span>
                    </form>
                  </td>
                  <td class="num nowrap">
                    <button class="btn" type="submit" form={`tax-${row.country}`}>Save</button>
                    <button class="btn btn-plain" type="submit" form={`tax-${row.country}`} name="remove" value="1">Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div class="empty" style="padding:20px 16px"><b>No VAT rates yet</b>Countries without a rate are not taxed.</div>}
        {pickable.length ? (
          <form method="post" action="/admin/settings/taxes/new" class="tax-add">
            <div class="field"><label for="tax-country">Add a country</label>
              <select id="tax-country" name="country">{pickable.map((x) => <option value={x.code}>{x.name}</option>)}</select></div>
            <div class="field"><label for="tax-rate">Rate (%)</label><input id="tax-rate" style="width:96px" type="text" inputmode="decimal" name="rate" placeholder="19" /></div>
            <button class="btn" type="submit">Add rate</button>
          </form>
        ) : null}
      </div>
      </Annotated>
      <ClassesCard classes={classes} rates={rates} used={used} />
      <BusinessCard s={c.var.settings} />
      <DutiesCard rules={dutyRules} />
      <p class="hint">Bitpify works out VAT from what you enter here. It is not tax advice: check your rates and settings with an accountant.</p>
    </div>
  ));
});

r.post('/mode', async (c) => {
  const f = await c.req.parseBody();
  const value = ['off', 'inclusive', 'exclusive'].includes(String(f.mode)) ? String(f.mode) as TaxModeValue : null;
  if (!value) { flash(c, 'err', 'Pick how this shop handles VAT.'); return c.redirect('/admin/settings/taxes', 303); }
  await saveSettings(c.env.DB, { tax_mode: value });
  flash(c, 'ok', value === 'off'
    ? 'VAT collection is off. New orders carry no VAT; existing receipts keep theirs.'
    : value === 'exclusive'
      ? 'VAT is added at checkout: prices are pre-tax and the buyer’s country’s rate is added to the invoice.'
      : 'Prices include VAT: totals now show the tax they contain.');
  return c.redirect('/admin/settings/taxes', 303);
});

r.post('/', async (c) => {
  const f = await c.req.parseBody();
  const code = countryCode(String(f.country ?? ''));
  const removing = f.remove === '1';
  if (!code) { flash(c, 'err', 'Pick a country.'); return c.redirect('/admin/settings/taxes', 303); }
  if (removing) {
    await c.env.DB.prepare('DELETE FROM tax_rates WHERE country = ?1').bind(code).run();
    flash(c, 'ok', `${countryName(code) ?? code} removed. Orders already placed keep their VAT.`);
    return c.redirect('/admin/settings/taxes', 303);
  }
  const bps = bpsOf(String(f.rate ?? ''));
  if (bps == null) { flash(c, 'err', 'Enter a rate between 0 and 100, like 19 or 5.5.', { field: 'rate' }); return c.redirect('/admin/settings/taxes', 303); }
  await c.env.DB
    .prepare('INSERT INTO tax_rates (country, rate_bps, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(country) DO UPDATE SET rate_bps = ?2, updated_at = ?3')
    .bind(code, bps, now()).run();
  flash(c, 'ok', `${countryName(code) ?? code}: ${formatRate(bps)} VAT saved.`);
  return c.redirect('/admin/settings/taxes', 303);
});

r.post('/new', async (c) => {
  const f = await c.req.parseBody();
  const code = countryCode(String(f.country ?? ''));
  const bps = bpsOf(String(f.rate ?? ''));
  if (!code) { flash(c, 'err', 'Pick a country.'); return c.redirect('/admin/settings/taxes', 303); }
  if (bps == null) { flash(c, 'err', 'Enter a rate between 0 and 100, like 19 or 5.5.', { field: 'rate' }); return c.redirect('/admin/settings/taxes', 303); }
  const existing = await c.env.DB.prepare('SELECT rate_bps FROM tax_rates WHERE country = ?1').bind(code).first<{ rate_bps: number }>();
  if (existing) {
    flash(c, 'err', `${countryName(code) ?? code} already has a ${formatRate(existing.rate_bps)} rate. Save its row to change it.`);
    return c.redirect('/admin/settings/taxes', 303);
  }
  await c.env.DB
    .prepare('INSERT INTO tax_rates (country, rate_bps, updated_at) VALUES (?1, ?2, ?3)')
    .bind(code, bps, now()).run();
  flash(c, 'ok', `${countryName(code) ?? code}: ${formatRate(bps)} VAT saved.`);
  return c.redirect('/admin/settings/taxes', 303);
});

export default r;

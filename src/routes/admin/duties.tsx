// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { CURRENCY } from '../../core/catalog';
import { COUNTRIES, countryName } from '../../core/countries';
import { deleteDutyRule, dutyOf, hsRatesText, loadDutyRules, parseHsRates, saveDutyRule, type DutyRule } from '../../core/duties';
import { formatRate } from '../../core/vat';
import { centsToInput, money, parseMoney, str } from '../../lib/util';
import { Annotated, Icon, PageHeader } from '../../views/ui';
import { logActivity, render } from './common';

/** Settings → Taxes and duties → Import duties (core/duties.ts, docs/duties.md). The owner's: it changes what buyers pay. */
const r = new Hono<AppEnv>();
export const DUTIES = '/admin/settings/taxes/duties';

type Form = { country: string; mode: string; duty: string; dutyFrom: string; onShipping: boolean; tax: string; taxFrom: string; hs: string };
const blank: Form = { country: '', mode: 'collect', duty: '', dutyFrom: '', onShipping: false, tax: '', taxFrom: '', hs: '' };
const pct = (bps: number) => (bps ? String(bps / 100) : '');
const toForm = (x: DutyRule): Form => ({ country: x.country, mode: x.mode, duty: pct(x.dutyBps), dutyFrom: x.dutyFromCents ? centsToInput(x.dutyFromCents) : '', onShipping: x.onShipping, tax: pct(x.taxBps), taxFrom: x.taxFromCents ? centsToInput(x.taxFromCents) : '', hs: hsRatesText(x.hs) });

const bpsOf = (v: string, max: number): number | null => {
  const n = v === '' ? 0 : /^\d{1,3}([.,]\d{1,2})?$/.test(v) ? Math.round(Number(v.replace(',', '.')) * 100) : NaN;
  return n >= 0 && n <= max ? n : null;
};

async function readForm(c: Context<AppEnv>, country: string | null): Promise<{ f: Form; v: DutyRule | string }> {
  const b = await c.req.parseBody();
  const f: Form = { country: country ?? str(b.country, 2), mode: str(b.mode, 10), duty: str(b.duty, 10), dutyFrom: str(b.duty_from, 20), onShipping: !!b.on_shipping, tax: str(b.tax, 10), taxFrom: str(b.tax_from, 20), hs: String(b.hs ?? '').slice(0, 8000) };
  const dutyBps = bpsOf(f.duty, 30_000), taxBps = bpsOf(f.tax, 10_000), dutyFrom = f.dutyFrom ? parseMoney(f.dutyFrom) : 0, taxFrom = f.taxFrom ? parseMoney(f.taxFrom) : 0, hs = parseHsRates(f.hs);
  const wrong = !COUNTRIES.some((x) => x.code === f.country) ? 'Pick a country.'
    : f.mode !== 'collect' && f.mode !== 'notice' ? 'Pick who pays the duties and taxes.'
      : dutyBps === null || taxBps === null ? 'Enter percentages like 20 or 2.5: duty up to 300, import tax up to 100.'
        : dutyFrom === null || taxFrom === null ? 'Enter the thresholds as amounts, e.g. 135, or leave them empty.'
          : typeof hs === 'string' ? hs
            : f.mode === 'collect' && !dutyBps && !taxBps && !hs.some(([, n]) => n > 0) ? 'Enter a percentage to collect, or let the buyer pay on delivery.' : '';
  return { f, v: wrong || { country: f.country, mode: f.mode as DutyRule['mode'], dutyBps: dutyBps!, dutyFromCents: dutyFrom!, onShipping: f.onShipping, taxBps: taxBps!, taxFromCents: taxFrom!, hs: hs as DutyRule['hs'] } };
}

const above = (cents: number) => (cents ? ` above ${money(cents)}` : '');
const summary = (x: DutyRule) => (x.mode === 'notice' ? 'The buyer pays on delivery' : [
  x.dutyBps || x.hs.length ? `Duty ${formatRate(x.dutyBps)}${above(x.dutyFromCents)}${x.hs.length ? `, ${x.hs.length} HS code${x.hs.length === 1 ? '' : 's'} apart` : ''}` : '',
  x.taxBps ? `Import tax ${formatRate(x.taxBps)}${above(x.taxFromCents)}` : '',
].filter(Boolean).join(' · '));

/** On Settings → Taxes and duties. */
export const DutiesCard = ({ rules }: { rules: DutyRule[] }) => (
  <Annotated id="tax-duties" title="Import duties" about="For countries that charge duties and taxes on parcels from abroad: collect them at checkout, or tell buyers that they pay on delivery.">
    <div class="card card-flush">
      {rules.length ? (
        <table class="tbl">
          <thead><tr><th>Country</th><th>What happens</th></tr></thead>
          <tbody>{rules.map((x) => <tr class="click" data-href={`${DUTIES}/${x.country}`}><td><a class="strong" href={`${DUTIES}/${x.country}`}>{countryName(x.country)}</a></td><td class="muted">{summary(x)}</td></tr>)}</tbody>
        </table>
      ) : <div class="empty" style="padding:20px 16px"><b>No countries yet</b>Checkout says nothing about import duties.</div>}
      <div class="card-f"><a class="btn" href={`${DUTIES}/new`}><Icon name="plus" />Add country</a></div>
    </div>
  </Annotated>
);

const Page = (c: Context<AppEnv>, f: Form, rules: DutyRule[], known: string | null, error?: string) => {
  const v = rules.find((x) => x.country === known);
  // What an order of 200 with 20 shipping would pay, by the saved rule.
  const eg = v?.mode === 'collect' ? dutyOf({ ...v, rates: { x: v.dutyBps } }, { lines: [{ slug: 'x', cents: 20_000 }], shippingCents: 2_000 }) : null;
  return render(c, known ? countryName(known) : 'Add country', 'settings', (
    <div class="page-narrow">
      <PageHeader title={known ? `Import duties: ${countryName(known)}` : 'Import duties: add country'} back="/admin/settings/taxes#tax-duties" />
      {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
      <form method="post" action={`${DUTIES}/${known ?? 'new'}`}>
        <div class="card">
          {known ? null : <div class="field"><label for="d-country">Country</label><select id="d-country" name="country" required><option value="">Pick a country</option>{COUNTRIES.filter((x) => !rules.some((y) => y.country === x.code)).map((x) => <option value={x.code} selected={x.code === f.country}>{x.name}</option>)}</select></div>}
          <fieldset class="choice-list">
            <legend class="sr-only">Who pays the duties and taxes</legend>
            <label class="choice"><input type="radio" name="mode" value="collect" checked={f.mode !== 'notice'} /><span><span class="fw-6">Collect them at checkout</span><span class="hint">They are on the order as a line of their own. You pay them to the carrier: make the label with “You pay” (DDP).</span></span></label>
            <label class="choice"><input type="radio" name="mode" value="notice" checked={f.mode === 'notice'} /><span><span class="fw-6">The buyer pays on delivery</span><span class="hint">Checkout, the order page and the emails say that they are not included. The rates below are not used.</span></span></label>
          </fieldset>
        </div>
        <div class="card">
          <h2 class="mb-12">Rates</h2>
          <div class="row">
            <div class="field"><label for="d-duty">Duty (%)</label><input id="d-duty" type="text" inputmode="decimal" name="duty" value={f.duty} placeholder="0" /><span class="hint">Of the goods after discounts, without your VAT.</span></div>
            <div class="field"><label for="d-duty-from">Only when the goods are above ({CURRENCY})</label><input id="d-duty-from" type="text" inputmode="decimal" name="duty_from" value={f.dutyFrom} placeholder="Always" /></div>
          </div>
          <label class="check"><input type="checkbox" name="on_shipping" value="1" checked={f.onShipping} /> Duty is also due on the shipping price</label>
          <div class="row mt-12">
            <div class="field"><label for="d-tax">Import tax, such as import VAT (%)</label><input id="d-tax" type="text" inputmode="decimal" name="tax" value={f.tax} placeholder="0" /><span class="hint">Of goods, shipping and duty together.</span></div>
            <div class="field"><label for="d-tax-from">Only when the goods are above ({CURRENCY})</label><input id="d-tax-from" type="text" inputmode="decimal" name="tax_from" value={f.taxFrom} placeholder="Always" /></div>
          </div>
          <div class="field"><label for="d-hs">Goods with a duty of their own</label><textarea id="d-hs" name="hs" rows={4} class="mono" placeholder={'7114 2.5\n7118 0'}>{f.hs}</textarea><span class="hint">One HS code and percentage per line. A shorter code covers all that begin with it; the longest match counts. A product’s HS code is on its page, under Customs.</span></div>
          {eg ? <p class="hint">Saved now: an order of {money(20_000)} with {money(2_000)} shipping pays {money(eg.dutyCents)} duty and {money(eg.taxCents)} import tax.</p> : null}
        </div>
        <p class="hint">Bitpify works them out from what you enter. The amount customs asks for can differ, and you pay the difference. Look the rates up in the country’s customs tariff, or ask your carrier.</p>
        <div class="save-bar"><a class="btn" href="/admin/settings/taxes#tax-duties">Cancel</a><button class="btn btn-primary" type="submit">Save</button></div>
      </form>
      {known ? <form method="post" action={`${DUTIES}/${known}/delete`} data-confirm={`Remove ${countryName(known)}? Checkout then says nothing about import duties there.`}><button class="btn btn-critical" type="submit">Remove country</button></form> : null}
    </div>
  ));
};

r.get('/new', async (c) => Page(c, blank, await loadDutyRules(c.env.DB), null));
r.post('/new', async (c) => {
  const rules = await loadDutyRules(c.env.DB), { f, v } = await readForm(c, null);
  const wrong = typeof v === 'string' ? v : rules.some((x) => x.country === v.country) ? 'That country is there already.' : '';
  if (wrong || typeof v === 'string') return Page(c, f, rules, null, wrong);
  await saveDutyRule(c.env.DB, v);
  await logActivity(c, `import duties set: ${v.country}, ${summary(v)}`);
  flash(c, 'ok', `Saved. New orders to ${countryName(v.country)} use it.`);
  return c.redirect(`${DUTIES}/${v.country}`, 303);
});

const known = async (c: Context<AppEnv>) => { const rules = await loadDutyRules(c.env.DB); return { rules, rule: rules.find((x) => x.country === c.req.param('country')) }; };
r.get('/:country', async (c) => { const { rules, rule } = await known(c); return rule ? Page(c, toForm(rule), rules, rule.country) : c.notFound(); });
r.post('/:country', async (c) => {
  const { rules, rule } = await known(c);
  if (!rule) return c.notFound();
  const { f, v } = await readForm(c, rule.country);
  if (typeof v === 'string') return Page(c, f, rules, rule.country, v);
  await saveDutyRule(c.env.DB, v);
  await logActivity(c, `import duties set: ${v.country}, ${summary(v)}`);
  flash(c, 'ok', 'Saved. Orders already placed keep what they had.');
  return c.redirect(`${DUTIES}/${v.country}`, 303);
});
r.post('/:country/delete', async (c) => {
  const { rule } = await known(c);
  if (!rule) return c.notFound();
  await deleteDutyRule(c.env.DB, rule.country);
  await logActivity(c, `import duties removed: ${rule.country}`);
  flash(c, 'ok', `${countryName(rule.country)} removed.`);
  return c.redirect('/admin/settings/taxes#tax-duties', 303);
});

export default r;

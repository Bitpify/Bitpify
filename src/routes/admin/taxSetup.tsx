// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/** Settings → Taxes: business buyers (reverse charge) and tax classes. The tax class of a product: its own card. */
import { Hono } from 'hono';
import type { AppEnv, Settings } from '../../types';
import { flash } from '../../lib/auth';
import { randomToken } from '../../lib/crypto';
import { saveSettings } from '../../lib/settings';
import { now, str } from '../../lib/util';
import { askVies } from '../../lib/vies';
import { COUNTRIES, countryCode, countryName } from '../../core/countries';
import { cleanVatNumber, parseEuVat } from '../../core/euVat';
import { loadTaxClasses, type TaxClass } from '../../core/orderTax';
import { formatRate, type TaxRate } from '../../core/vat';
import { Annotated } from '../../views/ui';
import { logActivity } from './common';

const HOME = '/admin/settings/taxes';
export const MAX_TAX_CLASSES = 10;
const pct = (bps: number) => formatRate(bps).replace('%', '');
/** "19" or "5,5" → 1900 / 550; null for anything a rate cannot be. */
const bpsOf = (v: unknown): number | null => {
  const s = String(v ?? '').trim().replace(',', '.');
  const n = Number(s);
  return s === '' || !Number.isFinite(n) || n < 0 || n > 100 ? null : Math.round(n * 100);
};

export const BusinessCard = ({ s }: { s: Settings }) => {
  const own = parseEuVat(s.tax_vat_number);
  return (
    <Annotated id="tax-business" title="Business buyers" about="Reverse charge for companies in other EU countries. Off by default.">
      <form class="card" method="post" action={`${HOME}/business`}>
        <label class="check"><input type="checkbox" name="business" value="1" checked={!!s.tax_business} /> Offer “Buying for a business” at checkout</label>
        <p class="hint">Adds a company name and a VAT number to checkout. Both are stored encrypted with the buyer’s details and printed on the invoice.</p>
        <div class="field"><label for="tax-vat">Your own VAT number</label>
          <input id="tax-vat" type="text" name="vat_number" value={s.tax_vat_number} maxlength={40} placeholder="DE123456789" autocomplete="off" />
          <span class="hint">With its country letters (Greece: EL). {own ? `Your shop’s country for VAT: ${countryName(own.country)}. ` : ''}Without it no order is sold under reverse charge.</span></div>
        <p class="hint">An order is sold without VAT only when all of this is true: you have a VAT number, it is delivered to another EU country, the buyer’s VAT number is from that country, the buyer does not collect the order in person, and the EU’s VIES service confirms the number at that moment. In every other case, also when VIES does not answer, VAT is charged as usual and the buyer is told. Northern Ireland numbers (XI) are not supported.</p>
        <p class="hint"><b>Not tax advice.</b> Check with your accountant that these rules, your rates and the invoice wording fit your business.</p>
        <div class="card-f"><button class="btn" type="submit">Save</button></div>
      </form>
    </Annotated>
  );
};

export const ClassesCard = ({ classes, rates, used }: { classes: TaxClass[]; rates: TaxRate[]; used: Record<string, number> }) => (
  <Annotated id="tax-classes" title="Tax classes" about="Reduced or zero rates for some products. A product without a class has its country’s standard rate.">
    {classes.map((k) => {
      const mine = Object.entries(k.rates).sort((a, b) => countryName(a[0]).localeCompare(countryName(b[0])));
      const left = rates.filter((x) => !(x.country in k.rates));
      return (
        <div class="card">
          <div class="card-h"><h2>{k.name}</h2><span class="muted">{used[k.id] ?? 0} product{used[k.id] === 1 ? '' : 's'}</span></div>
          <p class="muted mt-0">{k.fallbackBps === null ? 'In countries not listed here: the standard rate.' : `In countries not listed here: ${formatRate(k.fallbackBps)}.`} Countries without a standard rate above are not taxed.</p>
          {mine.map(([code, bps]) => (
            <form method="post" action={`${HOME}/classes/${k.id}/rate`} class="hstack mb-8">
              <input type="hidden" name="country" value={code} />
              <span class="flex-1">{countryName(code)}</span>
              <input style="width:80px" type="text" inputmode="decimal" name="rate" value={pct(bps)} aria-label={`${k.name}: VAT percent for ${countryName(code)}`} /><span class="muted">%</span>
              <button class="btn" type="submit">Save</button><button class="btn btn-plain" type="submit" name="remove" value="1">Remove</button>
            </form>
          ))}
          {left.length ? (
            <form method="post" action={`${HOME}/classes/${k.id}/rate`} class="tax-add">
              <div class="field"><label for={`tc-c-${k.id}`}>Country</label><select id={`tc-c-${k.id}`} name="country">{left.map((x) => <option value={x.country}>{countryName(x.country)}</option>)}</select></div>
              <div class="field"><label for={`tc-r-${k.id}`}>Rate (%)</label><input id={`tc-r-${k.id}`} style="width:96px" type="text" inputmode="decimal" name="rate" placeholder="7" /></div>
              <button class="btn" type="submit">Add rate</button>
            </form>
          ) : rates.length ? null : <p class="hint">Add standard rates above first.</p>}
          <form method="post" action={`${HOME}/classes/${k.id}/delete`} class="mt-8" data-confirm={`Delete the tax class “${k.name}”? Orders already placed keep their VAT.`}><button class="btn btn-plain" type="submit" disabled={!!used[k.id]} title={used[k.id] ? 'Products still use it' : undefined}>Delete class</button></form>
        </div>
      );
    })}
    {classes.length < MAX_TAX_CLASSES ? (
      <form class="card" method="post" action={`${HOME}/classes`}>
        <div class="row">
          <div class="field"><label for="tc-name">New tax class</label><input id="tc-name" type="text" name="name" maxlength={60} placeholder="Reduced" required /></div>
          <div class="field"><label for="tc-fallback">Rate in all other countries (%)</label><input id="tc-fallback" type="text" inputmode="decimal" name="fallback" placeholder="Standard rate" /><span class="hint">Leave empty for the standard rate. For a zero-rated class enter 0.</span></div>
        </div>
        <div class="card-f"><button class="btn" type="submit">Add class</button></div>
      </form>
    ) : null}
    <p class="hint">Give a product its class on its own page. An order with several rates shows each on the receipt. Shipping is split over the rates in proportion to what the goods at each rate cost; ask your accountant whether that is right in your countries.</p>
  </Annotated>
);

export const classUse = async (db: D1Database): Promise<Record<string, number>> => Object.fromEntries(
  (await db.prepare('SELECT tax_class AS id, COUNT(*) AS n FROM products WHERE tax_class IS NOT NULL GROUP BY tax_class').all<{ id: string; n: number }>()).results.map((x) => [x.id, x.n]));

const r = new Hono<AppEnv>();

r.post('/business', async (c) => {
  const f = await c.req.parseBody();
  const typed = cleanVatNumber(f.vat_number);
  const own = parseEuVat(typed);
  if (typed && !own) { flash(c, 'err', 'That is not the format of an EU VAT number. Write it with its country letters, like DE123456789 (Greece: EL).', { field: 'vat_number' }); return c.redirect(HOME, 303); }
  await saveSettings(c.env.DB, { tax_business: f.business === '1' ? 1 : 0, tax_vat_number: own?.full ?? '' });
  await logActivity(c, `Business buyers at checkout ${f.business === '1' ? 'on' : 'off'}, shop VAT number ${own ? 'set' : 'not set'}`);
  // Only a warning: VIES can be down, and national registers are sometimes late.
  const own2 = own && own.full !== c.var.settings.tax_vat_number ? await askVies(own, own) : null;
  if (own2?.status === 'invalid') flash(c, 'err', `Saved, but VIES does not confirm ${own!.full}. Reverse charge needs a number that is registered for trade within the EU: check it with your tax office.`);
  else flash(c, 'ok', own2?.status === 'valid' ? 'Saved. VIES confirms your VAT number.' : 'Saved.');
  return c.redirect(HOME, 303);
});

r.post('/classes', async (c) => {
  const f = await c.req.parseBody();
  const name = str(f.name, 60).trim(), raw = String(f.fallback ?? '').trim();
  const fallback = bpsOf(raw);
  if (!name) { flash(c, 'err', 'Give the tax class a name, like Reduced.', { field: 'name' }); return c.redirect(HOME, 303); }
  if (raw && fallback === null) { flash(c, 'err', 'Enter a rate between 0 and 100, like 7 or 5.5, or leave it empty.', { field: 'fallback' }); return c.redirect(HOME, 303); }
  const res = await c.env.DB.prepare(
    `INSERT INTO tax_classes (id, name, fallback_bps, created_at) SELECT ?1, ?2, ?3, ?4
      WHERE (SELECT COUNT(*) FROM tax_classes) < ?5 AND NOT EXISTS (SELECT 1 FROM tax_classes WHERE name = ?2 COLLATE NOCASE)`,
  ).bind(randomToken(8), name, raw ? fallback : null, now(), MAX_TAX_CLASSES).run();
  if (res.meta.changes !== 1) flash(c, 'err', `There is already a class with that name, or you have ${MAX_TAX_CLASSES} classes.`);
  else { await logActivity(c, `Tax class added: ${name}`); flash(c, 'ok', `Tax class ${name} added. Set its rates, then give products this class on their pages.`); }
  return c.redirect(HOME, 303);
});

r.post('/classes/:id/rate', async (c) => {
  const f = await c.req.parseBody();
  const code = countryCode(String(f.country ?? ''));
  const k = (await loadTaxClasses(c.env.DB)).find((x) => x.id === c.req.param('id'));
  if (!k) return c.notFound();
  if (!code) { flash(c, 'err', 'Pick a country.'); return c.redirect(HOME, 303); }
  if (f.remove === '1') {
    await c.env.DB.prepare('DELETE FROM tax_class_rates WHERE class_id = ?1 AND country = ?2').bind(k.id, code).run();
    flash(c, 'ok', `${k.name}: ${countryName(code)} removed. New orders there use ${k.fallbackBps === null ? 'the standard rate' : formatRate(k.fallbackBps)}.`);
    return c.redirect(HOME, 303);
  }
  const bps = bpsOf(f.rate);
  if (bps === null) { flash(c, 'err', 'Enter a rate between 0 and 100, like 7 or 5.5.', { field: 'rate' }); return c.redirect(HOME, 303); }
  await c.env.DB.prepare('INSERT INTO tax_class_rates (class_id, country, rate_bps, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(class_id, country) DO UPDATE SET rate_bps = ?3, updated_at = ?4')
    .bind(k.id, code, bps, now()).run();
  await logActivity(c, `Tax class ${k.name}: ${code} ${formatRate(bps)}`);
  flash(c, 'ok', `${k.name}, ${countryName(code)}: ${formatRate(bps)} VAT saved. It applies to new orders.`);
  return c.redirect(HOME, 303);
});

r.post('/classes/:id/delete', async (c) => {
  const id = c.req.param('id');
  // In use: kept. A product whose class is gone has the standard rate, never none.
  const [res] = await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM tax_classes WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM products WHERE tax_class = ?1)').bind(id),
    c.env.DB.prepare('DELETE FROM tax_class_rates WHERE class_id = ?1 AND NOT EXISTS (SELECT 1 FROM tax_classes WHERE id = ?1)').bind(id),
  ]);
  flash(c, res.meta.changes ? 'ok' : 'err', res.meta.changes ? 'Tax class deleted.' : 'Products still use this class. Give them another one first.');
  return c.redirect(HOME, 303);
});

/** On the product page, once the shop has tax classes. Its own form, so a product save never touches it. */
export const TaxClassCard = ({ slug, classes, current }: { slug: string; classes: TaxClass[]; current: string | null }) => (classes.length ? (
  <form class="card" method="post" action={`/admin/products/${slug}/tax-class`} style="margin-top:16px">
    <h2 class="mb-8">Tax class</h2>
    <div class="field"><label for="p-tax-class">VAT rate of this product</label>
      <select id="p-tax-class" name="tax_class"><option value="">Standard</option>{classes.map((k) => <option value={k.id} selected={k.id === current}>{k.name}</option>)}</select>
      <span class="hint">Applies to all its variants and to new orders. The rates are in <a href={HOME}>Settings → Taxes</a>.</span></div>
    <button class="btn" type="submit">Save tax class</button>
  </form>
) : null);

export const productTaxClass = async (db: D1Database, slug: string): Promise<{ classes: TaxClass[]; current: string | null }> => {
  const classes = await loadTaxClasses(db);
  return { classes, current: classes.length ? (await db.prepare('SELECT tax_class FROM products WHERE slug = ?1').bind(slug).first<{ tax_class: string | null }>())?.tax_class ?? null : null };
};

/** '' is the standard rate. False when the class or the product does not exist. */
export async function setProductTaxClass(db: D1Database, slug: string, id: string): Promise<boolean> {
  const res = await db.prepare("UPDATE products SET tax_class = NULLIF(?2, ''), updated_at = ?3 WHERE slug = ?1 AND (?2 = '' OR EXISTS (SELECT 1 FROM tax_classes WHERE id = ?2))").bind(slug, id, now()).run();
  return res.meta.changes === 1;
}

export default r;

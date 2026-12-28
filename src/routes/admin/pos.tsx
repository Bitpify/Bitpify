// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/**
 * Point of sale: the till at /admin/pos (public/js/pos.js draws it) and its settings page. The work is in lib/pos.ts.
 *
 * Every path here needs the `pos` permission (lib/permissions.ts), which opens nothing else. A cashier sees the counter
 * sales of today and the open ones, without any customer details; everything else about an order is in Orders.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { raw } from 'hono/html';
import { collectionProducts, loadCollections } from '../../core/collections';
import { loadPolicies } from '../../core/content';
import { COUNTRIES, countryCode } from '../../core/countries';
import { orderDiscounts } from '../../core/discounts';
import { renderMarkdown } from '../../core/markdown';
import { paymentPolicy } from '../../core/paymentPolicy';
import { counterBlock, parseSale } from '../../core/pos';
import { MAX_CART_BYTES } from '../../core/addons';
import { tipSettings } from '../../core/pwyw';
import { t, withLang } from '../../i18n/index.ts';
import { addonLines, lineTotal } from '../../lib/addons';
import { addonDefs } from '../../views/addonForm';
import { flash, recordFailure, tooManyAttempts } from '../../lib/auth';
import { btcpayReady } from '../../lib/autoInvoice';
import { orderLang } from '../../lib/mail';
import { getLines, invoiceTotal, refreshFromBtcpay } from '../../lib/orders';
import { cancelSale, chargeSale, listSales, loadSale, payView, posOn, quoteSale, retrySale, saleView, sellingLocations, shopCountry, type Quote, type Refused } from '../../lib/pos';
import { exchangeOn, lookupExchange, MAX_EXCHANGE_DAYS } from '../../lib/posExchange';
import { canOpen } from '../../lib/permissions';
import { qrSvg } from '../../lib/qr';
import { saveSettings } from '../../lib/settings';
import { vatRows } from '../../lib/taxView';
import { readStockAt } from '../../core/bundles';
import { loadProducts, productImageUrl, readAllStock } from '../../lib/site';
import { fmtDate, money, str } from '../../lib/util';
import type { AppEnv, OrderLine, OrderView } from '../../types';
import { ADMIN_CSS_URL, POS_CSS_URL } from '../../views/assets';
import { BITPIFY_FAVICON } from '../../views/brand';
import { Banner, Icon, PageHeader } from '../../views/ui';
import { logActivity, render, who } from './common';

const r = new Hono<AppEnv>();

const seller = (c: Context<AppEnv>) => ({ id: c.var.admin!.id, name: who(c), orders: canOpen(c.var.admin!, '/admin/orders') });
const refused = (c: Context<AppEnv>, x: Refused) => c.json({ error: x.code, message: x.error, slug: x.slug }, x.status);

// Off: the till and everything behind it answers 404, for the owner too.
r.use('*', async (c, next) => {
  if (posOn(c.var.settings)) return next();
  if (c.req.method !== 'GET' || c.req.header('accept')?.includes('application/json')) return c.json({ error: 'off', message: 'Point of sale is turned off.' }, 404);
  c.status(404);
  return render(c, 'Point of sale', '', (
    <div class="page-narrow card empty"><b>Point of sale is turned off</b><span>The owner turns it on in Settings → Point of sale.</span><a href="/admin" style="display:block;margin-top:10px">Back to Home →</a></div>
  ));
});

r.get('/', async (c) => {
  const s = c.var.settings;
  const [locations, collections, products, stock] = await Promise.all([sellingLocations(c.env.DB), loadCollections(c.env.DB, { status: 'active' }), loadProducts(c.env.DB, { status: 'active' }), readAllStock(c.env.DB)]);
  const tips = tipSettings(s);
  const filled = collections.filter((x) => collectionProducts(x, products, stock).length);
  return c.html('<!DOCTYPE html>' + await (
    <html lang="en">
      <head>
        <meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" /><meta name="robots" content="noindex" />
        <title>{`Point of sale · ${s.store_name}`}</title>
        <link rel="stylesheet" href={ADMIN_CSS_URL} /><link rel="stylesheet" href={POS_CSS_URL} /><link rel="icon" href={BITPIFY_FAVICON} />
      </head>
      <body class="pos">
        <header class="pos-top">
          <a class="btn" href="/admin" aria-label="Close the till"><Icon name="back" /></a>
          <h1>{s.store_name}</h1>
          {locations.length ? <select data-location aria-label="Location you sell from">{locations.length > 1 ? <option value="">Pick a location</option> : null}{locations.map((l) => <option value={String(l.id)}>{l.name}</option>)}</select> : null}
          {exchangeOn(s) ? <button type="button" class="btn" data-open-exchange>Exchange</button> : null}
          <button type="button" class="btn" data-open-sales>Sales<span data-open-count></span></button>
        </header>
        {!btcpayReady(c.env) ? <p class="pos-note">No payment app is connected, so nothing can be charged. The owner connects one in Settings → Payments.</p> : null}
        {!shopCountry(s) && !locations.length ? <p class="pos-note">The shop’s country is not set, so nothing can be charged. The owner sets it in Settings → Point of sale.</p> : null}
        <div class="pos-msg" data-msg role="alert"></div>

        <main class="pos-main" data-view="sell">
          <section class="pos-pick" data-pick aria-label="Products">
            <form class="pos-tools" data-find>
              <input type="search" name="q" autocomplete="off" autocapitalize="off" spellcheck={false} enterkeyhint="done" placeholder="Search, or scan a barcode" aria-label="Search by name, or type or scan an SKU or barcode" />
              {filled.length ? <select name="collection" aria-label="Collection"><option value="">All products</option>{filled.map((x) => <option value={x.handle}>{x.title}</option>)}</select> : null}
            </form>
            <ul class="pos-grid" data-grid></ul>
            <p class="pos-empty" data-grid-empty role="status">Loading products…</p>
          </section>
          <section class="pos-cart" data-cart aria-label="This sale" hidden>
            <button type="button" class="btn btn-block pos-back mb-12" data-back>← Add more items</button>
            <h2>This sale</h2>
            <div class="pos-back-box" data-back-box hidden><div><b>Comes back</b> <span class="muted mono" data-back-order></span></div><ul class="pos-lines" data-back-lines></ul><div class="pos-acts-row"><button type="button" class="btn" data-back-edit>Change</button><button type="button" class="btn" data-back-drop>No exchange</button></div></div>
            <p class="pos-empty" data-cart-empty>Nothing here yet. Tap a product, or scan one.</p>
            <form data-charge-form hidden>
              <fieldset data-lock>
                <legend class="sr-only">Items and details</legend>
                <ul class="pos-lines" data-lines></ul>
                {tips.enabled ? (
                  <fieldset data-tip-box>
                    <legend class="lbl mb-8">Tip</legend>
                    <div class="pos-tips" data-tips>
                      <button type="button" class="btn" data-tip="" aria-pressed="true">None</button>
                      {tips.percents.map((x) => <button type="button" class="btn" data-tip={String(x)} aria-pressed="false">{x}%</button>)}
                      {tips.custom ? <input type="text" inputmode="decimal" data-tip-own placeholder="Other amount" aria-label="Another tip amount" maxlength={10} /> : null}
                    </div>
                  </fieldset>
                ) : null}
                <details class="pos-extra">
                  <summary>Discount code, receipt email, note</summary>
                  <div class="field"><label for="pos-code">Discount code</label><input id="pos-code" type="text" name="code" autocomplete="off" autocapitalize="characters" spellcheck={false} maxlength={40} aria-describedby="pos-code-msg" /><span class="field-error" id="pos-code-msg" data-code-msg role="status"></span></div>
                  <div class="field"><label for="pos-email">Email for the receipt (optional)</label><input id="pos-email" type="email" name="email" autocomplete="off" maxlength={254} aria-describedby="pos-email-hint" /><span class="hint" id="pos-email-hint">Ask the customer first. It is stored encrypted and used for the receipt.</span></div>
                  <div class="field"><label for="pos-note">Note on the order (optional)</label><input id="pos-note" type="text" name="note" autocomplete="off" maxlength={500} /></div>
                </details>
              </fieldset>
              <dl class="pos-sum" data-sum></dl>
              <button type="submit" class="btn btn-primary btn-lg btn-block" data-charge disabled>Charge</button>
              <button type="button" class="btn btn-plain btn-block mt-8" data-clear>Clear this sale</button>
            </form>
          </section>
        </main>
        <div class="pos-bar" data-bar hidden><button type="button" class="btn btn-primary btn-lg btn-block" data-show-cart></button></div>

        <main class="pos-pay" data-view="pay" hidden>
          <div class="pos-state" data-state role="status" aria-live="polite"><h2 data-state-title tabindex={-1}></h2><p data-state-text></p></div>
          <div data-pay>
            <img class="pos-qr" data-qr alt="" hidden />
            <div class="pos-btc" data-btc></div>
            <div class="pos-fiat" data-fiat></div>
            <p class="muted" data-left></p>
          </div>
          <p class="pos-note" data-offline hidden></p>
          <div class="pos-acts">
            <button type="button" class="btn btn-primary btn-lg" data-next>New sale</button>
            <button type="button" class="btn" data-qr-swap hidden></button>
            <button type="button" class="btn" data-retry hidden>Make a new code</button>
            <a class="btn" data-receipt target="_blank" rel="noopener" hidden>Print receipt</a>
            <button type="button" class="btn btn-critical" data-cancel hidden>Cancel sale</button>
          </div>
          <div class="pos-note is-back" data-back-note hidden></div>
          <p class="muted"><span class="mono" data-id></span></p>
          <ul class="pos-lines" data-sold></ul>
        </main>

        <main class="pos-pay" data-view="sales" hidden>
          <h2 class="mb-12" tabindex={-1} data-sales-title>Open sales and today’s sales</h2>
          <ul class="pos-sales" data-sales></ul>
          <p class="pos-empty" data-sales-empty role="status">Loading…</p>
          <button type="button" class="btn btn-primary btn-lg btn-block" data-next>Back to selling</button>
        </main>

        <dialog class="modal" data-variants aria-labelledby="pos-v-title"><div class="modal-card"><h2 id="pos-v-title" data-v-title></h2><div class="pos-variants" data-v-list></div><button type="button" class="btn btn-block" data-close>Close</button></div></dialog>
        <dialog class="modal" data-extras aria-labelledby="pos-x-title"><form class="modal-card" data-x-form><h2 id="pos-x-title" data-x-title></h2><div class="pos-extras" data-x-list></div><div class="pos-acts"><button type="submit" class="btn btn-primary">Add to the sale</button><button type="button" class="btn" data-close>Close</button></div></form></dialog>
        <dialog class="modal" data-ask aria-labelledby="pos-a-title"><div class="modal-card"><h2 id="pos-a-title">Cancel this sale?</h2><p class="mt-8">The items go back in stock and the code stops working. Tell the customer not to pay it.</p><div class="pos-acts"><button type="button" class="btn btn-danger" data-yes>Cancel sale</button><button type="button" class="btn" data-close>Keep it open</button></div></div></dialog>
        {exchangeOn(s) ? (
          <dialog class="modal" data-exchange aria-labelledby="pos-e-title"><div class="modal-card">
            <h2 id="pos-e-title">Exchange items</h2>
            <form data-e-find><div class="field"><label for="pos-e-id">Order number</label><input id="pos-e-id" name="order" type="text" required autocomplete="off" autocapitalize="off" spellcheck={false} maxlength={40} aria-describedby="pos-e-hint" /><span class="hint" id="pos-e-hint">Scan the code on the receipt, or type the number from the receipt or the order email.</span></div><button type="submit" class="btn btn-primary btn-block">Find the order</button></form>
            <p class="field-error" data-e-msg role="alert"></p>
            <form data-e-form hidden>
              <p class="muted" data-e-sold></p>
              <ul class="pos-lines" data-e-lines></ul>
              <div class="field"><label for="pos-e-why">Reason</label><select id="pos-e-why" name="reason"></select></div>
              <label class="check"><input type="checkbox" name="restock" checked /> The items can be sold again: put them back in stock</label>
              <div class="pos-acts"><button type="submit" class="btn btn-primary">Pick the new items</button></div>
            </form>
            <button type="button" class="btn btn-block" data-close>Close</button>
          </div></dialog>
        ) : null}
        <script src="/js/pos.js" defer></script>
      </body>
    </html>
  ).toString());
});

// ── Data for the page ────────────────────────────────────────────────────
r.get('/catalog.json', async (c) => {
  const db = c.env.DB;
  const [products, stock, collections, locations] = await Promise.all([loadProducts(db, { status: 'active' }), readAllStock(db), loadCollections(db, { status: 'active' }), sellingLocations(db)]);
  // With locations: what is there, at the one the till sells from. The only location needs no picking.
  const at = locations.length === 1 ? locations[0] : locations.find((l) => String(l.id) === c.req.query('location'));
  const here = at ? await readStockAt(db, at.id) : stock;
  const member = new Map<string, string[]>();
  for (const x of collections) for (const p of collectionProducts(x, products, stock)) member.set(p.slug, [...(member.get(p.slug) ?? []), x.handle]);
  return c.json({
    items: products.map((p) => {
      const why = counterBlock(p);
      const units = p.variants.length
        ? p.variants.map((v) => ({ key: v.key, title: v.title, price: money(v.priceCents), codes: [v.sku, v.barcode].filter(Boolean), left: Math.max(0, here[v.key] ?? 0) }))
        : [{ key: p.slug, title: '', price: money(p.priceCents), codes: [p.barcode].filter(Boolean), left: Math.max(0, here[p.slug] ?? 0) }];
      return {
        name: p.name, image: productImageUrl(p.image), collections: member.get(p.slug) ?? [], codes: p.variants.length && p.barcode ? [p.barcode] : [],
        price: `${p.minPriceCents !== p.maxPriceCents ? 'From ' : ''}${money(p.minPriceCents)}`, units: why ? units.map((u) => ({ ...u, price: '' })) : units, why, addons: why ? [] : addonDefs(p),
      };
    }),
  });
});

const quoteJson = (q: Quote) => ({
  due: q.dueCents, total: money(q.dueCents),
  lines: q.lines.map((l) => ({ slug: l.slug, name: l.name, qty: l.quantity, each: money(l.unitCents), total: money(l.lineCents) })),
  rows: [
    ...(q.discounts.length || q.tipCents || q.vatAdded || q.exchange ? [['Subtotal', money(q.subtotalCents)]] : []),
    ...q.discounts.map((d) => [d.title, `−${money(d.cents)}`]),
    ...(q.exchange ? [['Returned items', `−${money(q.exchange.creditCents)}`]] : []),
    ...(q.tipCents ? [['Tip', money(q.tipCents)]] : []),
    ...q.vat.map((v) => [v.label, money(v.cents)]),
  ],
  codeErrors: q.codeErrors,
  left: q.exchange?.refundCents ? money(q.exchange.refundCents) : null,
});

const body = async (c: Context<AppEnv>, charge: boolean) => {
  const text = await c.req.text();
  let v: unknown = null;
  try { if (text.length <= MAX_CART_BYTES) v = JSON.parse(text); } catch { /* refused below */ }
  return parseSale(v, charge);
};

r.post('/quote', async (c) => {
  const p = await body(c, false);
  if (!p.ok) return c.json({ error: 'invalid', message: p.error }, 400);
  if (p.sale.exchange && await guessing(c)) return c.json(PAUSE, 429);
  const q = await quoteSale(c.env, c.var.settings, p.sale, seller(c));
  if (!q.ok && q.code === 'exchange_unknown') await guessed(c);
  return q.ok ? c.json(quoteJson(q.quote)) : refused(c, q);
});

r.post('/charge', async (c) => {
  const p = await body(c, true);
  if (!p.ok) return c.json({ error: 'invalid', message: p.error }, 400);
  if (p.sale.exchange && await guessing(c)) return c.json(PAUSE, 429);
  const x = await chargeSale(c.env, c.var.settings, p.sale, seller(c));
  if (!x.ok && x.code === 'exchange_unknown') await guessed(c);
  return x.ok ? c.json({ sale: await saleView(c.env, x.order) }) : refused(c, x);
});

/** A cashier may mistype an order number, not try them out: 6 unknown ones in 15 minutes, then a pause. Staff who can open Orders see them anyway. */
const guessing = async (c: Context<AppEnv>) => !seller(c).orders && await tooManyAttempts(c, 'posorder', c.var.admin!.id);
const guessed = async (c: Context<AppEnv>) => { if (!seller(c).orders) await recordFailure(c, 'posorder', c.var.admin!.id); };
const PAUSE = { error: 'exchange', message: 'Too many unknown order numbers. Wait 15 minutes, or ask someone who can open Orders.' };

/** What of an order can come back in an exchange. Nothing about the buyer is in the answer. */
r.get('/exchange', async (c) => {
  if (await guessing(c)) return c.json(PAUSE, 429);
  const x = await lookupExchange(c.env.DB, c.var.settings, (c.req.query('order') ?? '').slice(0, 40), !!seller(c).orders);
  if (!x.ok && x.unknown) await guessed(c);
  return x.ok ? c.json(x) : c.json({ error: 'exchange', message: x.error }, 409);
});

r.get('/sales', async (c) => c.json({ sales: (await listSales(c.env, c.var.settings)).map((x) => ({ ...x, when: fmtDate(x.at) })) }));

const missing = (c: Context<AppEnv>) => c.json({ error: 'not_found', message: 'This sale is not one of today’s or the open ones. Older sales are in Orders.' }, 404);

r.get('/sales/:id', async (c) => {
  let o = await loadSale(c.env.DB, c.req.param('id'));
  if (!o) return missing(c);
  o = await refreshFromBtcpay(c.env, c.var.settings, o, 8_000);
  const pay = c.req.query('pay') === '1' ? await payView(c.env, o) : undefined;
  return c.json({ sale: await saleView(c.env, o), ...(pay ? { pay } : {}) });
});

r.post('/sales/:id/cancel', async (c) => {
  const o = await loadSale(c.env.DB, c.req.param('id'));
  if (!o) return missing(c);
  const x = await cancelSale(c.env, c.var.settings, o, seller(c));
  return x.ok ? c.json({ sale: await saleView(c.env, x.order) }) : refused(c, x);
});

r.post('/sales/:id/retry', async (c) => {
  const o = await loadSale(c.env.DB, c.req.param('id'));
  if (!o) return missing(c);
  const x = await retrySale(c.env, c.var.settings, o, seller(c));
  return x.ok ? c.json({ sale: await saleView(c.env, x.order) }) : refused(c, x);
});

// ── Receipt ──────────────────────────────────────────────────────────────
const RECEIPT_CSS = `
*{box-sizing:border-box}body{font:13px/1.45 -apple-system,"Segoe UI",Inter,Helvetica,Arial,sans-serif;color:#111;margin:0;background:#f4f4f5}
.r{background:#fff;width:100%;max-width:80mm;margin:16px auto;padding:6mm 5mm}h1{font-size:17px;margin:0;text-align:center}.c{text-align:center;color:#444}.c p{margin:4px 0}
table{width:100%;border-collapse:collapse;margin:10px 0}td{padding:3px 0;vertical-align:top;overflow-wrap:anywhere}.n{text-align:right;white-space:nowrap;padding-left:8px}
.q svg{display:block;width:26mm;height:auto;margin:8px auto 0}
.t td{border-top:1px solid #111;font-weight:700;font-size:16px;padding-top:6px}.s{font-size:11px;overflow-wrap:anywhere}
.bar{display:flex;gap:8px;justify-content:center;margin:16px}.bar button{font:600 16px sans-serif;min-height:48px;padding:0 24px;border-radius:12px;border:0;background:#111;color:#fff}
@media print{body{background:#fff}.r{margin:0;max-width:none;padding:0}.bar{display:none}@page{margin:4mm}}`;

/** Buyer-facing, so in the shop's language (rendered inside withLang). */
export const Receipt = ({ o, lines, store, url, seller: from }: { o: OrderView; lines: OrderLine[]; store: string; url: string; seller: string }) => (
  <section class="r">
    <h1>{store}</h1>
    <div class="c">{from ? raw(from) : null}<p>{url}</p></div>
    <p class="c">{t('Order {id}', { id: o.id })}<br />{fmtDate(o.paid_at)}</p>
    <table><tbody>
      {lines.map((l) => <tr><td>{l.quantity} × {l.name}{addonLines(l).map((x) => <div class="s">{x}</div>)}</td><td class="n">{money(lineTotal(l))}</td></tr>)}
      {orderDiscounts(o).map((d) => <tr><td>{t('Discount')}{d.title ? ` (${d.title})` : ''}</td><td class="n">−{money(d.amountCents)}</td></tr>)}
      {o.tip_cents ? <tr><td>{t('Tip')}</td><td class="n">{money(o.tip_cents)}</td></tr> : null}
      {o.vat_mode === 'exclusive' ? vatRows(o).map((v) => <tr><td>{v.label}</td><td class="n">{money(v.cents)}</td></tr>) : null}
      <tr class="t"><td>{t('Total')}</td><td class="n">{money(invoiceTotal(o))}</td></tr>
      {o.vat_mode !== 'exclusive' ? vatRows(o).map((v) => <tr><td>{v.label}</td><td class="n">{money(v.cents)}</td></tr>) : null}
    </tbody></table>
    {invoiceTotal(o) > 0 ? <p class="c">{t('Paid in Bitcoin')}</p> : null}
    {o.btcpay_invoice_id ? <p class="c s">{o.btcpay_invoice_id}</p> : null}
    <p class="c">{t('Thank you')}</p>
    <div class="q">{raw(qrSvg(o.id, o.id))}</div>
  </section>
);

r.get('/sales/:id/receipt', async (c) => {
  const o = await loadSale(c.env.DB, c.req.param('id'));
  // Never a receipt for money that did not arrive.
  if (!o || (o.status !== 'paid' && o.status !== 'shipped')) return c.text('There is no receipt for this sale: it is not paid, or not one of today’s sales.', 404);
  const lines = await getLines(c.env.DB, o.id);
  const contact = (await loadPolicies(c.env.DB)).find((p) => p.kind === 'contact')?.body.trim() ?? '';
  const lang = orderLang(c.var.settings, o);
  const doc = await withLang(lang, async () => await (
    <Receipt o={o} lines={lines} store={c.var.settings.store_name} url={new URL(c.env.PUBLIC_URL || c.req.url).host} seller={contact ? renderMarkdown(contact) : ''} />
  ).toString());
  return c.html('<!DOCTYPE html>' + await (
    <html lang={lang}>
      <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="robots" content="noindex" /><title>{o.id}</title><link rel="icon" href={BITPIFY_FAVICON} /><style>{raw(RECEIPT_CSS)}</style></head>
      <body><div class="bar" lang="en"><button type="button" data-print>Print</button></div>{raw(doc)}<script src="/js/admin.js" defer></script></body>
    </html>
  ).toString());
});

export default r;

// ── Settings → Point of sale (owner) ─────────────────────────────────────
export const posSettings = new Hono<AppEnv>();

posSettings.get('/', async (c) => {
  const s = c.var.settings;
  const country = shopCountry(s);
  return render(c, 'Point of sale', 'settings', (
    <form class="page" method="post" action="/admin/settings/pos">
      <PageHeader title="Point of sale" back="/admin/settings">{posOn(s) ? <a class="btn" href="/admin/pos">Open the till</a> : null}</PageHeader>
      {!btcpayReady(c.env) ? <Banner tone="warn" title="Payments are not connected.">The till can’t charge until a payment app is connected in <a href="/admin/settings/checkout">Settings → Payments</a>.</Banner> : null}
      <section class="set-sec">
        <div class="set-about"><h2>Sell at a counter</h2><p>A full-screen till for a phone or tablet. Customers pay in Bitcoin by scanning a code, into the same wallet as your online store.</p></div>
        <div class="card">
          <label class="check mb-12"><input type="checkbox" name="pos_enabled" value="1" checked={posOn(s)} /> Turn on Point of sale</label>
          <p class="hint mt-0">Staff also need the <b>Point of sale</b> permission (Users and permissions). It lets them sell and see today’s counter sales, nothing else.</p>
          <div class="field"><label for="pos-country">Country of your counter</label>
            <select id="pos-country" name="pos_country"><option value="" selected={!country}>Pick a country</option>{COUNTRIES.map((x) => <option value={x.code} selected={x.code === country}>{x.name}</option>)}</select>
            <span class="hint">The goods change hands there, so its VAT rate applies to every counter sale (rates: Settings → Taxes). A stock location with a country of its own uses that one.</span></div>
          <div class="field"><label for="pos-exchange">Exchanges: days after the sale</label><input id="pos-exchange" type="number" name="pos_exchange_days" value={String(s.pos_exchange_days)} min="0" max={String(MAX_EXCHANGE_DAYS)} style="max-width:140px" />
            <span class="hint">Cashiers can take back items of an order, from the counter or the online store, and sell others for their value. 0: no exchanges at the till. Staff who can open Orders have no limit.</span></div>
          <p class="hint">The till shows “Paid” once your shop’s own payment terms say so: with {paymentPolicy.confirmationsBeforeShipment ? 'confirmations required, that usually takes 10 minutes or more' : 'no confirmations required, that is as soon as the payment is seen'} (<a href="/admin/settings/checkout">Settings → Payments</a>).</p>
        </div>
      </section>
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>
  ));
});

posSettings.post('/', async (c) => {
  const f = await c.req.parseBody();
  const on = f.pos_enabled === '1' ? 1 : 0;
  const country = countryCode(str(f.pos_country, 2));
  if (on && !country) {
    flash(c, 'err', 'Pick the country of your counter: it decides the VAT.', { field: 'pos_country' });
    return c.redirect('/admin/settings/pos', 303);
  }
  const days = f.pos_exchange_days === undefined ? c.var.settings.pos_exchange_days : Number(str(f.pos_exchange_days, 5) || '0');
  if (!Number.isInteger(days) || days < 0 || days > MAX_EXCHANGE_DAYS) {
    flash(c, 'err', `Exchanges: enter a number of days from 0 to ${MAX_EXCHANGE_DAYS}.`, { field: 'pos_exchange_days' });
    return c.redirect('/admin/settings/pos', 303);
  }
  const before = c.var.settings;
  await saveSettings(c.env.DB, { pos_enabled: on, pos_exchange_days: days, ...(country ? { pos_country: country } : {}) });
  if (before.pos_enabled !== on) await logActivity(c, `Point of sale: ${on ? 'on' : 'off'}`);
  if (before.pos_exchange_days !== days) await logActivity(c, days ? `Exchanges at the counter: up to ${days} days after the sale` : 'Exchanges at the counter: off');
  if (country && before.pos_country !== country) await logActivity(c, `Point of sale country: ${country}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect('/admin/settings/pos', 303);
});

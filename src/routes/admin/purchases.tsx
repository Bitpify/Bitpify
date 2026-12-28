// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { isShipDate } from '../../core/backorders';
import { CURRENCY, loadProducts, purchaseKeys, type Product } from '../../core/catalog';
import { loadLocations, type StockLocation } from '../../core/locations';
import { csvLine } from '../../core/productCsv';
import { landedCosts, poNumber, purchaseState } from '../../core/purchasing';
import { readAllStock } from '../../core/stock';
import { fxQuery, fxRate, refreshFx, type FxRow } from '../../lib/fx';
import { mailConfigured, purchaseOrderEmail, sendMail } from '../../lib/mail';
import {
  addLines, archiveSupplier, closePurchase, createPurchase, deleteDraft, deleteSupplier, getPurchase, getSupplier, incoming, lastBought, linesOf, listPurchases, listSuppliers,
  claimEmail, markOrdered, MAX_LINES, MAX_UNITS, receiptsOf, receive, releaseEmail, reopenPurchase, saveLines, savePurchase, saveSupplier,
  type LineEdit, type Purchase, type PurchaseDetails, type PurchaseLine, type Supplier, type SupplierInput,
} from '../../lib/purchases';
import { centsToInput, fmtDate, isEmail, money, parseMoney, str } from '../../lib/util';
import { BITPIFY_FAVICON } from '../../views/brand';
import { Icon, PageHeader } from '../../views/ui';
import { logActivity, PAGE_SIZE, pageNum, render, who } from './common';
import { PRINT_CSS } from './orderTools';

/** Products → Purchase orders (lib/purchases.ts, docs/purchasing.md). Needs the Products and the Cost per item permission. */
const r = new Hono<AppEnv>();
const BASE = '/admin/purchases';
const KEY = 'purchases';
const text = (v: unknown, n: number) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, n);
const CLOSED = 'This order is closed. Open it again to change it.';
const CURRENCIES: string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('currency') ?? [];
const knownCurrency = (x: string) => /^[A-Z]{3}$/.test(x) && (!CURRENCIES.length || CURRENCIES.includes(x));
const back = (c: Context<AppEnv>, to: string, tone: 'ok' | 'err', msg: string) => { flash(c, tone, msg); return c.redirect(to, 303); };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the shop can buy, or move between locations: things it keeps stock of. A bundle is made of its items; downloads and gift cards don't arrive. */
type Item = { slug: string; title: string; sku: string };
export const stockItems = (products: readonly Product[]): Item[] => products
  .filter((p) => p.status !== 'archived' && !p.bundle && p.kind === 'physical' && !p.giftCard)
  .flatMap((p) => purchaseKeys(p).map((slug) => { const v = p.variants.find((x) => x.key === slug); return { slug, title: v ? `${p.name} — ${v.title}` : p.name, sku: v?.sku ?? '' }; }));

/** What goods can be received for: also an item that was archived after it was ordered. */
const receivable = (products: readonly Product[]) => new Set(products.filter((p) => !p.bundle).flatMap(purchaseKeys));

/** Units of the store currency for 1 of `currency`, from the daily rates. */
async function dailyRate(c: Context<AppEnv>, currency: string): Promise<number | null> {
  if (currency === CURRENCY) return 1;
  await refreshFx(c.env.DB).catch(() => false);
  const day = fxRate((await fxQuery(c.env.DB).all<FxRow>()).results, currency);
  return day ? Number((1 / day.rate).toPrecision(6)) : null;
}

// ── Suppliers ───────────────────────────────────────────────────────────
r.get('/suppliers', async (c) => {
  const all = await listSuppliers(c.env.DB);
  return render(c, 'Suppliers', KEY, (
    <div class="page">
      <PageHeader title="Suppliers" back={BASE} sub="Who you buy from."><a class="btn btn-primary" href={`${BASE}/suppliers/new`}><Icon name="plus" />Add supplier</a></PageHeader>
      <div class="card card-flush">
        {all.length ? (
          <table class="tbl">
            <thead><tr><th>Name</th><th>Email</th><th>Currency</th><th class="num">Open orders</th><th class="num">All orders</th></tr></thead>
            <tbody>{all.map((s) => (
              <tr class="click" data-href={`${BASE}/suppliers/${s.id}`}>
                <td><a class="strong" href={`${BASE}/suppliers/${s.id}`}>{s.name}</a>{s.archived ? <> <span class="badge">Archived</span></> : null}{s.contact ? <div class="subtle fs-12">{s.contact}</div> : null}</td>
                <td class="muted">{s.email || '—'}</td><td>{s.currency}</td><td class="num">{s.open}</td><td class="num">{s.orders}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <div class="empty"><b>No suppliers yet</b>Add who you buy from, then write your first purchase order. <a href={`${BASE}/suppliers/new`}>Add supplier</a></div>}
      </div>
    </div>
  ));
});

const NO_SUPPLIER: SupplierInput = { name: '', contact: '', email: '', phone: '', address: '', note: '', currency: CURRENCY };
const SupplierPage = (c: Context<AppEnv>, v: SupplierInput, s: (Supplier & { orders?: number }) | null, error?: string) => render(c, s?.name ?? 'Add supplier', KEY, (
  <div class="page-narrow">
    <PageHeader title={s?.name ?? 'Add supplier'} back={`${BASE}/suppliers`}>{s && !s.archived ? <a class="btn" href={`${BASE}/new?supplier=${s.id}`}>Create purchase order</a> : null}</PageHeader>
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <form method="post" action={s ? `${BASE}/suppliers/${s.id}` : `${BASE}/suppliers/new`}>
      <div class="card">
        <div class="field"><label for="s-name">Name</label><input id="s-name" type="text" name="name" value={v.name} maxlength={120} required /></div>
        <div class="row">
          <div class="field"><label for="s-contact">Contact person</label><input id="s-contact" type="text" name="contact" value={v.contact} maxlength={120} /></div>
          <div class="field"><label for="s-phone">Phone</label><input id="s-phone" type="text" name="phone" value={v.phone} maxlength={40} /></div>
        </div>
        <div class="row">
          <div class="field"><label for="s-email">Email</label><input id="s-email" type="email" name="email" value={v.email} maxlength={254} /><span class="hint">Purchase orders can be sent to it.</span></div>
          <div class="field"><label for="s-currency">Currency you pay in</label><input id="s-currency" type="text" name="currency" value={v.currency} maxlength={3} required list="s-currencies" autocomplete="off" style="text-transform:uppercase" /><datalist id="s-currencies">{CURRENCIES.map((x) => <option value={x} />)}</datalist></div>
        </div>
        <div class="field"><label for="s-address">Address</label><textarea id="s-address" name="address" rows={3} maxlength={500}>{v.address}</textarea></div>
        <div class="field"><label for="s-note">Note</label><textarea id="s-note" name="note" rows={3} maxlength={2000} placeholder="Account number, terms, minimum order">{v.note}</textarea><span class="hint">Only staff see it.</span></div>
      </div>
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save supplier</button></div>
    </form>
    {s ? (
      <form class="card" method="post" action={`${BASE}/suppliers/${s.id}/${s.archived ? 'restore' : 'archive'}`} data-nosavebar>
        <h2 class="mb-8">{s.archived ? 'Archived' : 'Stop buying here'}</h2>
        <p class="muted mt-0">{s.archived ? 'It can’t be picked for new purchase orders.' : s.orders ? 'Its purchase orders stay. It can’t be picked for new ones.' : 'Nothing was ordered here, so it is deleted.'}</p>
        <button class="btn" type="submit">{s.archived ? 'Use again' : s.orders ? 'Archive supplier' : 'Delete supplier'}</button>
      </form>
    ) : null}
  </div>
));
async function readSupplier(c: Context<AppEnv>): Promise<{ v: SupplierInput; error?: string }> {
  const b = await c.req.parseBody(), one = (k: string, n: number) => str(b[k], n).replace(/\s+/g, ' ').trim();
  const v: SupplierInput = { name: one('name', 120), contact: one('contact', 120), email: one('email', 254), phone: one('phone', 40), address: text(b.address, 500), note: text(b.note, 2000), currency: one('currency', 3).toUpperCase() };
  return { v, error: !v.name ? 'Enter the supplier’s name.' : v.email && !isEmail(v.email) ? 'That is not an email address.' : !knownCurrency(v.currency) ? 'Enter a currency code, such as USD.' : undefined };
}
r.get('/suppliers/new', (c) => SupplierPage(c, NO_SUPPLIER, null));
r.post('/suppliers/new', async (c) => {
  const { v, error } = await readSupplier(c);
  if (error) return SupplierPage(c, v, null, error);
  const id = await saveSupplier(c.env.DB, null, v);
  if (!id) return SupplierPage(c, v, null, 'A shop can have up to 500 suppliers.');
  await logActivity(c, `supplier added: ${id}`);
  return back(c, `${BASE}/new?supplier=${id}`, 'ok', `${v.name} added. Now write the purchase order.`);
});
const supplierAt = async (c: Context<AppEnv>) => (await listSuppliers(c.env.DB)).find((s) => String(s.id) === c.req.param('id')) ?? null;
r.get('/suppliers/:id', async (c) => { const s = await supplierAt(c); return s ? SupplierPage(c, s, s) : c.notFound(); });
r.post('/suppliers/:id', async (c) => {
  const s = await supplierAt(c);
  if (!s) return c.notFound();
  const { v, error } = await readSupplier(c);
  if (error) return SupplierPage(c, v, s, error);
  await saveSupplier(c.env.DB, s.id, v);
  await logActivity(c, `supplier edited: ${s.id}`);
  return back(c, `${BASE}/suppliers/${s.id}`, 'ok', 'Saved.');
});
r.post('/suppliers/:id/:what{archive|restore}', async (c) => {
  const s = await supplierAt(c), archive = c.req.param('what') === 'archive';
  if (!s) return c.notFound();
  const deleted = archive && await deleteSupplier(c.env.DB, s.id);
  if (!deleted) await archiveSupplier(c.env.DB, s.id, archive);
  await logActivity(c, `supplier ${deleted ? 'deleted' : archive ? 'archived' : 'restored'}: ${s.id}`);
  return back(c, `${BASE}/suppliers`, 'ok', `${s.name} ${deleted ? 'deleted' : archive ? 'archived' : 'can be used again'}.`);
});

// ── The list ────────────────────────────────────────────────────────────
const TABS = [['', 'All'], ['draft', 'Drafts'], ['open', 'Ordered'], ['closed', 'Closed']] as const;
const State = ({ p, l }: { p: Purchase; l: { qty: number; received: number } }) => { const s = purchaseState(p.status, l); return <span class={`badge ${s.tone}`}>{s.text}</span>; };
const LATE = (p: Purchase) => p.status === 'ordered' && !!p.expected_on && p.expected_on < new Date().toISOString().slice(0, 10);

r.get('/', async (c) => {
  const tab = TABS.find(([k]) => k === c.req.query('tab'))?.[0] ?? '', supplier = Number(c.req.query('supplier')) || 0, page = pageNum(c);
  const [{ rows, more }, suppliers] = await Promise.all([listPurchases(c.env.DB, { status: tab || undefined, supplier }, page, PAGE_SIZE), listSuppliers(c.env.DB)]);
  const link = (o: { tab?: string; page?: number }) => `${BASE}?${new URLSearchParams({ ...((o.tab ?? tab) ? { tab: o.tab ?? tab } : {}), ...(supplier ? { supplier: String(supplier) } : {}), ...((o.page ?? 1) > 1 ? { page: String(o.page) } : {}) })}`;
  return render(c, 'Purchase orders', KEY, (
    <div class="page">
      <PageHeader title="Purchase orders" sub="What you ordered from suppliers, and what arrived.">
        <a class="btn" href={`${BASE}/suppliers`}>Suppliers</a>
        <a class="btn btn-primary" href={`${BASE}/new`}><Icon name="plus" />Create purchase order</a>
      </PageHeader>
      <div class="card card-flush">
        <div class="tabs">{TABS.map(([k, label]) => <a href={link({ tab: k })} class={k === tab ? 'on' : ''}>{label}</a>)}</div>
        {suppliers.length > 1 ? (
          <form method="get" action={BASE} class="hstack" style="padding:12px 16px" data-nosavebar>
            {tab ? <input type="hidden" name="tab" value={tab} /> : null}
            <label class="sr-only" for="f-supplier">Supplier</label>
            <select id="f-supplier" name="supplier" style="max-width:280px"><option value="">Every supplier</option>{suppliers.map((s) => <option value={String(s.id)} selected={s.id === supplier}>{s.name}</option>)}</select>
            <button class="btn" type="submit">Filter</button>
          </form>
        ) : null}
        {rows.length ? (
          <table class="tbl">
            <thead><tr><th>Order</th><th>Supplier</th><th>Status</th><th class="num">Received</th><th>Expected</th><th class="num">Goods</th></tr></thead>
            <tbody>{rows.map((p) => (
              <tr class="click" data-href={`${BASE}/${p.id}`}>
                <td class="nowrap"><a class="strong mono" href={`${BASE}/${p.id}`}>{poNumber(p.id)}</a><div class="subtle fs-12">{fmtDate(p.ordered_at ?? p.created_at, false)}</div></td>
                <td>{p.supplier}{p.reference ? <div class="subtle fs-12">{p.reference}</div> : null}</td>
                <td><State p={p} l={p} /></td>
                <td class="num">{p.received} of {p.qty}</td>
                <td class="nowrap">{p.expected_on ? fmtDate(Date.parse(`${p.expected_on}T12:00:00Z`), false) : '—'}{LATE(p) ? <> <span class="badge b-warn">Late</span></> : null}</td>
                <td class="num">{money(p.goods, p.currency)}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <div class="empty"><b>{tab || supplier ? 'None here' : 'No purchase orders yet'}</b>{tab || supplier ? 'Pick another tab or supplier.' : <>Write down what you order from a supplier. When it arrives, the stock and what each item cost you are updated. <a href={`${BASE}/new`}>Create purchase order</a></>}</div>}
      </div>
      {page > 1 || more ? <nav class="hstack mt-12" aria-label="Pages">{page > 1 ? <a class="btn btn-plain" href={link({ page: page - 1 })}>Previous</a> : null}{more ? <a class="btn btn-plain" href={link({ page: page + 1 })}>Next</a> : null}</nav> : null}
    </div>
  ));
});

r.get('/new', async (c) => {
  const [suppliers, locations] = await Promise.all([listSuppliers(c.env.DB), loadLocations(c.env.DB)]), active = suppliers.filter((s) => !s.archived);
  if (!active.length) return back(c, `${BASE}/suppliers/new`, 'ok', 'First, add the supplier you buy from.');
  const at = Number(c.req.query('supplier')) || 0;
  return render(c, 'Create purchase order', KEY, (
    <form class="page-narrow" method="post" action={`${BASE}/new`} data-nosavebar>
      <PageHeader title="Create purchase order" back={BASE} sub="Next, you pick the items. Nothing is sent yet." />
      <div class="card">
        <div class="field"><label for="p-supplier">Supplier</label><select id="p-supplier" name="supplier" required>{active.map((s) => <option value={String(s.id)} selected={s.id === at}>{s.name} · {s.currency}</option>)}</select><span class="hint"><a href={`${BASE}/suppliers/new`}>Add another supplier</a></span></div>
        <LocationField locations={locations} value={null} />
        <button class="btn btn-primary" type="submit">Create draft</button>
      </div>
    </form>
  ));
});
const LocationField = ({ locations, value }: { locations: readonly StockLocation[]; value: number | null }) => (locations.length
  ? <div class="field"><label for="p-location">Goods go to</label><select id="p-location" name="location">{locations.map((l) => <option value={String(l.id)} selected={l.id === value}>{l.name}{l.active ? '' : ' (inactive)'}</option>)}</select></div> : null);
const pickLocation = (locations: readonly StockLocation[], v: unknown) => locations.find((l) => String(l.id) === str(v, 10))?.id ?? locations[0]?.id ?? null;

r.post('/new', async (c) => {
  const b = await c.req.parseBody(), s = await getSupplier(c.env.DB, Number(str(b.supplier, 10)) || 0);
  if (!s || s.archived) return back(c, `${BASE}/new`, 'err', 'Pick a supplier.');
  const id = await createPurchase(c.env.DB, { supplierId: s.id, locationId: pickLocation(await loadLocations(c.env.DB), b.location), currency: s.currency, rate: await dailyRate(c, s.currency) });
  await logActivity(c, `purchase order created: ${poNumber(id)}`);
  return c.redirect(`${BASE}/${id}`, 303);
});

// ── One purchase order ──────────────────────────────────────────────────
const load = async (c: Context<AppEnv>) => { const id = Number(c.req.param('id')); return Number.isInteger(id) && id > 0 ? getPurchase(c.env.DB, id) : null; };
const rateText = (p: Purchase) => `1 ${p.currency} = ${p.rate} ${CURRENCY}`;

r.get('/:id{[0-9]+}', async (c) => {
  const p = await load(c), db = c.env.DB;
  if (!p) return c.notFound();
  const [lines, receipts, locations, products, supplier, stock] = await Promise.all([linesOf(db, p.id), receiptsOf(db, p.id), loadLocations(db), loadProducts(db), getSupplier(db, p.supplier_id), readAllStock(db)]);
  const open = p.status === 'draft' || p.status === 'ordered', on = new Set(lines.map((l) => l.slug)), all = stockItems(products), known = receivable(products);
  const landed = p.rate === null ? new Map<string, number | null>() : landedCosts(lines.map((l) => ({ slug: l.slug, qty: l.qty, unitCents: l.unit_cents })), { rate: p.rate, freightCents: p.freight_cents, otherCents: p.other_cents });
  const goods = lines.reduce((n, l) => n + l.qty * (l.unit_cents ?? 0), 0), sums = { qty: lines.reduce((n, l) => n + l.qty, 0), received: lines.reduce((n, l) => n + Math.min(l.received, l.qty), 0) };
  const foreign = p.currency !== CURRENCY, noRate = p.rate === null, left = all.filter((x) => !on.has(x.slug)), low = left.filter((x) => (stock[x.slug] ?? 0) <= c.var.settings.low_stock_threshold);
  const base = `${BASE}/${p.id}`, here = locations.find((l) => l.id === p.location_id);
  return render(c, poNumber(p.id), KEY, (
    <div class="page">
      <PageHeader title={poNumber(p.id)} back={BASE} sub={`${p.supplier}${p.ordered_at ? ` · ordered ${fmtDate(p.ordered_at, false)}` : ''}${p.emailed_at ? ` · emailed ${fmtDate(p.emailed_at)}` : ''}`}>
        {lines.length ? <a class="btn" href={`${base}/print`} target="_blank" rel="noopener">Print</a> : null}
        {lines.length ? <a class="btn" href={`${base}/items.csv`}>CSV</a> : null}
        {p.status === 'ordered' ? <a class="btn btn-primary" href={`${base}/receive`}>Receive goods</a> : null}
      </PageHeader>
      <div class="hstack mb-12"><State p={p} l={sums} />{LATE(p) ? <span class="badge b-warn">Late</span> : null}<span class="muted">{sums.received} of {plural(sums.qty, 'unit')} received</span></div>
      <div class="cols">
        <div>
          <div class="card card-flush">
            <div class="card-h" style="padding-bottom:10px"><h2>Items</h2><span class="muted">{lines.length || ''}</span></div>
            {lines.length ? (
              <form method="post" action={`${base}/lines`}>
                <table class="tbl po-items">
                  <thead><tr><th>Item</th><th style="width:100px">Quantity</th><th style="width:120px">Price ({p.currency})</th><th class="num">Cost to you</th><th class="num">Received</th></tr></thead>
                  <tbody>{lines.map((l) => { const cost = landed.get(l.slug) ?? null; return (
                    <tr>
                      <td><b>{l.title}</b>{known.has(l.slug) ? null : <div class="fs-12" style="color:var(--bad)">Not in the shop any more</div>}
                        {open ? <input type="text" name={`sku_${l.slug}`} value={l.supplier_sku} maxlength={60} placeholder="Supplier’s item number" aria-label={`Supplier’s item number, ${l.title}`} class="mt-8" style="max-width:220px" /> : l.supplier_sku ? <div class="subtle mono fs-12">{l.supplier_sku}</div> : null}</td>
                      <td>{open ? <input type="number" name={`qty_${l.slug}`} value={String(l.qty)} min={String(l.received)} max={String(MAX_UNITS)} aria-label={`Quantity, ${l.title}`} /> : l.qty}</td>
                      <td>{open ? <input type="text" inputmode="decimal" name={`unit_${l.slug}`} value={centsToInput(l.unit_cents)} placeholder="Not known" aria-label={`Price, ${l.title}`} /> : l.unit_cents === null ? '—' : money(l.unit_cents, p.currency)}</td>
                      <td class="num">{cost === null ? '—' : <>{money(cost)}<div class="subtle fs-12">{money(cost * l.qty)}</div></>}</td>
                      <td class="num">{l.received}</td>
                    </tr>
                  ); })}</tbody>
                </table>
                {open ? <div class="spread" style="padding:12px 16px"><span class="muted fs-13">Quantity 0 takes an item off.</span><button class="btn" type="submit">Save items</button></div> : null}
              </form>
            ) : <div class="empty"><b>No items yet</b>Pick what you want to order below.</div>}
          </div>
          {open && left.length && lines.length < MAX_LINES ? (
            <div class="card">
              <h2 class="mb-8">Add items</h2>
              <form method="post" action={`${base}/add`} data-nosavebar>
                <div class="field"><label for="a-items">Items</label><select id="a-items" name="items" multiple size={6} data-picker="products">{left.map((x) => <option value={x.slug}>{x.title}{x.sku ? ` (${x.sku})` : ''}</option>)}</select><span class="hint">With the quantity and price of your last order here, where there was one.</span></div>
                <div class="hstack"><button class="btn" type="submit">Add items</button>
                  {low.length ? <button class="btn btn-plain" type="submit" name="low" value="1">Add {plural(low.length, 'item')} low on stock</button> : null}</div>
              </form>
            </div>
          ) : null}
          {receipts.length ? (
            <div class="card">
              <h2 class="mb-8">What arrived</h2>
              {receipts.map((x) => (
                <div class="person-row"><b>{fmtDate(x.at)}</b><span class="muted"> · {x.by}</span>{x.note ? <div>{x.note}</div> : null}
                  <ul style="margin:6px 0 0;padding-left:18px">{x.lines.map((l) => <li>{l.qty} × {l.title}{l.cost_cents === null ? '' : ` at ${money(l.cost_cents)}`}</li>)}</ul></div>
              ))}
              <p class="hint" style="margin-bottom:0">Counted wrong? Correct the stock in <a href="/admin/stock">Inventory</a>, and the cost on the product.</p>
            </div>
          ) : null}
        </div>
        <div>
          {p.status === 'draft' && lines.length ? (
            <form class="card" method="post" action={`${base}/order`} data-nosavebar>
              <h2 class="mb-8">Place it</h2>
              <p class="muted mt-0">Order the goods your usual way, or email this order to the supplier. It then counts as incoming stock.</p>
              {noRate ? <p class="fs-13" style="color:var(--bad)">There is no daily rate for {p.currency}. Enter the exchange rate below first.</p> : null}
              {supplier?.email && mailConfigured(c.env) ? <label class="check mb-12"><input type="checkbox" name="email" value="1" /> Email it to {supplier.email}</label> : null}
              <button class="btn btn-primary" type="submit" disabled={noRate}>Mark as ordered</button>
            </form>
          ) : null}
          <div class="card">
            <h2 class="mb-8">Total</h2>
            <dl class="kv">
              <><dt>Goods</dt><dd class="num">{money(goods, p.currency)}</dd></>
              {p.freight_cents ? <><dt>Freight and fees</dt><dd class="num">{money(p.freight_cents, p.currency)}</dd></> : null}
              <><dt><b>To the supplier</b></dt><dd class="num"><b>{money(goods + p.freight_cents, p.currency)}</b></dd></>
              {p.other_cents ? <><dt>Customs and other costs</dt><dd class="num">{money(p.other_cents)}</dd></> : null}
              {(foreign || p.other_cents) && p.rate !== null ? <><dt>In your currency</dt><dd class="num">{money(Math.round((goods + p.freight_cents) * p.rate) + p.other_cents)}</dd></> : null}
            </dl>
          </div>
          <Details p={p} open={open} locations={locations} here={here} base={base} />
          {p.status === 'ordered' && !receipts.length && supplier?.email && mailConfigured(c.env) ? <form class="card" method="post" action={`${base}/email`} data-nosavebar><h2 class="mb-8">Send it again</h2><button class="btn" type="submit">Email it to {supplier.email}</button></form> : null}
          {p.status === 'draft' ? <form class="card" method="post" action={`${base}/delete`} data-confirm="Delete this draft? It can’t be brought back."><button class="btn btn-critical" type="submit">Delete draft</button></form> : null}
          {p.status === 'ordered' ? <form class="card" method="post" action={`${base}/close`} data-confirm={receipts.length ? 'Close this order? The units that are missing no longer count as incoming.' : 'Cancel this order? Tell the supplier too: nothing is sent to them.'}><h2 class="mb-8">{receipts.length ? 'The rest isn’t coming' : 'Not coming'}</h2><button class="btn" type="submit">{receipts.length ? 'Close order' : 'Cancel order'}</button></form> : null}
          {p.status === 'closed' || p.status === 'cancelled' ? <form class="card" method="post" action={`${base}/reopen`} data-nosavebar><h2 class="mb-8">Something else arrived?</h2><p class="muted mt-0">Open the order again to change it or to receive more.</p><button class="btn" type="submit">Open again</button></form> : null}
        </div>
      </div>
    </div>
  ));
});

const Details = ({ p, open, locations, here, base }: { p: Purchase; open: boolean; locations: readonly StockLocation[]; here?: StockLocation; base: string }) => (open ? (
  <form class="card" method="post" action={base}>
    <h2 class="mb-12">Details</h2>
    <LocationField locations={locations} value={p.location_id} />
    <div class="field"><label for="d-expected">Expected on</label><input id="d-expected" type="date" name="expected" value={p.expected_on ?? ''} /></div>
    {p.currency !== CURRENCY ? <div class="field"><label for="d-rate">Exchange rate</label><input id="d-rate" type="text" inputmode="decimal" name="rate" value={p.rate === null ? '' : String(p.rate)} required={p.status !== 'draft'} placeholder="0.92" /><span class="hint">{CURRENCY} for 1 {p.currency}. Use what your payment really cost.</span></div> : null}
    <div class="field"><label for="d-freight">Freight and fees ({p.currency})</label><input id="d-freight" type="text" inputmode="decimal" name="freight" value={p.freight_cents ? centsToInput(p.freight_cents) : ''} placeholder="0.00" /><span class="hint">On the supplier’s invoice.</span></div>
    <div class="field"><label for="d-other">Customs and other costs ({CURRENCY})</label><input id="d-other" type="text" inputmode="decimal" name="other" value={p.other_cents ? centsToInput(p.other_cents) : ''} placeholder="0.00" /><span class="hint">Leave out VAT that you get back. Enter both costs before you receive the goods: they are shared out over the items by value.</span></div>
    <div class="field"><label for="d-ref">Supplier’s reference</label><input id="d-ref" type="text" name="reference" value={p.reference} maxlength={80} /></div>
    <div class="field"><label for="d-track">Tracking</label><input id="d-track" type="text" name="tracking" value={p.tracking} maxlength={200} /></div>
    <div class="field"><label for="d-to">Deliver to</label><textarea id="d-to" name="deliver_to" rows={3} maxlength={500}>{p.deliver_to}</textarea><span class="hint">Printed on the order. The next one starts with it.</span></div>
    <div class="field"><label for="d-msg">Message to the supplier</label><textarea id="d-msg" name="message" rows={2} maxlength={2000}>{p.message}</textarea></div>
    <div class="field"><label for="d-note">Note</label><textarea id="d-note" name="note" rows={2} maxlength={2000}>{p.note}</textarea><span class="hint">Only staff see it.</span></div>
    <button class="btn" type="submit">Save details</button>
  </form>
) : (
  <div class="card"><h2 class="mb-8">Details</h2><dl class="kv">
    {here ? <><dt>Goods went to</dt><dd>{here.name}</dd></> : null}
    {p.currency !== CURRENCY ? <><dt>Exchange rate</dt><dd>{rateText(p)}</dd></> : null}
    {p.reference ? <><dt>Supplier’s reference</dt><dd>{p.reference}</dd></> : null}
    {p.tracking ? <><dt>Tracking</dt><dd>{p.tracking}</dd></> : null}
    <><dt>Closed</dt><dd>{fmtDate(p.closed_at, false)}</dd></>
  </dl>{p.note ? <p style="white-space:pre-wrap;margin-bottom:0">{p.note}</p> : null}</div>
));

r.post('/:id{[0-9]+}', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  const b = await c.req.parseBody(), to = `${BASE}/${p.id}`, fail = (m: string) => back(c, to, 'err', m);
  const amount = (k: string) => { const s = str(b[k], 20); return s === '' ? 0 : parseMoney(s); };
  const freight = amount('freight'), other = amount('other'), typedRate = str(b.rate, 20).replace(',', '.'), rate = p.currency === CURRENCY ? 1 : typedRate === '' && p.status === 'draft' ? null : Number(typedRate), expected = str(b.expected, 10);
  if (freight === null || other === null || freight > 1e10 || other > 1e10) return fail('Enter costs like 25.00, or leave them empty.');
  if (rate !== null && (!(rate > 0) || !(rate < 1e6))) return fail(`Enter how many ${CURRENCY} 1 ${p.currency} costs, such as 0.92.`);
  if (expected && !isShipDate(expected)) return fail('Pick a date from the calendar.');
  const d: PurchaseDetails = { location_id: pickLocation(await loadLocations(c.env.DB), b.location), rate, reference: str(b.reference, 80), deliver_to: text(b.deliver_to, 500), message: text(b.message, 2000), note: text(b.note, 2000), tracking: str(b.tracking, 200), expected_on: expected || null, freight_cents: freight, other_cents: other };
  if (!(await savePurchase(c.env.DB, p.id, d))) return fail(CLOSED);
  await logActivity(c, `purchase order edited: ${poNumber(p.id)}`);
  return back(c, to, 'ok', 'Saved.');
});

r.post('/:id{[0-9]+}/add', async (c) => {
  const p = await load(c), db = c.env.DB;
  if (!p) return c.notFound();
  const b = await c.req.parseBody({ all: true }), wanted = new Set((Array.isArray(b.items) ? b.items : b.items === undefined ? [] : [b.items]).map(String));
  const [products, before, stock, lines, coming] = await Promise.all([loadProducts(db), lastBought(db, p.supplier_id, p.currency), readAllStock(db), linesOf(db, p.id), incoming(db)]);
  const on = new Set(lines.map((l) => l.slug)), limit = c.var.settings.low_stock_threshold;
  const items = stockItems(products).filter((x) => !on.has(x.slug) && (b.low ? (stock[x.slug] ?? 0) <= limit : wanted.has(x.slug)));
  if (!items.length) return back(c, `${BASE}/${p.id}`, 'err', 'Pick at least one item.');
  if (p.status !== 'draft' && p.status !== 'ordered') return back(c, `${BASE}/${p.id}`, 'err', CLOSED);
  const added = await addLines(db, p.id, items.map((x) => {
    const old = before.get(x.slug);
    return { slug: x.slug, title: x.title, qty: old?.qty ?? Math.max(1, limit + 1 - (stock[x.slug] ?? 0) - (coming.get(x.slug) ?? 0)), unitCents: old?.unitCents ?? null, sku: old?.sku ?? '' };
  }));
  await logActivity(c, `purchase order items added: ${poNumber(p.id)} (${added})`);
  return back(c, `${BASE}/${p.id}`, added < items.length ? 'err' : 'ok', added < items.length ? `${plural(added, 'item')} added. An order holds up to ${MAX_LINES} different items.` : `${plural(added, 'item')} added. Check the quantities and prices.`);
});

r.post('/:id{[0-9]+}/lines', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  const b = await c.req.parseBody(), to = `${BASE}/${p.id}`, edits: LineEdit[] = [];
  for (const l of await linesOf(c.env.DB, p.id)) {
    if (b[`qty_${l.slug}`] === undefined) continue;
    const q = str(b[`qty_${l.slug}`], 7), qty = /^\d{1,6}$/.test(q) ? Number(q) : NaN, u = str(b[`unit_${l.slug}`], 20), unitCents = u === '' ? null : parseMoney(u);
    if (!(qty <= MAX_UNITS)) return back(c, to, 'err', `${l.title}: the quantity is a whole number up to ${MAX_UNITS}.`);
    if (qty < l.received) return back(c, to, 'err', `${l.title}: ${l.received} already arrived, so the quantity can’t be lower.`);
    if (u !== '' && (unitCents === null || unitCents > 1e9)) return back(c, to, 'err', `${l.title}: enter a price like 12.50, or leave it empty when you don’t know it.`);
    edits.push({ slug: l.slug, qty, unitCents, sku: str(b[`sku_${l.slug}`], 60) });
  }
  if (!(await saveLines(c.env.DB, p.id, edits))) return back(c, to, 'err', CLOSED);
  await logActivity(c, `purchase order items edited: ${poNumber(p.id)}`);
  return back(c, to, 'ok', 'Items saved.');
});

const rowsFor = (p: Purchase, lines: readonly PurchaseLine[]) => lines.map((l) => ({ title: l.title, sku: l.supplier_sku, qty: l.qty, unit: l.unit_cents === null ? '' : money(l.unit_cents, p.currency), total: l.unit_cents === null ? '' : money(l.unit_cents * l.qty, p.currency) }));
const totalFor = (p: Purchase, lines: readonly PurchaseLine[]) => (lines.some((l) => l.unit_cents === null) ? '' : money(lines.reduce((n, l) => n + l.qty * l.unit_cents!, 0) + p.freight_cents, p.currency));
const dayText = (day: string | null) => (day ? fmtDate(Date.parse(`${day}T12:00:00Z`), false) : '');

/** Emails it to the supplier. Returns what went wrong, or null. */
async function mailIt(c: Context<AppEnv>, p: Purchase): Promise<string | null> {
  const s = await getSupplier(c.env.DB, p.supplier_id), lines = await linesOf(c.env.DB, p.id);
  if (!s?.email) return 'The supplier has no email address.';
  const now = Date.now();
  if (!(await claimEmail(c.env.DB, p.id, now))) return 'it was sent a few minutes ago, or many orders were. Wait a little.';
  const res = await sendMail(c.env, { to: s.email, ...purchaseOrderEmail(c.var.settings, { number: poNumber(p.id), lines: rowsFor(p, lines), total: totalFor(p, lines), message: p.message, deliverTo: p.deliver_to, expected: dayText(p.expected_on), reference: p.reference }) });
  if (!res.ok) { await releaseEmail(c.env.DB, p.id, now, p.emailed_at); return res.error ?? 'It could not be sent.'; }
  return null;
}
r.post('/:id{[0-9]+}/order', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  const to = `${BASE}/${p.id}`, b = await c.req.parseBody();
  if (p.rate === null) return back(c, to, 'err', `Enter the exchange rate for ${p.currency} first.`);
  if (!(await markOrdered(c.env.DB, p.id))) return back(c, to, 'err', 'Only a draft with items can be marked as ordered.');
  await logActivity(c, `purchase order placed: ${poNumber(p.id)}`);
  const bad = b.email ? await mailIt(c, p) : null;
  return back(c, to, bad ? 'err' : 'ok', bad ? `Marked as ordered, but the email was not sent: ${bad}` : b.email ? 'Ordered, and emailed to the supplier.' : 'Marked as ordered.');
});
r.post('/:id{[0-9]+}/email', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  if (p.status !== 'ordered') return back(c, `${BASE}/${p.id}`, 'err', 'Only an order that waits for goods can be sent.');
  const bad = await mailIt(c, p);
  await logActivity(c, `purchase order emailed: ${poNumber(p.id)}`);
  return back(c, `${BASE}/${p.id}`, bad ? 'err' : 'ok', bad ? `The email was not sent: ${bad}` : 'Emailed to the supplier.');
});
r.post('/:id{[0-9]+}/close', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  const now = await closePurchase(c.env.DB, p.id);
  if (now) await logActivity(c, `purchase order ${now}: ${poNumber(p.id)}`);
  return back(c, `${BASE}/${p.id}`, now ? 'ok' : 'err', now === 'cancelled' ? 'Order cancelled.' : now ? 'Order closed.' : 'This order isn’t waiting for goods.');
});
r.post('/:id{[0-9]+}/reopen', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  const done = await reopenPurchase(c.env.DB, p.id);
  if (done) await logActivity(c, `purchase order opened again: ${poNumber(p.id)}`);
  return back(c, `${BASE}/${p.id}`, done ? 'ok' : 'err', done ? 'The order is open again.' : 'This order is open.');
});
r.post('/:id{[0-9]+}/delete', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  if (!(await deleteDraft(c.env.DB, p.id))) return back(c, `${BASE}/${p.id}`, 'err', 'Only a draft can be deleted.');
  await logActivity(c, `purchase order draft deleted: ${poNumber(p.id)}`);
  return back(c, BASE, 'ok', `${poNumber(p.id)} deleted.`);
});

// ── Receiving ───────────────────────────────────────────────────────────
r.get('/:id{[0-9]+}/receive', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  const base = `${BASE}/${p.id}`;
  if (p.status !== 'ordered') return back(c, base, 'err', 'This order isn’t waiting for goods.');
  const [lines, locations] = await Promise.all([linesOf(c.env.DB, p.id), loadLocations(c.env.DB)]);
  return render(c, `Receive ${poNumber(p.id)}`, KEY, (
    <form class="page" method="post" action={`${base}/receive`} data-nosavebar>
      <PageHeader title={`Receive ${poNumber(p.id)}`} back={base} sub="Enter what really arrived. It joins your stock, and what each item cost you is averaged with the units you hold." />
      <input type="hidden" name="token" value={crypto.randomUUID()} />
      {p.freight_cents || p.other_cents ? null : <p class="muted">Freight or customs to share out over the items? <a href={base}>Enter them on the order</a> first.</p>}
      <div class="card card-flush">
        <table class="tbl">
          <thead><tr><th>Item</th><th class="num">Ordered</th><th class="num">Received before</th><th style="width:140px">Arrived now</th></tr></thead>
          <tbody>{lines.map((l) => (
            <tr><td><b>{l.title}</b>{l.supplier_sku ? <div class="subtle mono fs-12">{l.supplier_sku}</div> : null}</td><td class="num">{l.qty}</td><td class="num">{l.received}</td>
              <td><input type="number" name={`got_${l.slug}`} value={String(Math.max(0, l.qty - l.received))} min="0" max={String(MAX_UNITS)} aria-label={`Arrived now, ${l.title}`} /></td></tr>
          ))}</tbody>
        </table>
      </div>
      <div class="card">
        <LocationField locations={locations} value={p.location_id} />
        <div class="field"><label for="g-note">Note</label><input id="g-note" type="text" name="note" maxlength={300} placeholder="Two pieces were damaged" /><span class="hint">Only count what you can sell. Orders waiting for these items get theirs first.</span></div>
        <button class="btn btn-primary" type="submit">Receive goods</button>
      </div>
    </form>
  ));
});
r.post('/:id{[0-9]+}/receive', async (c) => {
  const p = await load(c), db = c.env.DB;
  if (!p) return c.notFound();
  const b = await c.req.parseBody(), base = `${BASE}/${p.id}`, counts = new Map<string, number>(), token = str(b.token, 36);
  if (!/^[0-9a-f-]{36}$/.test(token)) return back(c, `${base}/receive`, 'err', 'Reload the page and try again.');
  for (const l of await linesOf(db, p.id)) {
    const s = str(b[`got_${l.slug}`], 7);
    if (s === '' || s === '0') continue;
    if (!/^\d{1,6}$/.test(s) || Number(s) > MAX_UNITS) return back(c, `${base}/receive`, 'err', `${l.title}: enter a whole number up to ${MAX_UNITS}.`);
    counts.set(l.slug, Number(s));
  }
  const locations = await loadLocations(db);
  const res = await receive(db, p, { token, counts, locationId: pickLocation(locations, b.location), by: who(c), note: str(b.note, 300), known: receivable(await loadProducts(db)) });
  if (!res.ok) return back(c, p.status === 'ordered' ? `${base}/receive` : base, 'err', res.error);
  await logActivity(c, `goods received: ${poNumber(p.id)}, ${plural(res.units, 'unit')}`);
  return back(c, base, 'ok', `${plural(res.units, 'unit')} received.${res.filled ? ` ${res.filled} set aside for waiting orders.` : ''}${res.closed ? ' Everything is here, so the order is closed.' : ''}`);
});

// ── On paper, and as a file ─────────────────────────────────────────────
r.get('/:id{[0-9]+}/print', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  const [lines, supplier] = await Promise.all([linesOf(c.env.DB, p.id), getSupplier(c.env.DB, p.supplier_id)]), s = c.var.settings, total = totalFor(p, lines);
  const html = '<!DOCTYPE html>' + await (
    <html lang="en">
      <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="robots" content="noindex" /><title>{`Purchase order ${poNumber(p.id)}`}</title><link rel="icon" href={BITPIFY_FAVICON} /><style>{raw(PRINT_CSS)}</style></head>
      <body>
        <div class="bar"><a href={`${BASE}/${p.id}`}>Back</a><button type="button" data-print>Print</button></div>
        <section class="doc">
          <div class="head"><div><h1>Purchase order</h1><div>{s.store_name}</div></div><div class="meta"><b class="mono">{poNumber(p.id)}</b><br />{fmtDate(p.ordered_at ?? p.created_at, false)}{p.reference ? <><br />Your reference: {p.reference}</> : null}{p.expected_on ? <><br />Expected by {dayText(p.expected_on)}</> : null}</div></div>
          <div class="cols">
            <div><h2>Supplier</h2><b>{p.supplier}</b>{supplier?.contact ? <div>{supplier.contact}</div> : null}<div style="white-space:pre-wrap">{supplier?.address}</div></div>
            <div><h2>Deliver to</h2><div style="white-space:pre-wrap">{p.deliver_to || s.store_name}</div><div>{s.contact_email}</div>{s.tax_vat_number ? <div>VAT number {s.tax_vat_number}</div> : null}</div>
          </div>
          <table>
            <thead><tr><th>Item</th><th>Item number</th><th class="num">Quantity</th><th class="num">Price</th><th class="num">Total</th></tr></thead>
            <tbody>{rowsFor(p, lines).map((l) => <tr><td>{l.title}</td><td class="mono">{l.sku}</td><td class="num">{l.qty}</td><td class="num">{l.unit}</td><td class="num">{l.total}</td></tr>)}</tbody>
          </table>
          {total ? <table class="totals"><tbody>{p.freight_cents ? <tr><td>Freight and fees</td><td class="num">{money(p.freight_cents, p.currency)}</td></tr> : null}<tr class="grand"><td>Total</td><td class="num">{total}</td></tr></tbody></table> : null}
          {p.message ? <div class="note">{p.message}</div> : null}
        </section>
        <script src="/js/admin.js" defer></script>
      </body>
    </html>
  ).toString();
  return c.html(html, 200, { 'cache-control': 'no-store' });
});
r.get('/:id{[0-9]+}/items.csv', async (c) => {
  const p = await load(c);
  if (!p) return c.notFound();
  const lines = await linesOf(c.env.DB, p.id);
  const body = [['item', 'handle', 'supplier_item_number', 'quantity', 'unit_price', 'currency', 'received'], ...lines.map((l) => [l.title, l.slug, l.supplier_sku, l.qty, l.unit_cents === null ? '' : (l.unit_cents / 100).toFixed(2), p.currency, l.received])].map((x) => csvLine(x)).join('\r\n');
  return c.body(`${body}\r\n`, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${poNumber(p.id)}.csv"`, 'cache-control': 'no-store' });
});

export default r;

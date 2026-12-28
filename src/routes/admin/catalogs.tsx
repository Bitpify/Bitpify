// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { CURRENCY, loadProducts, productImageUrl, type Product } from '../../core/catalog';
import type { CatalogItem } from '../../core/catalogView';
import { loadCollections } from '../../core/collections';
import { mostOf, settingError } from '../../core/quantityRules';
import { deleteCatalog, getCatalog, itemsOf, listCatalogs, saveCatalog, saveItems, targetSlugs, type Catalog } from '../../lib/catalogs';
import { centsToInput, money, parseMoney, str } from '../../lib/util';
import { formatBtc, parseBtc, satsToInput } from '../../lib/btcRate';
import { Icon, PageHeader } from '../../views/ui';
import { TargetPicker } from './discounts';
import { logActivity, render } from './common';

/** Discounts → Catalogs (lib/catalogs.ts): what the buyers of a company see and pay. Under the Discounts permission. */
const r = new Hono<AppEnv>();
const BASE = '/admin/catalogs';
/** Lines, not products: one product can have hundreds of variants. */
const PER_PAGE = 100;

type Form = Omit<Catalog, 'id' | 'percent' | 'minOrderCents'> & { percent: string; minOrder: string };
const blank: Form = { title: '', targets: { kind: 'all', ids: [] }, percent: '', minOrder: '', allowDiscounts: false };
const toForm = (c: Catalog): Form => ({ ...c, percent: c.percent ? String(c.percent) : '', minOrder: c.minOrderCents ? centsToInput(c.minOrderCents) : '' });

const options = async (c: Context<AppEnv>) => {
  const [products, cols] = await Promise.all([loadProducts(c.env.DB), loadCollections(c.env.DB)]);
  return { products: products.filter((p) => p.status !== 'archived').map((p) => ({ slug: p.slug, name: p.name })), collections: cols.map((x) => ({ handle: x.handle, title: x.title })) };
};
type Options = Awaited<ReturnType<typeof options>>;

const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => String(x)).filter(Boolean))].slice(0, 1000);

async function readForm(c: Context<AppEnv>, opts: Options): Promise<{ f: Form; v: Omit<Catalog, 'id'> | string }> {
  const b = await c.req.parseBody({ all: true });
  const one = (k: string, n = 200) => str(Array.isArray(b[k]) ? (b[k] as unknown[])[0] : b[k], n);
  const kind = one('target_kind', 20) === 'collections' ? 'collections' as const : one('target_kind', 20) === 'products' ? 'products' as const : 'all' as const;
  const known = new Set(kind === 'collections' ? opts.collections.map((x) => x.handle) : opts.products.map((x) => x.slug));
  const ids = kind === 'all' ? [] : list(kind === 'collections' ? b.target_cols : b.target_products).filter((x) => known.has(x));
  const f: Form = { title: one('title', 200).replace(/\s+/g, ' ').trim().slice(0, 120), targets: { kind, ids }, percent: one('percent', 5), minOrder: one('min_order', 20), allowDiscounts: !!b.allow_discounts };
  const percent = f.percent === '' ? 0 : Number(f.percent), min = f.minOrder ? parseMoney(f.minOrder) : 0;
  const wrong = !f.title ? 'Give the catalog a title. Only you see it.'
    : kind !== 'all' && !ids.length ? (kind === 'collections' ? 'Pick at least one collection.' : 'Pick at least one product.')
      : !Number.isInteger(percent) || percent < 0 || percent > 99 ? 'The percentage off is a whole number from 0 to 99, or empty.'
        : min === null || min > 100_000_000 ? 'Enter the minimum order as an amount, e.g. 200, or leave it empty.' : '';
  return { f, v: wrong || { title: f.title, targets: f.targets, percent, minOrderCents: min!, allowDiscounts: f.allowDiscounts } };
}

const Fields = ({ f, opts }: { f: Form; opts: Options }) => (
  <>
    <div class="card">
      <div class="field"><label for="k-title">Title</label><input id="k-title" type="text" name="title" value={f.title} maxlength={120} required placeholder="Wholesale EU" /><span class="hint">Only you see it.</span></div>
    </div>
    <div class="card">
      <h2 class="mb-12">Products</h2>
      <TargetPicker prefix="target" kind={f.targets.kind} ids={f.targets.ids} opts={opts} allLabel="All products" />
      <p class="hint" style="margin-bottom:0">Buyers see only these. A draft collection works too: its products can be for companies without the collection showing in the shop.</p>
    </div>
    <div class="card">
      <h2 class="mb-12">Prices</h2>
      <div class="row">
        <div class="field"><label for="k-percent">Percentage off the normal prices</label><input id="k-percent" type="number" name="percent" value={f.percent} min="0" max="99" step="1" placeholder="0" /><span class="hint">Items with a price of their own below ignore it.</span></div>
        <div class="field"><label for="k-min">Minimum order ({CURRENCY})</label><input id="k-min" type="text" inputmode="decimal" name="min_order" value={f.minOrder} placeholder="None" /><span class="hint">In goods at these prices, before shipping. Checkout refuses less.</span></div>
      </div>
      <label class="check"><input type="checkbox" name="allow_discounts" value="1" checked={f.allowDiscounts} /> Discount codes, automatic discounts and price rules for everyone also apply</label>
      <p class="hint" style="margin-bottom:0">Lower prices for larger quantities: make a <a href="/admin/discounts/price-rules">price rule</a> for this catalog. It applies either way.</p>
    </div>
  </>
);

r.get('/', async (c) => {
  const all = await listCatalogs(c.env.DB);
  return render(c, 'Catalogs', 'catalogs', (
    <div class="page">
      <PageHeader title="Catalogs" sub="Products and prices for company accounts."><a class="btn btn-primary" href={`${BASE}/new`}><Icon name="plus" />Create catalog</a></PageHeader>
      <div class="card card-flush">
        {all.length ? (
          <table class="tbl">
            <thead><tr><th>Title</th><th>Products</th><th>Prices</th><th class="num">Companies</th></tr></thead>
            <tbody>{all.map((x) => (
              <tr class="click" data-href={`${BASE}/${x.id}`}>
                <td><a class="strong" href={`${BASE}/${x.id}`}>{x.title}</a></td>
                <td class="muted">{x.targets.kind === 'all' ? 'All' : `${x.targets.ids.length} ${x.targets.kind === 'products' ? 'product' : 'collection'}${x.targets.ids.length === 1 ? '' : 's'}`}</td>
                <td class="muted">{[x.percent ? `${x.percent}% off` : 'Normal prices', x.own ? `${x.own} item${x.own === 1 ? '' : 's'} set by hand` : '', x.minOrderCents ? `from ${money(x.minOrderCents)}` : ''].filter(Boolean).join(' · ')}</td>
                <td class="num">{x.companies}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <div class="empty"><b>No catalogs yet</b>A catalog gives a company its own prices and its own choice of products. Pick it on the company’s page.</div>}
      </div>
    </div>
  ));
});

const NewPage = (c: Context<AppEnv>, f: Form, opts: Options, error?: string) => render(c, 'Create catalog', 'catalogs', (
  <form class="page" method="post" action={`${BASE}/new`}>
    <PageHeader title="Create catalog" back={BASE} sub="Next, you can set prices and quantities per item." />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <Fields f={f} opts={opts} />
    <div class="save-bar"><a class="btn" href={BASE}>Discard</a><button class="btn btn-primary" type="submit">Save catalog</button></div>
  </form>
));
r.get('/new', async (c) => NewPage(c, blank, await options(c)));
r.post('/new', async (c) => {
  const opts = await options(c), { f, v } = await readForm(c, opts);
  if (typeof v === 'string') return NewPage(c, f, opts, v);
  const id = await saveCatalog(c.env.DB, null, v);
  if (!id) return NewPage(c, f, opts, 'A shop can have up to 100 catalogs.');
  await logActivity(c, `catalog created: ${id}`);
  flash(c, 'ok', 'Catalog saved. Pick it on the page of each company that should have it.');
  return c.redirect(`${BASE}/${id}`, 303);
});

const load = async (c: Context<AppEnv>) => { const id = Number(c.req.param('id')); return Number.isInteger(id) && id > 0 ? getCatalog(c.env.DB, id) : null; };

/** One line per price: the product, or each of its variants. Quantities are asked once per product, on its first line. */
export type Item = { key: string; first: boolean; p: Product; title: string | null; normal: number };
export const itemsIn = (p: Product): Item[] => {
  const btc = p.priceUnit === 'btc';
  return p.variants.length
    ? p.variants.map((v, i) => ({ key: v.key, first: i === 0, p, title: v.title, normal: btc ? v.priceSats ?? 0 : v.priceCents }))
    : [{ key: p.slug, first: true, p, title: null, normal: btc ? p.priceSats ?? 0 : p.priceCents }];
};
const show = (p: Product, n: number) => (p.priceUnit === 'btc' ? formatBtc(n) : money(n));
const typed = (p: Product, n: number) => (p.priceUnit === 'btc' ? satsToInput(n) : centsToInput(n));

/** The products of this catalog, one page of them. */
async function pageOf(c: Context<AppEnv>, cat: Catalog, q: string, page: number) {
  const all = (await loadProducts(c.env.DB)).filter((p) => p.status !== 'archived');
  const slugs = await targetSlugs(c.env.DB, cat.targets, all);
  const found = all.filter((p) => (!slugs || slugs.has(p.slug)) && !p.giftCard && (!q || p.name.toLowerCase().includes(q.toLowerCase()) || p.slug.includes(q.toLowerCase()) || p.variants.some((v) => v.sku?.toLowerCase() === q.toLowerCase())));
  const lines = found.flatMap(itemsIn);
  return { products: found.length, total: lines.length, lines: lines.slice((page - 1) * PER_PAGE, page * PER_PAGE) };
}

const EditPage = async (c: Context<AppEnv>, cat: Catalog, f: Form, error?: string, typedItems?: Record<string, string>) => {
  const q = str(c.req.query('q'), 100), page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const [opts, own, { total, products, lines }, used] = await Promise.all([options(c), itemsOf(c.env.DB, cat.id), pageOf(c, cat, q, page),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM companies WHERE catalog_id = ?1').bind(cat.id).first<{ n: number }>()]);
  const link = (n: number) => `${BASE}/${cat.id}?${new URLSearchParams({ ...(q ? { q } : {}), page: String(n) })}#prices`;
  const val = (name: string, saved: string) => typedItems?.[name] ?? saved;
  return render(c, cat.title, 'catalogs', (
    <div class="page">
      <PageHeader title={cat.title} back={BASE} sub={used?.n ? `Used by ${used.n} compan${used.n === 1 ? 'y' : 'ies'}` : 'No company uses it yet: pick it on a company’s page.'} />
      {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
      <form method="post" action={`${BASE}/${cat.id}`}>
        <Fields f={f} opts={opts} />
        <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
      </form>
      <div class="card card-flush" id="prices">
        <div class="card-h" style="padding-bottom:6px"><h2>Prices and quantities per item</h2><span class="muted">{products} product{products === 1 ? '' : 's'}</span></div>
        <p class="muted" style="padding:0 16px;margin:0 0 10px">Leave a price empty for the normal price{cat.percent ? ` less ${cat.percent}%` : ''}. Leave a quantity empty to keep the product’s own.</p>
        <form method="get" action={`${BASE}/${cat.id}#prices`} style="padding:0 16px 12px" class="hstack"><label class="sr-only" for="k-q">Search products</label><input id="k-q" type="search" name="q" value={q} placeholder="Name or SKU" style="max-width:280px" /><button class="btn" type="submit">Search</button></form>
        {lines.length ? (
          <form method="post" action={`${BASE}/${cat.id}/items?${new URLSearchParams({ ...(q ? { q } : {}), page: String(page) })}`}>
            <div>
              <table class="tbl catalog-items">
                <thead><tr><th></th><th>Item</th><th class="num">Normal</th><th class="num">In this catalog</th><th>Own price</th><th>Minimum</th><th>Case size</th><th>Maximum</th></tr></thead>
                <tbody>{lines.map((x) => {
                  const o = own.get(x.key), stale = o?.price != null && o.unit !== x.p.priceUnit, fixed = o?.price != null && !stale;
                  const name = `${x.p.name}${x.title ? ` ${x.title}` : ''}`, qty = x.first ? own.get(x.p.slug) : undefined;
                  const now = x.p.pwyw ? null : fixed ? o!.price! : x.normal - Math.floor((x.normal * cat.percent) / 100);
                  const N = ({ k, l, v, d }: { k: string; l: string; v: number | null | undefined; d: number | null }) => <td><input type="number" name={`${k}_${x.p.slug}`} value={val(`${k}_${x.p.slug}`, v == null ? '' : String(v))} min="1" max={String(mostOf(x.p))} step="1" placeholder={d === null ? '—' : String(d)} aria-label={`${l}, ${x.p.name}`} /></td>;
                  return (
                    <tr>
                      <td style="width:48px">{x.first ? <img class="thumb" src={productImageUrl(x.p.image)} alt="" /> : null}</td>
                      <td>{x.p.name}{x.title ? <span class="muted"> — {x.title}</span> : null}{x.p.companyOnly && x.first ? <div class="subtle fs-12">Companies only</div> : null}{stale ? <div class="fs-12" style="color:var(--bad)">Its price of {o!.unit === 'btc' ? formatBtc(o!.price!) : money(o!.price!)} no longer counts: the product is now priced in {x.p.priceUnit === 'btc' ? 'BTC' : CURRENCY}.</div> : null}</td>
                      <td class="num">{x.p.pwyw ? 'Any' : show(x.p, x.normal)}</td>
                      <td class="num">{now === null ? 'Any' : <b>{show(x.p, now)}</b>}</td>
                      <td>{x.p.pwyw ? <span class="subtle">Buyer’s choice</span> : <input type="text" inputmode="decimal" name={`price_${x.key}`} value={val(`price_${x.key}`, fixed ? typed(x.p, o!.price!) : '')} placeholder={typed(x.p, x.normal)} aria-label={`Own price, ${name}`} />}</td>
                      {x.first ? <><N k="min" l="Minimum" v={qty?.minQty} d={x.p.minQty} /><N k="step" l="Case size" v={qty?.qtyStep} d={x.p.qtyStep} /><N k="max" l="Maximum" v={qty?.maxQty} d={x.p.maxQty} /></> : <><td></td><td></td><td></td></>}
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
            <div class="spread" style="padding:12px 16px">
              <div class="hstack">{page > 1 ? <a class="btn" href={link(page - 1)}>Previous</a> : null}{page * PER_PAGE < total ? <a class="btn" href={link(page + 1)}>Next</a> : null}{total > PER_PAGE ? <span class="muted">Saves this page only</span> : null}</div>
              <button class="btn btn-primary" type="submit">Save prices and quantities</button>
            </div>
          </form>
        ) : <div class="empty"><b>{q ? `Nothing matches “${q}”` : 'No products in this catalog'}</b></div>}
      </div>
      <form class="card" method="post" action={`${BASE}/${cat.id}/delete`} data-confirm={`Delete ${cat.title}? Price rules made for it go too.`}><h2 class="mb-8">Delete</h2><p class="muted mt-0">Orders keep the price they got. A catalog that a company uses can’t be deleted.</p><button class="btn btn-critical" type="submit">Delete catalog</button></form>
    </div>
  ));
};

r.get('/:id', async (c) => { const cat = await load(c); return cat ? EditPage(c, cat, toForm(cat)) : c.notFound(); });
r.post('/:id', async (c) => {
  const cat = await load(c);
  if (!cat) return c.notFound();
  const { f, v } = await readForm(c, await options(c));
  if (typeof v === 'string') return EditPage(c, cat, f, v);
  await saveCatalog(c.env.DB, cat.id, v);
  await logActivity(c, `catalog edited: ${cat.id}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(`${BASE}/${cat.id}`, 303);
});

r.post('/:id/items', async (c) => {
  const cat = await load(c);
  if (!cat) return c.notFound();
  const b = await c.req.parseBody(), q = str(c.req.query('q'), 100), page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const sent = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, String(v).trim().slice(0, 20)]));
  const fail = (msg: string) => EditPage(c, cat, toForm(cat), msg, sent);
  const own = await itemsOf(c.env.DB, cat.id);
  const out = new Map<string, CatalogItem>();
  // Only what was on the page: a product that joined or left since is not touched.
  for (const p of (await loadProducts(c.env.DB)).filter((x) => itemsIn(x).some((i) => `price_${i.key}` in sent || `min_${x.slug}` in sent))) {
    const edit = (key: string): CatalogItem => { const had = out.get(key) ?? { ...(own.get(key) ?? { price: null, unit: null, minQty: null, qtyStep: null, maxQty: null }) }; out.set(key, had); return had; };
    for (const i of itemsIn(p)) {
      const s = sent[`price_${i.key}`];
      if (s === undefined) continue;
      const price = s === '' ? null : p.priceUnit === 'btc' ? parseBtc(s) : parseMoney(s);
      if (s !== '' && (!price || price < 1)) return fail(`${p.name}: “${s}” is not a price above 0.`);
      const row = edit(i.key), was = own.get(i.key);
      // An empty box over a price in the product's former unit keeps it, so it can count again if the unit goes back.
      if (price === null && was?.price != null && was.unit !== p.priceUnit) continue;
      row.price = price; row.unit = price === null ? null : p.priceUnit;
    }
    if (`min_${p.slug}` in sent) {
      const count = (k: string) => { const s = sent[`${k}_${p.slug}`] ?? ''; return s === '' ? null : /^\d{1,6}$/.test(s) ? Number(s) : NaN; };
      const [minQty, qtyStep, maxQty] = [count('min'), count('step'), count('max')];
      if (minQty !== null || qtyStep !== null || maxQty !== null) {
        const wrong = settingError({ minQty: minQty ?? p.minQty, qtyStep: qtyStep ?? p.qtyStep, maxQty: maxQty ?? p.maxQty }, p);
        if (wrong) return fail(`${p.name}: ${wrong}${minQty === null || qtyStep === null || maxQty === null ? ' An empty box counts as the product’s own number.' : ''}`);
      }
      Object.assign(edit(p.slug), { minQty, qtyStep, maxQty });
    }
  }
  await saveItems(c.env.DB, cat.id, out);
  await logActivity(c, `catalog prices edited: ${cat.id}`);
  flash(c, 'ok', 'Prices and quantities saved.');
  return c.redirect(`${BASE}/${cat.id}?${new URLSearchParams({ ...(q ? { q } : {}), page: String(page) })}#prices`, 303);
});

r.post('/:id/delete', async (c) => {
  const cat = await load(c);
  if (!cat) return c.notFound();
  if (!(await deleteCatalog(c.env.DB, cat.id))) { flash(c, 'err', 'A company still uses this catalog. Give it another one first.'); return c.redirect(`${BASE}/${cat.id}`, 303); }
  await logActivity(c, `catalog deleted: ${cat.id}`);
  flash(c, 'ok', `${cat.title} deleted.`);
  return c.redirect(BASE, 303);
});

export default r;

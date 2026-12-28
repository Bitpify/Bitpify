// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { loadProducts } from '../../core/catalog';
import { loadCollections } from '../../core/collections';
import { htmlCacheBump } from '../../core/htmlCacheVersion';
import { MAX_RULE_SEGMENTS, MAX_TIERS, rowToRule, type PriceRule, type PriceRuleRow, type Tier } from '../../core/priceRules';
import { listCatalogs } from '../../lib/catalogs';
import { centsToInput, money, parseMoney, str } from '../../lib/util';
import { Icon, PageHeader } from '../../views/ui';
import { TargetPicker } from './discounts';
import { render, logActivity } from './common';

/**
 * Quantity price breaks and wholesale prices (Discounts → Price rules).
 * The rules live in core/priceRules.ts; this is only the admin form.
 * Under the Discounts permission.
 */
const r = new Hono<AppEnv>();
const BASE = '/admin/discounts/price-rules';

type Form = {
  title: string; segment: string; targetKind: string; targetIds: string[]; valueKind: string; tiers: string;
  minOrder: string; allowDiscounts: boolean; active: boolean;
};

const blank: Form = { title: '', segment: '', targetKind: 'all', targetIds: [], valueKind: 'percent', tiers: '', minOrder: '', allowDiscounts: true, active: true };

const tierText = (rule: PriceRule) => rule.tiers.map((t) => `${t.qty} = ${rule.valueKind === 'fixed' ? centsToInput(t.value) : t.value}`).join('\n');

const toForm = (rule: PriceRule): Form => ({
  title: rule.title, segment: rule.catalogId !== null ? `catalog:${rule.catalogId}` : rule.segmentId ?? '', targetKind: rule.targets.kind, targetIds: rule.targets.ids, valueKind: rule.valueKind,
  tiers: tierText(rule), minOrder: rule.minOrderCents ? centsToInput(rule.minOrderCents) : '', allowDiscounts: rule.allowDiscounts, active: rule.active,
});

/** One "quantity = value" per line. */
function parseTiers(text: string, kind: 'percent' | 'fixed'): Tier[] | string {
  const rows = text.split('\n').map((x) => x.trim()).filter(Boolean);
  if (!rows.length) return 'Add at least one price break, e.g. 10 = 5.';
  if (rows.length > MAX_TIERS) return `A rule takes up to ${MAX_TIERS} price breaks.`;
  const out: Tier[] = [];
  for (const row of rows) {
    const m = /^(\d{1,4})\s*[=:]\s*([0-9.,]+)$/.exec(row);
    const qty = m ? Number(m[1]) : 0;
    const value = !m ? null : kind === 'percent' ? (/^\d+$/.test(m[2]) ? Number(m[2]) : null) : parseMoney(m[2]);
    if (!qty || value === null || value < 1 || value > (kind === 'percent' ? 99 : 100_000_000)) {
      return kind === 'percent' ? `“${row}” isn’t a price break. Write quantity = percent off, e.g. 10 = 5.` : `“${row}” isn’t a price break. Write quantity = price each, e.g. 10 = 49.90.`;
    }
    if (out.some((t) => t.qty === qty)) return `Quantity ${qty} is listed twice.`;
    out.push({ qty, value });
  }
  return out.sort((a, b) => a.qty - b.qty);
}

type Options = { btcPriced: Set<string>; products: { slug: string; name: string }[]; collections: { handle: string; title: string }[]; segments: { id: string; name: string }[]; catalogs: { id: number; title: string }[] };

async function options(c: Context<AppEnv>): Promise<Options> {
  const [products, cols, segments] = await Promise.all([
    loadProducts(c.env.DB), loadCollections(c.env.DB),
    c.env.DB.prepare('SELECT id, name FROM customer_segments ORDER BY name').all<{ id: string; name: string }>(),
  ]);
  return {
    btcPriced: new Set(products.filter((p) => p.priceUnit === 'btc').map((p) => p.slug)),
    products: products.filter((p) => p.status !== 'archived' && !p.giftCard && !p.pwyw).map((p) => ({ slug: p.slug, name: p.name })),
    collections: cols.map((col) => ({ handle: col.handle, title: col.title })),
    segments: segments.results ?? [],
    catalogs: await listCatalogs(c.env.DB),
  };
}

const list = (v: unknown) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => String(x)).filter(Boolean).slice(0, 100);

async function readForm(c: Context<AppEnv>): Promise<Form> {
  const b = await c.req.parseBody({ all: true });
  const one = (k: string, n = 200) => str(Array.isArray(b[k]) ? (b[k] as unknown[])[0] : b[k], n);
  const kind = one('target_kind', 20);
  return {
    title: one('title', 200), segment: one('segment', 60), targetKind: kind,
    targetIds: kind === 'collections' ? list(b.target_cols) : kind === 'products' ? list(b.target_products) : [],
    valueKind: one('value_kind', 10), tiers: String(Array.isArray(b.tiers) ? b.tiers[0] : b.tiers ?? '').slice(0, 1000),
    minOrder: one('min_order', 20), allowDiscounts: !!b.allow_discounts, active: one('active', 3) !== '0',
  };
}

/** The columns in table order, or what is wrong with the form. */
function validate(f: Form, opts: Options): (string | number | null)[] | string {
  const title = f.title.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!title) return 'Give the rule a title. Buyers see it on the product page and the order.';
  const catalog = /^catalog:(\d+)$/.exec(f.segment);
  if (catalog && !opts.catalogs.some((x) => x.id === Number(catalog[1]))) return 'That catalog no longer exists. Pick who the rule is for.';
  if (!catalog && f.segment && !opts.segments.some((s) => s.id === f.segment)) return 'That customer segment no longer exists. Pick who the rule is for.';
  const kind = f.targetKind === 'collections' || f.targetKind === 'products' ? f.targetKind : 'all';
  const known = new Set(kind === 'collections' ? opts.collections.map((x) => x.handle) : opts.products.map((x) => x.slug));
  const ids = [...new Set(f.targetIds.filter((x) => known.has(x)))];
  if (kind !== 'all' && !ids.length) return kind === 'collections' ? 'Pick at least one collection.' : 'Pick at least one product.';
  const valueKind = f.valueKind === 'fixed' ? 'fixed' : 'percent';
  if (valueKind === 'fixed' && !(kind === 'products' && ids.length === 1)) return 'A set price each needs exactly one product. Use a percentage for several products.';
  if (valueKind === 'fixed' && opts.btcPriced.has(ids[0])) return 'This product is priced in bitcoin, so a set price would go stale. Use a percentage.';
  const tiers = parseTiers(f.tiers, valueKind);
  if (typeof tiers === 'string') return tiers;
  const minOrder = f.minOrder.trim() ? parseMoney(f.minOrder) : 0;
  if (minOrder === null || minOrder > 100_000_000) return 'Enter the minimum order as an amount, e.g. 200, or leave it empty.';
  return [title, catalog ? null : f.segment || null, JSON.stringify({ kind, ids: kind === 'all' ? [] : ids }), valueKind, JSON.stringify(tiers), minOrder, f.allowDiscounts ? 1 : 0, f.active ? 1 : 0, catalog ? Number(catalog[1]) : null];
}

/** An error when this rule would name one segment too many across all rules. */
async function tooManySegments(c: Context<AppEnv>, segment: string, ownId: number): Promise<string | null> {
  if (!segment || segment.startsWith('catalog:')) return null;
  const { results } = await c.env.DB.prepare('SELECT DISTINCT segment_id AS id FROM price_rules WHERE segment_id IS NOT NULL AND id <> ?1').bind(ownId).all<{ id: string }>();
  const used = new Set((results ?? []).map((x) => x.id));
  return used.has(segment) || used.size < MAX_RULE_SEGMENTS ? null : `Price rules can use up to ${MAX_RULE_SEGMENTS} different segments. Reuse one of those.`;
}

const Fields = ({ f, opts }: { f: Form; opts: Options }) => (
  <>
    <div class="card">
      <div class="field"><label for="p-title">Title</label><input id="p-title" type="text" name="title" value={f.title} maxlength={120} required placeholder="Wholesale" /><span class="hint">Shown to buyers on the product page, at checkout and on the order.</span></div>
      <div class="field">
        <label for="p-segment">Who gets it</label>
        <select id="p-segment" name="segment">
          <option value="" selected={!f.segment}>Everyone</option>
          {opts.segments.map((s) => <option value={s.id} selected={f.segment === s.id}>Customers in “{s.name}”</option>)}
          {opts.catalogs.map((x) => <option value={`catalog:${x.id}`} selected={f.segment === `catalog:${x.id}`}>Companies with the catalog “{x.title}”</option>)}
          {f.segment && !f.segment.startsWith('catalog:') && !opts.segments.some((s) => s.id === f.segment) ? <option value={f.segment} selected>A deleted segment (nobody gets this rule)</option> : null}
        </select>
        <span class="hint">A segment price needs a signed-in account with a verified email. <a href="/admin/customers/segments">Segments</a> · A rule for a <a href="/admin/catalogs">catalog</a> lowers the catalog’s price.</span>
      </div>
    </div>
    <div class="card">
      <h2 class="mb-12">Applies to</h2>
      <TargetPicker prefix="target" kind={f.targetKind} ids={f.targetIds} opts={opts} allLabel="All products" />
    </div>
    <div class="card">
      <h2 class="mb-12">Price breaks</h2>
      <div class="field" style="max-width:240px"><label for="p-kind">Type</label><select id="p-kind" name="value_kind"><option value="percent" selected={f.valueKind !== 'fixed'}>Percentage off</option><option value="fixed" selected={f.valueKind === 'fixed'}>Price each (one product)</option></select></div>
      <div class="field"><label for="p-tiers">Breaks</label><textarea id="p-tiers" name="tiers" rows={5} required placeholder={'10 = 5\n50 = 12'}>{f.tiers}</textarea><span class="hint">One per line: quantity = percent off, or quantity = price each. Variants of a product count together. Use 1 = … for a wholesale price from the first item.</span></div>
      <div class="field" style="max-width:240px"><label for="p-min">Minimum order</label><input id="p-min" type="text" inputmode="decimal" name="min_order" value={f.minOrder} placeholder="None" /><span class="hint">The rule applies only when the goods it can price reach this amount at normal prices. Gift cards, subscriptions and pay-what-you-want items don’t count.</span></div>
      <label class="check"><input type="checkbox" name="allow_discounts" value="1" checked={f.allowDiscounts} /> Discounts can be used on top of this price</label>
      <div class="field" style="margin-top:12px;max-width:240px"><label for="p-active">Status</label><select id="p-active" name="active"><option value="1" selected={f.active}>Enabled</option><option value="0" selected={!f.active}>Disabled</option></select></div>
    </div>
    <p class="hint">Where several rules fit, the buyer gets the lowest price; rules don’t add up. Pay-what-you-want, gift card and subscription lines keep their normal price.</p>
  </>
);

async function load(c: Context<AppEnv>): Promise<PriceRule | null> {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id < 1) return null;
  const row = await c.env.DB.prepare('SELECT * FROM price_rules WHERE id = ?1').bind(id).first<PriceRuleRow>();
  return row ? rowToRule(row) : null;
}

r.get('/', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM price_rules ORDER BY active DESC, id').all<PriceRuleRow>();
  const rules = (results ?? []).map(rowToRule);
  const opts = await options(c);
  const segments = new Map(opts.segments.map((s) => [s.id, s.name]));
  const catalogs = new Map(opts.catalogs.map((x) => [x.id, x.title]));
  return render(c, 'Price rules', 'discounts', (
    <div class="page">
      <PageHeader title="Price rules" back="/admin/discounts" sub="Quantity price breaks and wholesale prices.">
        <a class="btn btn-primary" href={`${BASE}/new`}><Icon name="plus" />Create price rule</a>
      </PageHeader>
      <div class="card card-flush">
        {rules.length ? (
          <table class="tbl">
            <thead><tr><th>Title</th><th>Status</th><th>Who</th><th>Breaks</th><th>Minimum order</th></tr></thead>
            <tbody>
              {rules.map((x) => (
                <tr class="click" data-href={`${BASE}/${x.id}`}>
                  <td><a class="strong" href={`${BASE}/${x.id}`}>{x.title}</a></td>
                  <td><span class={`badge ${x.active ? 'b-ok' : ''}`}>{x.active ? 'Active' : 'Disabled'}</span></td>
                  <td class="muted">{x.catalogId !== null ? `Catalog: ${catalogs.get(x.catalogId) ?? ''}` : x.segmentId === null ? 'Everyone' : segments.get(x.segmentId) ?? 'Deleted segment (nobody)'}</td>
                  <td class="muted">{x.tiers.map((t) => `${t.qty}+: ${x.valueKind === 'fixed' ? `${money(t.value)} each` : `${t.value}% off`}`).join(' · ')}</td>
                  <td class="muted">{x.minOrderCents ? money(x.minOrderCents) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div class="empty"><b>No price rules yet</b><a href={`${BASE}/new`}>Create your first price rule →</a></div>}
      </div>
    </div>
  ));
});

const NewPage = (c: Context<AppEnv>, f: Form, opts: Options, error?: string) => render(c, 'Create price rule', 'discounts', (
  <form class="page" method="post" action={`${BASE}/new`}>
    <PageHeader title="Create price rule" back={BASE} />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <Fields f={f} opts={opts} />
    <div class="save-bar"><a class="btn" href={BASE}>Discard</a><button class="btn btn-primary" type="submit">Save price rule</button></div>
  </form>
));

r.get('/new', async (c) => NewPage(c, blank, await options(c)));

r.post('/new', async (c) => {
  const [f, opts] = [await readForm(c), await options(c)];
  const row = validate(f, opts);
  const full = await tooManySegments(c, f.segment, 0);
  if (typeof row === 'string' || full) return NewPage(c, f, opts, typeof row === 'string' ? row : full!);
  const now = Date.now();
  const [out] = await c.env.DB.batch<{ id: number }>([
    c.env.DB.prepare(
      `INSERT INTO price_rules (title, segment_id, targets, value_kind, tiers, min_order_cents, allow_discounts, active, catalog_id, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10) RETURNING id`,
    ).bind(...row, now),
    htmlCacheBump(c.env.DB),
  ]);
  const id = out.results[0]?.id;
  await logActivity(c, `price rule created: ${id}`);
  flash(c, 'ok', 'Price rule saved.');
  return c.redirect(`${BASE}/${id}`, 303);
});

const EditPage = (c: Context<AppEnv>, rule: PriceRule, f: Form, opts: Options, error?: string) => render(c, rule.title, 'discounts', (
  <div class="page">
    <PageHeader title={rule.title} back={BASE} />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <form method="post" action={`${BASE}/${rule.id}`}>
      <Fields f={f} opts={opts} />
      <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
    </form>
    <div class="card">
      <div class="card-h"><h2>Delete</h2></div>
      <p class="muted mt-0">Orders keep the price they got.</p>
      <form method="post" action={`${BASE}/${rule.id}/delete`} data-confirm={`Delete ${rule.title}?`}><button class="btn btn-danger" type="submit">Delete price rule</button></form>
    </div>
  </div>
));

r.get('/:id', async (c) => {
  const rule = await load(c);
  if (!rule) return c.notFound();
  return EditPage(c, rule, toForm(rule), await options(c));
});

r.post('/:id', async (c) => {
  const rule = await load(c);
  if (!rule) return c.notFound();
  const [f, opts] = [await readForm(c), await options(c)];
  const row = validate(f, opts);
  const full = await tooManySegments(c, f.segment, rule.id);
  if (typeof row === 'string' || full) return EditPage(c, rule, f, opts, typeof row === 'string' ? row : full!);
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE price_rules SET title = ?1, segment_id = ?2, targets = ?3, value_kind = ?4, tiers = ?5, min_order_cents = ?6, allow_discounts = ?7, active = ?8, catalog_id = ?9, updated_at = ?10 WHERE id = ?11`,
    ).bind(...row, Date.now(), rule.id),
    htmlCacheBump(c.env.DB),
  ]);
  await logActivity(c, `price rule edited: ${rule.id}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(`${BASE}/${rule.id}`, 303);
});

r.post('/:id/delete', async (c) => {
  const rule = await load(c);
  if (!rule) return c.notFound();
  await c.env.DB.batch([c.env.DB.prepare('DELETE FROM price_rules WHERE id = ?1').bind(rule.id), htmlCacheBump(c.env.DB)]);
  await logActivity(c, `price rule deleted: ${rule.id}`);
  flash(c, 'ok', `${rule.title} deleted.`);
  return c.redirect(BASE, 303);
});

export default r;

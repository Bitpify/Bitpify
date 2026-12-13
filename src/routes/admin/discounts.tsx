// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { loadProducts } from '../../core/catalog';
import { loadCollections } from '../../core/collections';
import { CODE_RE, describe, discountStatus, normalizeCode, rowToDiscount, type Combines, type Discount, type DiscountClass, type DiscountType, type Target } from '../../core/discounts';
import { centsToInput, fmtDate, fromTzInput, money, parseMoney, SHOP_TZ, str, toTzInput } from '../../lib/util';
import { Icon, PageHeader } from '../../views/ui';
import { render, who, logActivity } from './common';

/**
 * Discounts (Shopify: Discounts). Four types, each a code or automatic.
 * The rules live in core/discounts.ts; this is only the admin form.
 */
const r = new Hono<AppEnv>();

const TYPES: { value: DiscountType; label: string; hint: string }[] = [
  { value: 'products', label: 'Amount off products', hint: 'A percent or a fixed amount off some or all products.' },
  { value: 'order', label: 'Amount off order', hint: 'A percent or a fixed amount off the whole order.' },
  { value: 'bxgy', label: 'Buy X get Y', hint: 'Buy some items, get others free or at a percent off.' },
  { value: 'shipping', label: 'Free shipping', hint: 'The shipping quoted on the invoice becomes free.' },
];
const typeLabel = (t: DiscountType) => TYPES.find((x) => x.value === t)?.label ?? t;

const STATUS_BADGE: Record<string, [string, string]> = {
  active: ['b-ok', 'Active'], scheduled: ['b-info', 'Scheduled'], expired: ['', 'Expired'], disabled: ['', 'Disabled'],
};

/** Random code without look-alike characters (0/O, 1/I). */
function generateCode(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => abc[b % abc.length]).join('');
}

type Form = {
  type: DiscountType; method: string; code: string; title: string; valueKind: string; value: string;
  targetKind: string; targetIds: string[]; buyKind: string; buyIds: string[]; buyQty: string; getQty: string; getValue: string; maxUses: string;
  minKind: string; minValue: string; usageLimit: string; oncePerCustomer: boolean; startsAt: string; endsAt: string; active: boolean;
  combines: Combines;
};

const CLASSES: { value: DiscountClass; label: string }[] = [
  { value: 'product', label: 'Product discounts' },
  { value: 'order', label: 'Order discounts' },
  { value: 'shipping', label: 'Free shipping discounts' },
];
/** A free shipping discount can't combine with another one. */
const combinable = (type: DiscountType) => CLASSES.filter((x) => !(type === 'shipping' && x.value === 'shipping'));
const combinesText = (d: Pick<Discount, 'type' | 'combines'>) =>
  combinable(d.type).filter((x) => d.combines[x.value]).map((x) => x.label.toLowerCase()).join(', ');

const blank = (type: DiscountType): Form => ({
  type, method: 'code', code: '', title: '', valueKind: 'percent', value: '', targetKind: 'all', targetIds: [], buyKind: 'all', buyIds: [],
  buyQty: '1', getQty: '1', getValue: '100', maxUses: '1', minKind: 'none', minValue: '', usageLimit: '', oncePerCustomer: false,
  startsAt: toTzInput(Date.now()), endsAt: '', active: true,
  // Ticked as discounts always behaved: one amount discount, plus free shipping.
  combines: { product: type === 'shipping', order: type === 'shipping', shipping: type !== 'shipping' },
});

const toForm = (d: Discount): Form => ({
  type: d.type, method: d.method, code: d.code ?? '', title: d.title, valueKind: d.valueKind,
  value: d.type === 'bxgy' ? '' : d.valueKind === 'fixed' ? centsToInput(d.value) : String(d.value),
  targetKind: d.targets.kind, targetIds: d.targets.ids, buyKind: d.buyTargets.kind, buyIds: d.buyTargets.ids,
  buyQty: String(d.buyQty), getQty: String(d.getQty), getValue: d.type === 'bxgy' ? String(d.value) : '100', maxUses: d.maxUsesPerOrder === null ? '' : String(d.maxUsesPerOrder),
  minKind: d.minKind, minValue: d.minKind === 'amount' ? centsToInput(d.minValue) : d.minKind === 'quantity' ? String(d.minValue) : '',
  usageLimit: d.usageLimit === null ? '' : String(d.usageLimit), oncePerCustomer: d.oncePerCustomer,
  startsAt: toTzInput(d.startsAt), endsAt: toTzInput(d.endsAt), active: d.active, combines: d.combines,
});

const list = (v: unknown) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => String(x)).filter(Boolean).slice(0, 100);

async function readForm(c: Context<AppEnv>, type: DiscountType): Promise<Form> {
  const b = await c.req.parseBody({ all: true });
  const one = (k: string, n = 200) => str(Array.isArray(b[k]) ? (b[k] as unknown[])[0] : b[k], n);
  const ids = (prefix: string) => (one(`${prefix}_kind`, 20) === 'collections' ? list(b[`${prefix}_cols`]) : list(b[`${prefix}_products`]));
  return {
    type, method: one('method', 10), code: one('code', 60), title: one('title', 200), valueKind: one('value_kind', 10), value: one('value', 20),
    targetKind: one('target_kind', 20), targetIds: ids('target'), buyKind: one('buy_kind', 20), buyIds: ids('buy'),
    buyQty: one('buy_qty', 6), getQty: one('get_qty', 6), getValue: one('get_value', 6), maxUses: one('max_uses', 6),
    minKind: one('min_kind', 10), minValue: one('min_value', 20), usageLimit: one('usage_limit', 10), oncePerCustomer: !!b.once_per_customer,
    startsAt: one('starts_at', 30), endsAt: one('ends_at', 30), active: one('active', 3) !== '0',
    combines: { product: !!b.combines_product, order: !!b.combines_order, shipping: type !== 'shipping' && !!b.combines_shipping },
  };
}

type Row = {
  method: 'code' | 'automatic'; code: string | null; title: string; type: DiscountType; value_kind: 'percent' | 'fixed'; value: number;
  targets: string; buy_targets: string; buy_qty: number; get_qty: number; max_uses_per_order: number | null;
  min_kind: 'none' | 'amount' | 'quantity'; min_value: number; usage_limit: number | null; once_per_customer: number;
  starts_at: number; ends_at: number | null; active: number; combines_product: number; combines_order: number; combines_shipping: number;
};

const int = (v: string, lo: number, hi: number) => (/^\d+$/.test(v.trim()) && +v >= lo && +v <= hi ? +v : null);

function target(kind: string, ids: string[], known: { products: Set<string>; collections: Set<string> }): Target | string {
  if (kind === 'products') {
    const keep = ids.filter((x) => known.products.has(x));
    return keep.length ? { kind, ids: [...new Set(keep)] } : 'Pick at least one product.';
  }
  if (kind === 'collections') {
    const keep = ids.filter((x) => known.collections.has(x));
    return keep.length ? { kind, ids: [...new Set(keep)] } : 'Pick at least one collection.';
  }
  return { kind: 'all', ids: [] };
}

function validate(f: Form, known: { products: Set<string>; collections: Set<string> }): { ok: true; row: Row } | { ok: false; error: string } {
  const method = f.method === 'automatic' ? 'automatic' : 'code';
  const code = method === 'code' ? (normalizeCode(f.code) || generateCode()) : null;
  if (code && !CODE_RE.test(code)) return { ok: false, error: 'Codes are 3 to 40 letters, digits, hyphens or underscores, with no spaces.' };
  const title = (f.title.replace(/\s+/g, ' ').trim() || code || '').slice(0, 120);
  if (!title) return { ok: false, error: 'Give the automatic discount a title. Buyers see it at checkout.' };

  let valueKind: 'percent' | 'fixed' = f.valueKind === 'fixed' ? 'fixed' : 'percent';
  let value = 0;
  let targets: Target = { kind: 'all', ids: [] };
  let buyTargets: Target = { kind: 'all', ids: [] };
  let buyQty = 1, getQty = 1;
  let maxUses: number | null = null;
  if (f.type === 'order' || f.type === 'products') {
    const v = valueKind === 'percent' ? int(f.value, 1, 100) : parseMoney(f.value);
    if (v === null || v <= 0 || v > 100_000_000) return { ok: false, error: valueKind === 'percent' ? 'The percentage must be a whole number from 1 to 100.' : 'Enter the amount off, e.g. 10 or 9.99.' };
    value = v;
    if (f.type === 'products') {
      const t = target(f.targetKind, f.targetIds, known);
      if (typeof t === 'string') return { ok: false, error: t };
      targets = t;
    }
  } else if (f.type === 'bxgy') {
    valueKind = 'percent';
    const bq = int(f.buyQty, 1, 100), gq = int(f.getQty, 1, 100), gv = int(f.getValue, 1, 100);
    if (bq === null || gq === null) return { ok: false, error: 'Quantities must be whole numbers from 1 to 100.' };
    if (gv === null) return { ok: false, error: 'The discount on the items they get must be a whole percent from 1 to 100 (100 = free).' };
    const bt = target(f.buyKind, f.buyIds, known);
    if (typeof bt === 'string') return { ok: false, error: `Customer buys: ${bt.toLowerCase()}` };
    const gt = target(f.targetKind, f.targetIds, known);
    if (typeof gt === 'string') return { ok: false, error: `Customer gets: ${gt.toLowerCase()}` };
    if (f.maxUses.trim()) {
      maxUses = int(f.maxUses, 1, 100);
      if (maxUses === null) return { ok: false, error: 'Uses per order must be a whole number from 1 to 100, or empty for no limit.' };
    }
    buyQty = bq; getQty = gq; value = gv; buyTargets = bt; targets = gt;
  } else {
    valueKind = 'percent'; value = 100;
  }

  const minKind = f.minKind === 'amount' || f.minKind === 'quantity' ? f.minKind : 'none';
  let minValue = 0;
  if (minKind === 'amount') {
    const v = parseMoney(f.minValue);
    if (v === null || v <= 0) return { ok: false, error: 'Enter the minimum purchase amount, e.g. 100.' };
    minValue = v;
  } else if (minKind === 'quantity') {
    const v = int(f.minValue, 1, 1000);
    if (v === null) return { ok: false, error: 'The minimum quantity must be a whole number from 1 to 1000.' };
    minValue = v;
  }
  let usageLimit: number | null = null;
  if (f.usageLimit.trim()) {
    usageLimit = int(f.usageLimit, 1, 1_000_000);
    if (usageLimit === null) return { ok: false, error: 'The total usage limit must be a whole number, or empty for no limit.' };
  }
  const startsAt = f.startsAt.trim() ? fromTzInput(f.startsAt) : Date.now();
  if (startsAt === null) return { ok: false, error: 'The start date isn’t a valid date and time.' };
  const endsAt = f.endsAt.trim() ? fromTzInput(f.endsAt) : null;
  if (f.endsAt.trim() && endsAt === null) return { ok: false, error: 'The end date isn’t a valid date and time.' };
  if (endsAt !== null && endsAt <= startsAt) return { ok: false, error: 'The end date must be after the start date.' };
  return {
    ok: true,
    row: {
      method, code, title, type: f.type, value_kind: valueKind, value, targets: JSON.stringify(targets), buy_targets: JSON.stringify(buyTargets),
      buy_qty: buyQty, get_qty: getQty, max_uses_per_order: maxUses, min_kind: minKind, min_value: minValue, usage_limit: usageLimit,
      once_per_customer: f.oncePerCustomer ? 1 : 0, starts_at: startsAt, ends_at: endsAt, active: f.active ? 1 : 0,
      combines_product: f.combines.product ? 1 : 0, combines_order: f.combines.order ? 1 : 0, combines_shipping: f.combines.shipping ? 1 : 0,
    },
  };
}

type Options = { products: { slug: string; name: string }[]; collections: { handle: string; title: string }[] };

async function options(c: Context<AppEnv>): Promise<Options> {
  const [products, cols] = await Promise.all([loadProducts(c.env.DB), loadCollections(c.env.DB)]);
  return {
    products: products.filter((p) => p.status !== 'archived').map((p) => ({ slug: p.slug, name: p.name })),
    collections: cols.map((col) => ({ handle: col.handle, title: col.title })),
  };
}
const knownSets = (o: Options) => ({ products: new Set(o.products.map((p) => p.slug)), collections: new Set(o.collections.map((x) => x.handle)) });

export const TargetPicker = ({ prefix, kind, ids, opts, allLabel }: { prefix: 'target' | 'buy'; kind: string; ids: string[]; opts: Pick<Options, 'products' | 'collections'>; allLabel: string }) => {
  const name = prefix === 'target' ? 'target' : 'buy';
  return (
    <>
      <div class="hstack" style="flex-wrap:wrap;gap:14px">
        <label class="check"><input type="radio" name={`${name}_kind`} value="all" checked={kind !== 'collections' && kind !== 'products'} /> {allLabel}</label>
        <label class="check"><input type="radio" name={`${name}_kind`} value="collections" checked={kind === 'collections'} /> Specific collections</label>
        <label class="check"><input type="radio" name={`${name}_kind`} value="products" checked={kind === 'products'} /> Specific products</label>
      </div>
      <div class="row mt-12">
        <div class="field">
          <label for={`${name}-cols`}>Collections</label>
          <select id={`${name}-cols`} name={`${name}_cols`} data-picker="collections" data-picker-radio={`${name}_kind:collections`} multiple size={Math.min(6, Math.max(3, opts.collections.length))}>
            {opts.collections.map((x) => <option value={x.handle} selected={kind === 'collections' && ids.includes(x.handle)}>{x.title}</option>)}
          </select>
          {opts.collections.length ? null : <span class="hint">No collections yet. <a href="/admin/collections/new">Create one</a>.</span>}
        </div>
        <div class="field">
          <label for={`${name}-products`}>Products</label>
          <select id={`${name}-products`} name={`${name}_products`} data-picker="products" data-picker-radio={`${name}_kind:products`} multiple size={Math.min(6, Math.max(3, opts.products.length))}>
            {opts.products.map((x) => <option value={x.slug} selected={kind === 'products' && ids.includes(x.slug)}>{x.name}</option>)}
          </select>
        </div>
      </div>
      <span class="hint">Only the list that matches the choice above counts. <span class="picker-fallback">Hold Ctrl or ⌘ to pick several.</span></span>
    </>
  );
};

const Fields = ({ f, opts, isNew }: { f: Form; opts: Options; isNew: boolean }) => (
  <>
    <div class="card">
      <div class="card-h"><h2>{typeLabel(f.type)}</h2><span class="muted">{TYPES.find((x) => x.value === f.type)?.hint}</span></div>
      <span class="lbl">Method</span>
      <div class="hstack" style="gap:14px;margin-bottom:12px">
        <label class="check"><input type="radio" name="method" value="code" checked={f.method !== 'automatic'} /> Discount code</label>
        <label class="check"><input type="radio" name="method" value="automatic" checked={f.method === 'automatic'} /> Automatic discount</label>
      </div>
      <div class="row">
        <div class="field">
          <label for="d-code">Code</label>
          <input id="d-code" class="mono" type="text" name="code" value={f.code} maxlength={40} autocomplete="off" placeholder={isNew ? 'Leave empty to generate one' : ''} style="text-transform:uppercase" />
          <span class="hint">For discount codes. Buyers type it at checkout. Letters, digits, - and _.</span>
        </div>
        <div class="field">
          <label for="d-title">Title</label>
          <input id="d-title" type="text" name="title" value={f.title} maxlength={120} placeholder="Winter sale" />
          <span class="hint">Shown to buyers at checkout and on the order. Required for automatic discounts.</span>
        </div>
      </div>
    </div>

    {f.type === 'order' || f.type === 'products' ? (
      <div class="card">
        <h2 class="mb-12">Value</h2>
        <div class="row">
          <div class="field"><label for="d-kind">Type</label><select id="d-kind" name="value_kind"><option value="percent" selected={f.valueKind !== 'fixed'}>Percentage</option><option value="fixed" selected={f.valueKind === 'fixed'}>Fixed amount</option></select></div>
          <div class="field"><label for="d-value">Value</label><input id="d-value" type="text" inputmode="decimal" name="value" value={f.value} required placeholder="10" /><span class="hint">Percent (1–100) or an amount in the shop currency.{f.type === 'products' ? ' A fixed amount comes off once per order.' : ''}</span></div>
        </div>
        {f.type === 'products' ? (<><span class="lbl">Applies to</span><TargetPicker prefix="target" kind={f.targetKind} ids={f.targetIds} opts={opts} allLabel="All products" /></>) : null}
      </div>
    ) : null}

    {f.type === 'bxgy' ? (
      <div class="card">
        <h2 class="mb-12">Customer buys</h2>
        <div class="field" style="max-width:200px"><label for="d-bq">Quantity</label><input id="d-bq" type="number" min={1} max={100} name="buy_qty" value={f.buyQty} required /></div>
        <TargetPicker prefix="buy" kind={f.buyKind} ids={f.buyIds} opts={opts} allLabel="Any product" />
        <h2 style="margin:20px 0 12px">Customer gets</h2>
        <div class="row3">
          <div class="field"><label for="d-gq">Quantity</label><input id="d-gq" type="number" min={1} max={100} name="get_qty" value={f.getQty} required /></div>
          <div class="field"><label for="d-gv">Percent off</label><input id="d-gv" type="number" min={1} max={100} name="get_value" value={f.getValue} required /><span class="hint">100 = free.</span></div>
          <div class="field"><label for="d-mu">Uses per order</label><input id="d-mu" type="number" min={1} max={100} name="max_uses" value={f.maxUses} placeholder="No limit" /><span class="hint">Times the offer can repeat in one order.</span></div>
        </div>
        <TargetPicker prefix="target" kind={f.targetKind} ids={f.targetIds} opts={opts} allLabel="Any product" />
        <p class="hint mt-8">The most expensive qualifying items count as bought; the cheapest qualifying items get the discount.</p>
      </div>
    ) : null}

    <div class="card">
      <h2 class="mb-12">Minimum purchase requirements</h2>
      <label class="check"><input type="radio" name="min_kind" value="none" checked={f.minKind !== 'amount' && f.minKind !== 'quantity'} /> No minimum requirements</label>
      <label class="check"><input type="radio" name="min_kind" value="amount" checked={f.minKind === 'amount'} /> Minimum purchase amount</label>
      <label class="check"><input type="radio" name="min_kind" value="quantity" checked={f.minKind === 'quantity'} /> Minimum quantity of items</label>
      <div class="field" style="max-width:240px;margin-top:10px"><label for="d-min">Minimum</label><input id="d-min" type="text" inputmode="decimal" name="min_value" value={f.minValue} placeholder="e.g. 100 or 3" /><span class="hint">Counted on the whole cart, before discounts.</span></div>
    </div>

    <div class="card">
      <h2 class="mb-12">Maximum discount uses</h2>
      <div class="field" style="max-width:240px"><label for="d-limit">Total uses</label><input id="d-limit" type="number" min={1} name="usage_limit" value={f.usageLimit} placeholder="No limit" /><span class="hint">Orders that lapse or are cancelled give their use back.</span></div>
      <label class="check"><input type="checkbox" name="once_per_customer" value="1" checked={f.oncePerCustomer} /> Limit to one use per customer (by email)</label>
    </div>

    <div class="card">
      <h2 class="mb-12">Combinations</h2>
      <p class="muted mt-0">This discount can apply together with:</p>
      {combinable(f.type).map((x) => <label class="check"><input type="checkbox" name={`combines_${x.value}`} value="1" checked={f.combines[x.value]} /> {x.label}</label>)}
      <p class="hint mt-8">Two discounts apply together only when each allows the other. Product discounts come off first, at most one per cart line, then order discounts on what is left. Where they don't combine, the buyer gets whatever saves the most.</p>
    </div>

    <div class="card">
      <h2 class="mb-12">Active dates</h2>
      <div class="row">
        <div class="field"><label for="d-start">Start</label><input id="d-start" type="datetime-local" name="starts_at" value={f.startsAt} /></div>
        <div class="field"><label for="d-end">End</label><input id="d-end" type="datetime-local" name="ends_at" value={f.endsAt} /><span class="hint">Empty: no end date.</span></div>
      </div>
      <span class="hint">Times are in {SHOP_TZ.replaceAll('_', ' ')}.</span>
      <div class="field" style="margin-top:12px;max-width:240px"><label for="d-active">Status</label><select id="d-active" name="active"><option value="1" selected={f.active}>Enabled</option><option value="0" selected={!f.active}>Disabled</option></select></div>
    </div>
  </>
);

async function usage(c: Context<AppEnv>, id?: number) {
  const { results } = await c.env.DB.prepare(
    `SELECT r.discount_id AS id, COUNT(*) AS n, COALESCE(SUM(r.amount_cents), 0) AS cents
     FROM discount_redemptions r JOIN orders o ON o.id = r.order_id
     WHERE o.status NOT IN ('cancelled', 'expired') ${id ? 'AND r.discount_id = ?1' : ''} GROUP BY r.discount_id`,
  ).bind(...(id ? [id] : [])).all<{ id: number; n: number; cents: number }>();
  return new Map((results ?? []).map((x) => [x.id, x]));
}

// ── List ────────────────────────────────────────────────────────────────
r.get('/', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM discounts ORDER BY active DESC, created_at DESC').all();
  const all = (results ?? []).map(rowToDiscount);
  const used = await usage(c);
  const now = Date.now();
  return render(c, 'Discounts', 'discounts', (
    <div class="page">
      <PageHeader title="Discounts" sub="Codes buyers type at checkout, and discounts that apply on their own. Discounts apply together only when both allow it; otherwise the buyer gets whatever saves the most.">
        <a class="btn" href="/admin/discounts/price-rules">Price rules</a>
        <a class="btn btn-primary" href="/admin/discounts/new"><Icon name="plus" />Create discount</a>
      </PageHeader>
      <div class="card card-flush">
        {all.length ? (
          <table class="tbl">
            <thead><tr><th>Title</th><th>Status</th><th>Method</th><th>Type</th><th class="num">Used</th></tr></thead>
            <tbody>
              {all.map((d) => {
                const st = discountStatus(d, now);
                const u = used.get(d.id);
                return (
                  <tr class="click" data-href={`/admin/discounts/${d.id}`}>
                    <td><a class="strong" href={`/admin/discounts/${d.id}`}>{d.code ? <span class="mono">{d.code}</span> : d.title}</a><div class="subtle fs-12">{describe(d)}{d.code && d.title !== d.code ? ` · ${d.title}` : ''}</div></td>
                    <td><span class={`badge ${STATUS_BADGE[st][0]}`}>{STATUS_BADGE[st][1]}</span></td>
                    <td class="muted">{d.method === 'code' ? 'Code' : 'Automatic'}</td>
                    <td class="muted">{typeLabel(d.type)}</td>
                    <td class="num">{u?.n ?? 0}{d.usageLimit !== null ? <span class="subtle"> / {d.usageLimit}</span> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : <div class="empty"><b>No discounts yet</b><a href="/admin/discounts/new">Create your first discount →</a></div>}
      </div>
    </div>
  ));
});

// ── Create ──────────────────────────────────────────────────────────────
const isType = (t: unknown): t is DiscountType => TYPES.some((x) => x.value === t);

r.get('/new', async (c) => {
  const type = c.req.query('type');
  if (!isType(type)) {
    return render(c, 'Create discount', 'discounts', (
      <div class="page">
        <PageHeader title="Select discount type" back="/admin/discounts" />
        <div class="card">
          {TYPES.map((t) => (
            <a class="radio-card" href={`/admin/discounts/new?type=${t.value}`} style="text-decoration:none;color:inherit">
              <div><b>{t.label}</b><div class="muted">{t.hint}</div></div>
            </a>
          ))}
        </div>
      </div>
    ));
  }
  return NewPage(c, blank(type), await options(c));
});

const NewPage = (c: Context<AppEnv>, f: Form, opts: Options, error?: string) => render(c, 'Create discount', 'discounts', (
  <form class="page" method="post" action={`/admin/discounts/new?type=${f.type}`}>
    <PageHeader title="Create discount" back="/admin/discounts/new" />
    {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
    <Fields f={f} opts={opts} isNew />
    <div class="save-bar"><a class="btn" href="/admin/discounts">Discard</a><button class="btn btn-primary" type="submit">Save discount</button></div>
  </form>
));

const INSERT = `INSERT INTO discounts (method, code, title, type, value_kind, value, targets, buy_targets, buy_qty, get_qty, max_uses_per_order,
  min_kind, min_value, usage_limit, once_per_customer, starts_at, ends_at, active, combines_product, combines_order, combines_shipping, created_at, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?22)`;
const rowBinds = (x: Row) => [x.method, x.code, x.title, x.type, x.value_kind, x.value, x.targets, x.buy_targets, x.buy_qty, x.get_qty, x.max_uses_per_order,
  x.min_kind, x.min_value, x.usage_limit, x.once_per_customer, x.starts_at, x.ends_at, x.active,
  x.combines_product, x.combines_order, x.combines_shipping];

const codeTaken = (e: unknown) => /UNIQUE/i.test(String((e as Error)?.message ?? e));

r.post('/new', async (c) => {
  const type = c.req.query('type');
  if (!isType(type)) return c.redirect('/admin/discounts/new', 303);
  const f = await readForm(c, type);
  const opts = await options(c);
  const res = validate(f, knownSets(opts));
  if (!res.ok) return NewPage(c, f, opts, res.error);
  let id: number | undefined;
  try {
    const out = await c.env.DB.prepare(INSERT + ' RETURNING id').bind(...rowBinds(res.row), Date.now()).first<{ id: number }>();
    id = out?.id;
  } catch (e) {
    if (codeTaken(e)) return NewPage(c, f, opts, `The code ${res.row.code} is already in use.`);
    throw e;
  }
  await logActivity(c, `discount created: ${id} (${res.row.method} ${res.row.type})`);
  flash(c, 'ok', res.row.code ? `Discount saved. Code: ${res.row.code}` : 'Discount saved.');
  return c.redirect(`/admin/discounts/${id}`, 303);
});

// ── Edit ────────────────────────────────────────────────────────────────
async function load(c: Context<AppEnv>): Promise<Discount | null> {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id < 1) return null;
  const row = await c.env.DB.prepare('SELECT * FROM discounts WHERE id = ?1').bind(id).first();
  return row ? rowToDiscount(row) : null;
}

const EditPage = async (c: Context<AppEnv>, d: Discount, f: Form, opts: Options, error?: string) => {
  const u = (await usage(c, d.id)).get(d.id);
  const { results: recent } = await c.env.DB.prepare(
    `SELECT r.order_id, r.amount_cents, r.created_at, o.status FROM discount_redemptions r JOIN orders o ON o.id = r.order_id
     WHERE r.discount_id = ?1 ORDER BY r.created_at DESC LIMIT 10`,
  ).bind(d.id).all<{ order_id: string; amount_cents: number; created_at: number; status: string }>();
  const st = discountStatus(d);
  return render(c, d.code ?? d.title, 'discounts', (
    <div class="page">
      <PageHeader title={d.code ?? d.title} back="/admin/discounts" sub={describe(d)}>
        <span class={`badge ${STATUS_BADGE[st][0]}`}>{STATUS_BADGE[st][1]}</span>
      </PageHeader>
      {error ? <div class="flash flash-err" role="alert">{error}</div> : null}
      <div class="cols">
        <form method="post" action={`/admin/discounts/${d.id}`}>
          <Fields f={f} opts={opts} isNew={false} />
          <div class="save-bar"><button class="btn btn-primary" type="submit">Save</button></div>
        </form>
        <div>
          <div class="card">
            <div class="card-h"><h2>Summary</h2></div>
            <p class="mt-0">{describe(d)}</p>
            <ul class="muted" style="padding-left:18px;margin:0">
              <li>{d.method === 'code' ? 'Code at checkout' : 'Applies on its own'}</li>
              {d.minKind === 'amount' ? <li>Minimum purchase {money(d.minValue)}</li> : d.minKind === 'quantity' ? <li>Minimum {d.minValue} items</li> : null}
              {d.usageLimit !== null ? <li>Limit of {d.usageLimit} uses in total</li> : null}
              {d.oncePerCustomer ? <li>One use per customer</li> : null}
              <li>{combinesText(d) ? `Combines with ${combinesText(d)}` : 'Doesn’t combine with other discounts'}</li>
              <li>From {fmtDate(d.startsAt)}{d.endsAt ? ` to ${fmtDate(d.endsAt)}` : ''}</li>
            </ul>
            <div class="spread" style="margin-top:14px"><span class="muted">Used</span><b>{u?.n ?? 0}{d.usageLimit !== null ? ` / ${d.usageLimit}` : ''}</b></div>
            <div class="spread"><span class="muted">Total discounted</span><b>{money(u?.cents ?? 0)}</b></div>
          </div>
          {recent?.length ? (
            <div class="card">
              <div class="card-h"><h2>Recent orders</h2></div>
              {recent.map((x) => (
                <div class="spread" style="padding:4px 0">
                  <a class="mono" href={`/admin/orders/${x.order_id}`}>{x.order_id}</a>
                  <span class={x.status === 'cancelled' || x.status === 'expired' ? 'subtle' : 'muted'}>−{money(x.amount_cents)}{x.status === 'cancelled' || x.status === 'expired' ? ` (${x.status})` : ''}</span>
                </div>
              ))}
            </div>
          ) : null}
          <div class="card">
            <div class="card-h"><h2>{d.active ? 'Disable' : 'Enable'}</h2></div>
            <form method="post" action={`/admin/discounts/${d.id}/toggle`}><button class="btn" type="submit">{d.active ? 'Disable discount' : 'Enable discount'}</button></form>
          </div>
          <div class="card">
            <div class="card-h"><h2>Delete</h2></div>
            <p class="muted mt-0">Orders that used it keep the discount they got.</p>
            <form method="post" action={`/admin/discounts/${d.id}/delete`} data-confirm={`Delete ${d.code ?? d.title}?`}><button class="btn btn-danger" type="submit">Delete discount</button></form>
          </div>
        </div>
      </div>
    </div>
  ));
};

r.get('/:id', async (c) => {
  const d = await load(c);
  if (!d) return c.notFound();
  return EditPage(c, d, toForm(d), await options(c));
});

r.post('/:id', async (c) => {
  const d = await load(c);
  if (!d) return c.notFound();
  const f = await readForm(c, d.type);
  const opts = await options(c);
  const res = validate(f, knownSets(opts));
  if (!res.ok) return EditPage(c, d, f, opts, res.error);
  const x = res.row;
  try {
    await c.env.DB.prepare(
      `UPDATE discounts SET method = ?1, code = ?2, title = ?3, value_kind = ?4, value = ?5, targets = ?6, buy_targets = ?7, buy_qty = ?8, get_qty = ?9,
         max_uses_per_order = ?10, min_kind = ?11, min_value = ?12, usage_limit = ?13, once_per_customer = ?14, starts_at = ?15, ends_at = ?16, active = ?17,
         updated_at = ?18, combines_product = ?20, combines_order = ?21, combines_shipping = ?22 WHERE id = ?19`,
    ).bind(x.method, x.code, x.title, x.value_kind, x.value, x.targets, x.buy_targets, x.buy_qty, x.get_qty, x.max_uses_per_order, x.min_kind, x.min_value,
      x.usage_limit, x.once_per_customer, x.starts_at, x.ends_at, x.active, Date.now(), d.id,
      x.combines_product, x.combines_order, x.combines_shipping).run();
  } catch (e) {
    if (codeTaken(e)) return EditPage(c, d, f, opts, `The code ${x.code} is already in use.`);
    throw e;
  }
  await logActivity(c, `discount edited: ${d.id}`);
  flash(c, 'ok', 'Saved.');
  return c.redirect(`/admin/discounts/${d.id}`, 303);
});

r.post('/:id/toggle', async (c) => {
  const d = await load(c);
  if (!d) return c.notFound();
  await c.env.DB.prepare('UPDATE discounts SET active = ?1, updated_at = ?2 WHERE id = ?3').bind(d.active ? 0 : 1, Date.now(), d.id).run();
  await logActivity(c, `discount ${d.active ? 'disabled' : 'enabled'}: ${d.id}`);
  flash(c, 'ok', d.active ? 'Discount disabled.' : 'Discount enabled.');
  return c.redirect(`/admin/discounts/${d.id}`, 303);
});

r.post('/:id/delete', async (c) => {
  const d = await load(c);
  if (!d) return c.notFound();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM discount_redemptions WHERE discount_id = ?1').bind(d.id),
    c.env.DB.prepare('DELETE FROM discounts WHERE id = ?1').bind(d.id),
  ]);
  await logActivity(c, `discount deleted: ${d.id}`);
  flash(c, 'ok', `${d.code ?? d.title} deleted.`);
  return c.redirect('/admin/discounts', 303);
});

export default r;

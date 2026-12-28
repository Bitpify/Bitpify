// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv, OrderView } from '../../types';
import { loadProducts, purchaseKeys, resolveKey } from '../../core/catalog';
import { readStockFor } from '../../core/bundles';
import { MAX_ORDER_QTY } from '../../core/quantityRules';
import { leftText } from '../../core/locations';
import { readAllStock } from '../../core/stock';
import { flash } from '../../lib/auth';
import { cancelChange, changeBlocked, createChange, quoteChange, refreshChange, type ChangeInput, type ChangeQuote } from '../../lib/orderEdits';
import { getLines, getOrder, invoiceTotal } from '../../lib/orders';
import { isOwner } from '../../lib/permissions';
import { money, str } from '../../lib/util';
import { AddonDefs, AddonFields, LineQuantity, readPicks, readQuantity } from '../../views/addonForm';
import { PageHeader } from '../../views/ui';
import { logActivity, render, who } from './common';

/** Changing the items of a paid order (lib/orderEdits.ts). Owner only. Mounted at /admin/orders ahead of the order pages. */
const r = new Hono<AppEnv>();
const ADD_ROWS = 3;

type Body = Record<string, unknown>;

// lib/permissions.ts already keeps staff out; this holds even if that rule changes.
r.use('/:id/change/*', async (c, next) => (isOwner(c.var.admin) ? next() : c.text('Only the owner can change a paid order.', 403)));
r.use('/:id/change', async (c, next) => (isOwner(c.var.admin) ? next() : c.text('Only the owner can change a paid order.', 403)));

async function formPage(c: Context<AppEnv>, o: OrderView, values: Body, preview?: ChangeQuote) {
  const [lines, products, stock, near] = await Promise.all([getLines(c.env.DB, o.id), loadProducts(c.env.DB), readAllStock(c.env.DB), readStockFor(c.env.DB, o.id)]);
  // With several locations: what can ship to this buyer, and what is only elsewhere.
  const left = (key: string) => (near ? near[key] ?? 0 : stock[key] ?? 0);
  const far = (key: string) => (stock[key] ?? 0) > left(key);
  const inOrder = new Set(lines.map((l) => l.slug));
  const addable = products.filter((p) => p.status !== 'archived' && p.kind === 'physical' && !p.giftCard && !p.preorderNote && !p.pwyw).flatMap((p) => purchaseKeys(p).flatMap((key) => {
    const item = resolveKey(p, key);
    return item ? [{ key, label: `${p.name}${item.title ? ` — ${item.title}` : ''}`, price: item.priceCents, stock: left(key), far: far(key), draft: p.status === 'draft', addons: !!p.addons?.length }] : [];
  })).filter((x) => !inOrder.has(x.key) || x.addons);
  const v = (k: string) => String(values[k] ?? '');
  const elsewhere = lines.some((l) => far(l.slug)) || addable.some((x) => x.far);
  return render(c, `Change items ${o.id}`, 'orders', (
    <form class="page-narrow" method="post" action={`/admin/orders/${o.id}/change`} data-nosavebar>
      <PageHeader title="Change items" back={`/admin/orders/${o.id}`} sub={`${o.id} · paid ${money(invoiceTotal(o))}, not shipped`} />
      <div class="card">
        <h2 class="mb-8">Items</h2>
        <p class="muted mt-0">Set a quantity to 0 to remove a line. Lines already on the order keep their price; added products use today's price. Shipping and any tip stay as they are.</p>
        <div class="lines">
          {lines.map((l) => (
            <div class="line">
              <div class="flex-1"><div class="fw-6">{l.name}</div><div class="muted">{money(l.unit_price_cents)} each</div></div>
              <LineQuantity l={l} max={MAX_ORDER_QTY} values={values} />
              <span class="subtle" style="min-width:110px;text-align:right">{leftText(stock[l.slug] ?? 0, near ? left(l.slug) : null)}</span>
            </div>
          ))}
        </div>
        {elsewhere ? <p class="hint">Elsewhere: in stock at locations that don’t ship to this buyer’s country. Move units on the <a href="/admin/stock">Inventory</a> page, or change where a location ships to in <a href="/admin/settings/locations">Locations</a>.</p> : null}
        <div class="card-section">
          <h3 class="mb-8">Add products</h3>
          <AddonDefs products={products} />
          {Array.from({ length: ADD_ROWS }, (_, i) => (
            <>
            <div class="row">
              <div class="field" style="flex:3"><label for={`c-key-${i}`}>Product {i + 1}</label>
                <select id={`c-key-${i}`} name={`key_${i}`}><option value="">—</option>{addable.map((x) => <option value={x.key} selected={v(`key_${i}`) === x.key} disabled={!x.stock}>{x.label} · {money(x.price)} · {x.stock ? `${x.stock} in stock` : x.far ? 'none for this buyer' : 'sold out'}{x.draft ? ' · draft' : ''}</option>)}</select></div>
              <div class="field flex-1"><label for={`c-qty-${i}`}>Quantity</label><input id={`c-qty-${i}`} type="number" name={`add_${i}`} value={v(`add_${i}`) || '1'} min={1} max={MAX_ORDER_QTY} /></div>
            </div>
            <AddonFields prefix={`ad_${i}`} item={`c-key-${i}`} values={values} />
            </>
          ))}
        </div>
      </div>
      {preview ? (
        <div class="card" data-change-preview>
          <h2 class="mb-8">What happens</h2>
          <dl class="kv">
            <dt>Now</dt><dd>{preview.before}</dd>
            <dt>After</dt><dd>{preview.after}</dd>
            {preview.dutyCents ? <><dt>Import duties and taxes in it</dt><dd>{money(preview.dutyCents)}</dd></> : null}
            <dt>New order total</dt><dd>{money(preview.valueCents)}</dd>
            <dt>Already paid</dt><dd>{money(preview.paidCents)}</dd>
            {preview.dueCents ? <><dt>Buyer pays</dt><dd><b>{money(preview.dueCents)}</b></dd></> : <><dt>Owed to the buyer</dt><dd><b>{money(preview.owedCents)}</b></dd></>}
          </dl>
          <p class="hint">
            {preview.dueCents
              ? 'The extra stock is held and the buyer is emailed a Bitcoin invoice for the difference. The order can’t ship until it is paid. The items change when it is paid; if the invoice runs out, or you cancel the change, the order stays as it is now.'
              : `The items and stock change at once.${preview.owedCents ? ' Then send the amount owed with Refunds on the order page.' : ''}`}
          </p>
          {preview.dueCents ? null : <label class="check"><input type="checkbox" name="notify" value="1" checked /> Email the buyer about the change</label>}
          <input type="hidden" name="expect_due" value={String(preview.dueCents)} />
          <input type="hidden" name="expect_owed" value={String(preview.owedCents)} />
          <input type="hidden" name="expect_value" value={String(preview.valueCents)} />
          <input type="hidden" name="seen" value={String(preview.seen)} />
        </div>
      ) : null}
      <div class="save-bar">
        <a class="btn" href={`/admin/orders/${o.id}`}>Cancel</a>
        <button class={`btn ${preview ? '' : 'btn-primary'}`} type="submit" name="step" value="preview">Check the price</button>
        {preview ? <button class="btn btn-primary" type="submit" name="step" value="confirm">Confirm change</button> : null}
      </div>
    </form>
  ));
}

const back = (c: Context<AppEnv>, id: string) => c.redirect(`/admin/orders/${id}`, 303);

r.get('/:id/change', async (c) => {
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o) return c.notFound();
  const blocked = await changeBlocked(c.env.DB, o);
  if (blocked) { flash(c, 'err', blocked); return back(c, o.id); }
  return formPage(c, o, {});
});

r.post('/:id/change', async (c) => {
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o) return c.notFound();
  const b = await c.req.parseBody();
  const num = (x: unknown, otherwise: number) => (x === undefined || String(x).trim() === '' ? otherwise : Number(x));
  const input: ChangeInput = {
    quantities: (await getLines(c.env.DB, o.id)).map((l) => readQuantity(b, l)),
    add: Array.from({ length: ADD_ROWS }, (_, i) => ({ slug: str(b[`key_${i}`], 100), quantity: num(b[`add_${i}`], 1), picks: readPicks(b, `ad_${i}`) })).filter((l) => l.slug),
  };
  const q = await quoteChange(c.env.DB, o, input);
  if (!q.ok) {
    // A double submit of a change that went through lands here: the order page says where it stands.
    if (b.step === 'confirm') { flash(c, 'err', q.error); return back(c, o.id); }
    c.set('flash', { kind: 'err', msg: q.error });
    return formPage(c, o, b);
  }
  if (b.step !== 'confirm') return formPage(c, o, b, q.quote);
  const res = await createChange(c.env, c.var.settings, o, {
    ...input, author: who(c), notify: !!b.notify,
    expect: { dueCents: Number(b.expect_due), owedCents: Number(b.expect_owed), valueCents: Number(b.expect_value), seen: Number(b.seen) },
  });
  if (!res.ok) { c.set('flash', { kind: 'err', msg: res.error }); return formPage(c, (await getOrder(c.env.DB, o.id))!, b, q.quote); }
  await logActivity(c, `paid order items changed: ${o.id}`);
  flash(c, 'ok', res.dueCents
    ? `Waiting for the buyer to pay ${money(res.dueCents)}${res.emailed ? '; the invoice was emailed' : ''}. The order can’t ship until then.`
    : `Items changed${res.emailed ? ' and the buyer was emailed' : ''}.${res.owedCents ? ` ${money(res.owedCents)} is owed to the buyer: send it with Refunds below.` : ''}`);
  return back(c, o.id);
});

r.post('/:id/change/cancel', async (c) => {
  const id = c.req.param('id');
  const res = await cancelChange(c.env, c.var.settings, id, who(c));
  if (res.ok) await logActivity(c, `waiting order change cancelled: ${id}`);
  flash(c, res.ok ? 'ok' : 'err', res.ok ? 'Change cancelled. The order is as before.' : res.error);
  return back(c, id);
});

export default r;

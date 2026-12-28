// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { AddonDefs, AddonFields, readPicks } from '../../views/addonForm';
import { addonLines } from '../../lib/addons';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv, OrderView } from '../../types';
import { loadProducts, purchaseKeys, resolveKey } from '../../core/catalog';
import { formatShipDate, readBackorderDates, today } from '../../core/backorders';
import { readAllStock, RETURN_REASONS, type ReturnReason } from '../../core/stock';
import { flash } from '../../lib/auth';
import { createExchange, OWNER_ONLY, exchangeBlocked, listReturnRows, quoteExchange, receiveExchange, returnedPieces, type ExchangeRequest, type Quote } from '../../lib/exchanges';
import { addEvent, getLines, getOrder } from '../../lib/orders';
import { isOwner } from '../../lib/permissions';
import { money, str } from '../../lib/util';
import { Banner, PageHeader } from '../../views/ui';
import { render, who } from './common';

/** Exchanges in returns (lib/exchanges.ts). Mounted at /admin/orders ahead of the order pages. */
const r = new Hono<AppEnv>();
const NEW_ROWS = 4;

type Body = Record<string, unknown>;

async function formPage(c: Context<AppEnv>, o: OrderView, values: Body, preview?: Quote) {
  const [lines, rows, products, stock, request, backorder] = await Promise.all([
    getLines(c.env.DB, o.id),
    listReturnRows(c.env.DB, o.id),
    loadProducts(c.env.DB),
    readAllStock(c.env.DB),
    c.env.DB.prepare("SELECT note, want FROM return_requests WHERE order_id = ?1 AND status = 'open'").bind(o.id).first<{ note: string; want: string }>(),
    readBackorderDates(c.env.DB),
  ]);
  const gone = returnedPieces(rows);
  const choices = products.filter((p) => p.status !== 'archived' && p.kind === 'physical').flatMap((p) => purchaseKeys(p).flatMap((key) => {
    const item = resolveKey(p, key);
    return item ? [{ key, label: `${p.name}${item.title ? ` — ${item.title}` : ''}`, price: item.priceCents, stock: stock[key] ?? 0, draft: p.status === 'draft', backorder: backorder[key] >= today() ? backorder[key] : null }] : [];
  }));
  const v = (k: string) => String(values[k] ?? '');
  return render(c, `Exchange ${o.id}`, 'orders', (
    <form class="page-narrow" method="post" action={`/admin/orders/${o.id}/exchange`} data-nosavebar>
      <PageHeader title="Exchange items" back={`/admin/orders/${o.id}`} sub={o.id} />
      {request?.want === 'exchange' ? <Banner tone="info" title="The buyer asked for an exchange.">{request.note ? <q>{request.note}</q> : 'They did not say which item they want instead.'}</Banner> : null}
      <div class="card">
        <h2 class="mb-8">Items coming back</h2>
        <div class="lines">
          {lines.filter((l) => !l.digital).map((l) => {
            const left = Math.max(0, l.quantity - (gone.get(l.slug) ?? 0));
            return (
              <div class="line">
                <div class="flex-1"><div class="fw-6">{l.name}</div>{addonLines(l).map((x) => <div class="subtle">{x}</div>)}<div class="muted">{money(l.unit_price_cents)} each · bought {l.quantity}</div></div>
                <input type="number" name={`ret_${l.slug}`} value={v(`ret_${l.slug}`) || '0'} min={0} max={left} disabled={!left} style="width:80px" aria-label={`Returned quantity of ${l.name}`} />
                <span class="muted">of {left}</span>
              </div>
            );
          })}
        </div>
        {lines.some((l) => l.addon_cents) ? <p class="hint">The credit is for the products. What the buyer paid for extras is not part of it: give it back with Refunds on the order if you want to.</p> : null}
        <div class="card-section">
          <h3 class="mb-8">Send instead</h3>
          <AddonDefs products={products} />
          {Array.from({ length: NEW_ROWS }, (_, i) => (
            <>
            <div class="row">
              <div class="field" style="flex:3"><label for={`x-key-${i}`}>Replacement {i + 1}</label>
                <select id={`x-key-${i}`} name={`key_${i}`}><option value="">—</option>{choices.map((x) => <option value={x.key} selected={v(`key_${i}`) === x.key} disabled={!x.stock && !x.backorder}>{x.label} · {money(x.price)} · {x.stock ? `${x.stock} in stock` : x.backorder ? `backorder, ships by ${formatShipDate(x.backorder, 'en-GB')}` : 'sold out'}{x.draft ? ' · draft' : ''}</option>)}</select></div>
              <div class="field flex-1"><label for={`x-qty-${i}`}>Quantity</label><input id={`x-qty-${i}`} type="number" name={`qty_${i}`} value={v(`qty_${i}`) || '1'} min={1} max={100} /></div>
            </div>
            <AddonFields prefix={`ad_${i}`} item={`x-key-${i}`} values={values} />
            </>
          ))}
        </div>
        <div class="card-section row">
          <div class="field"><label for="x-reason">Reason</label><select id="x-reason" name="reason">{Object.entries(RETURN_REASONS).map(([k, label]) => <option value={k} selected={v('reason') === k}>{label}</option>)}</select></div>
          <div class="field flex-1"><label for="x-note">Note</label><input id="x-note" type="text" name="note" maxlength={1000} value={v('note')} placeholder="Optional" /></div>
        </div>
        {isOwner(c.var.admin) ? <label class="check"><input type="checkbox" name="waive" value="1" checked={!!values.waive} /> Waive any price difference the buyer would pay (for example the same item in another size, bought with a discount)</label> : null}
      </div>
      {preview ? (
        <div class="card">
          <h2 class="mb-8">What happens</h2>
          <dl class="kv">
            <dt>Comes back</dt><dd>{preview.returned.map((l) => `${l.quantity}× ${l.name}`).join(', ')} · the buyer paid {money(preview.returnedCents)}</dd>
            <dt>Sent instead</dt><dd>{preview.replacement.map((l) => `${l.quantity}× ${l.name}`).join(', ')} · {money(preview.goodsCents)} at today’s prices, free shipping</dd>
            <dt>Buyer pays</dt><dd><b>{money(preview.dueCents)}</b></dd>
            <dt>Left to refund to the buyer</dt><dd><b>{money(preview.refundCents)}</b></dd>
          </dl>
          <p class="hint">
            {preview.dueCents
              ? 'Stock is held and the buyer gets a Bitcoin invoice for the difference. The replacement can ship only once it is paid; if the invoice runs out, the stock goes back and the exchange is cancelled.'
              : isOwner(c.var.admin) ? 'Stock is held and the replacement order is ready to ship right away. The buyer is emailed.' : ''}
            {preview.refundCents ? ' Send the difference with Refunds on this order.' : ''}
          </p>
          <input type="hidden" name="expect_due" value={String(preview.dueCents)} />
          <input type="hidden" name="expect_credit" value={String(preview.creditCents)} />
          <input type="hidden" name="seen" value={String(preview.seen)} />
          {!preview.dueCents && !isOwner(c.var.admin) ? <Banner tone="warn" title="The owner has to confirm this one.">{OWNER_ONLY}</Banner> : null}
        </div>
      ) : null}
      <div class="save-bar">
        <a class="btn" href={`/admin/orders/${o.id}`}>Cancel</a>
        <button class={`btn ${preview ? '' : 'btn-primary'}`} type="submit" name="step" value="preview">Check the price</button>
        {preview && (preview.dueCents || isOwner(c.var.admin)) ? <button class="btn btn-primary" type="submit" name="step" value="confirm">Confirm exchange</button> : null}
      </div>
    </form>
  ));
}

r.get('/:id/exchange', async (c) => {
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o) return c.notFound();
  const blocked = await exchangeBlocked(c.env.DB, o);
  if (blocked) { flash(c, 'err', blocked); return c.redirect(`/admin/orders/${o.id}`, 303); }
  return formPage(c, o, {});
});

r.post('/:id/exchange', async (c) => {
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o) return c.notFound();
  const b = await c.req.parseBody();
  const waive = !!b.waive && isOwner(c.var.admin);
  const input: ExchangeRequest = {
    returned: (await getLines(c.env.DB, o.id)).map((l) => ({ slug: l.slug, quantity: Number(b[`ret_${l.slug}`] ?? 0) || 0 })),
    replacement: Array.from({ length: NEW_ROWS }, (_, i) => ({ slug: str(b[`key_${i}`], 100), quantity: Math.floor(Number(b[`qty_${i}`]) || 0), picks: readPicks(b, `ad_${i}`) })).filter((l) => l.slug),
    waive,
  };
  const values = { ...b, waive: waive ? '1' : '' };
  const q = await quoteExchange(c.env.DB, c.var.settings, o, input);
  if (!q.ok) { c.set('flash', { kind: 'err', msg: q.error }); return formPage(c, o, values); }
  if (b.step !== 'confirm') return formPage(c, o, values, q.quote);
  const res = await createExchange(c.env, c.var.settings, o, {
    ...input, reason: str(b.reason, 30) as ReturnReason, note: str(b.note, 1000), author: who(c), owner: isOwner(c.var.admin),
    expect: { dueCents: Number(b.expect_due), creditCents: Number(b.expect_credit), seen: Number(b.seen) },
  }, c.executionCtx);
  if (!res.ok) { c.set('flash', { kind: 'err', msg: res.error }); return formPage(c, o, values, q.quote); }
  if (!res.quote.dueCents) {
    flash(c, 'ok', `Exchange set up. This replacement order is ready to ship${res.emailed ? '; the buyer was emailed' : ''}.${res.quote.refundCents ? ` Then refund ${money(res.quote.refundCents)} on order ${o.id}.` : ''}`);
  } else if (res.invoiced) {
    flash(c, 'ok', `Exchange set up. The buyer has to pay ${money(res.quote.dueCents)} before it can ship.`);
  } else {
    flash(c, 'err', `Exchange set up and stock held, but no invoice was created (${res.invoiceError ?? 'unknown error'}). Send it from this order.`);
  }
  return c.redirect(`/admin/orders/${res.orderId}`, 303);
});

r.post('/:id/exchange/:rid/receive', async (c) => {
  const id = c.req.param('id');
  const b = await c.req.parseBody();
  const restock = !!b.restock;
  const done = await receiveExchange(c.env.DB, id, Number(c.req.param('rid')) || 0, restock);
  if (done) await addEvent(c.env.DB, id, 'return', `Exchanged items received${restock ? ' and restocked' : ''}, recorded by ${who(c)}`, who(c));
  flash(c, done ? 'ok' : 'err', done ? `Items received${restock ? ' and back in stock' : ''}.` : 'Nothing changed: already recorded, or the exchange was cancelled (record a return instead).');
  return c.redirect(`/admin/orders/${id}`, 303);
});

export default r;

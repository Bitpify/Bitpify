// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { timeText } from '../../core/localDelivery';
import { awaitsBalance, balanceCents, onTerms } from '../../core/deposits';
import { isOwner } from '../../lib/permissions';
import { takeOff } from '../../lib/terms';
import { MAX_ORDER_QTY } from '../../core/quantityRules';
import { AddonDefs, AddonFields, LineQuantity, readPicks, readQuantity } from '../../views/addonForm';
import { addonLines, addonNames, lineTotal } from '../../lib/addons';
import { orderSealKeys } from '../../lib/pii';
import { BITPIFY_FAVICON } from '../../views/brand';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv, OrderLine, OrderView } from '../../types';
import { flash } from '../../lib/auth';
import { loadProducts, purchaseKeys, resolveKey } from '../../core/catalog';
import { loadPolicies } from '../../core/content';
import { renderMarkdown } from '../../core/markdown';
import { formatRate } from '../../core/vat';
import { orderTax, singleRate, stampedTerms, taxLinesOf } from '../../core/orderTax';
import { reverseNote, vatRows } from '../../lib/taxView';
import { formatShipDate, readBackorderDates, today } from '../../core/backorders';
import { readStockFor } from '../../core/bundles';
import { leftText, lineStockText, orderStockAt, type OrderStockAt } from '../../core/locations';
import { editReservedOrder, readAllStock, recordReturn, RETURN_REASONS, StockError, type ReserveLineInput, type ReturnReason } from '../../core/stock';
import { addOrderTags, orderTagsOf, removeOrderTags } from '../../lib/orderTags';
import { MAX_TAGS_PER_ORDER, parseOrderTags } from '../../core/orderTags';
import { appOfShop, noRefundMessage } from '../../lib/paymentApp';
import type { PaymentApp } from '../../core/paymentApps';
import { canRefund, canRefundToBalance, exchangedCents, giftContext, isInterruptedRefund, issueCardRefund, issueCreditRefund, issueRefund, listRefunds, refundedCents, refundLeft, releaseInterruptedRefund, type GiftContext, type RefundRow } from '../../lib/refunds';
import { listReturnRows, returnedPieces } from '../../lib/exchanges';
import { tenderOfOrder } from '../../core/ledger';
import { owedCents, pendingChange } from '../../lib/orderEdits';
import { addEvent, closeOrder, getLines, getOrder, invoiceTotal, ORDER_SELECT, orderValue } from '../../lib/orders';
import { openOrders } from '../../lib/pii';
import { dutyOnDelivery } from '../../core/duties';
import { chosenAmountText, fmtDate, money, moneyOn, parseMoney, str } from '../../lib/util';
import { AddressBlock, Banner, Icon, PageHeader, orderAddress } from '../../views/ui';
import { logAccess, render, who } from './common';
import { orderDiscounts } from '../../core/discounts';

/**
 * Order tools (Shopify: edit order, returns, packing slips, bulk actions).
 * Mounted at /admin/orders ahead of the order pages.
 */
const r = new Hono<AppEnv>();
const ID_RE = /^[A-Z]{2,8}-\d{8}-[a-f0-9]{8}$/;
const MAX_BULK = 100;

const load = (c: Context<AppEnv>) => getOrder(c.env.DB, c.req.param('id')!);
const back = (c: Context<AppEnv>, id: string) => c.redirect(`/admin/orders/${id}`, 303);

// ── Edit an order request (before the invoice) ──────────────────────────
r.get('/:id/edit', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  if (o.status !== 'reserved') { flash(c, 'err', 'Only order requests that haven’t been invoiced can be edited.'); return back(c, o.id); }
  if (o.channel === 'pos') { flash(c, 'err', 'A counter sale can’t be edited. Cancel it at the till and ring it up again.'); return back(c, o.id); }
  const [lines, products, stock, near, backorder] = await Promise.all([getLines(c.env.DB, o.id), loadProducts(c.env.DB), readAllStock(c.env.DB), readStockFor(c.env.DB, o.id), readBackorderDates(c.env.DB)]);
  // With several locations: what can ship to this buyer, and what is only elsewhere.
  const left = (key: string) => (near ? near[key] ?? 0 : stock[key] ?? 0);
  const far = (key: string) => (stock[key] ?? 0) > left(key);
  const inOrder = new Set(lines.map((l) => l.slug));
  const addable = products.filter((p) => p.status !== 'archived').flatMap((p) => purchaseKeys(p).flatMap((key) => {
    // A product priced in BTC can't be added while there is no BTC rate.
    const item = resolveKey(p, key);
    if (!item) return [];
    return [{ key, label: `${p.name}${item.title ? ` — ${item.title}` : ''}`, price: item.priceCents, stock: left(key), far: far(key), draft: p.status === 'draft', addons: !!p.addons?.length, backorder: p.kind === 'physical' && backorder[key] >= today() ? backorder[key] : null }];
  })).filter((x) => !inOrder.has(x.key) || x.addons);
  const elsewhere = lines.some((l) => far(l.slug)) || addable.some((x) => x.far);
  return render(c, `Edit ${o.id}`, 'orders', (
    <form class="page-narrow" method="post" action={`/admin/orders/${o.id}/edit`}>
      <PageHeader title="Edit order" back={`/admin/orders/${o.id}`} sub={`${o.id} · before the invoice is sent`} />
      <div class="card">
        <h2 class="mb-8">Items</h2>
        <p class="muted mt-0">Set a quantity to 0 to remove a line. Lines already in the order keep the price the buyer saw; added ones use today's price. Stock is moved when you save.</p>
        <div class="lines">
          {lines.map((l) => (
            <div class="line">
              <div class="flex-1"><div class="fw-6">{l.name}</div><div class="muted mono">{l.slug}</div></div>
              <div class="muted">{money(l.unit_price_cents)} ×</div>
              <LineQuantity l={l} max={MAX_ORDER_QTY} />
              <span class="subtle" style="min-width:110px;text-align:right">{leftText(stock[l.slug] ?? 0, near ? left(l.slug) : null)}{backorder[l.slug] >= today() ? ', then backorder' : ''}</span>
            </div>
          ))}
        </div>
        {elsewhere ? <p class="hint">Elsewhere: in stock at locations that don’t ship to this buyer’s country. Move units on the <a href="/admin/stock">Inventory</a> page, or change where a location ships to in <a href="/admin/settings/locations">Locations</a>.</p> : null}
        {addable.length ? (
          <div class="card-section">
            <h3 class="mb-8">Add a product</h3>
            <div class="row">
              <div class="field" style="flex:3"><label for="e-add">Product</label>
                <select id="e-add" name="add_key"><option value="">—</option>{addable.map((x) => <option value={x.key} disabled={!x.stock && !x.backorder}>{x.label} · {money(x.price)} · {x.stock ? `${x.stock} in stock` : x.backorder ? `backorder, ships by ${formatShipDate(x.backorder, 'en-GB')}` : x.far ? 'none for this buyer' : 'sold out'}{x.draft ? ' · draft' : ''}</option>)}</select></div>
              <div class="field flex-1"><label for="e-qty">Quantity</label><input id="e-qty" type="number" name="add_qty" value="1" min={1} max={MAX_ORDER_QTY} /></div>
            </div>
            <AddonFields prefix="ad" item="e-add" />
            <AddonDefs products={products} />
          </div>
        ) : null}
        <div class="card-section">
          <label class="check"><input type="checkbox" name="notify_note" value="1" /> Add a note to the timeline that the buyer agreed to the change</label>
        </div>
      </div>
      {o.discount_cents ? <p class="hint">The discount ({o.discount_title}, {money(o.discount_cents)}) is kept, capped at the new subtotal.</p> : null}
      <div class="save-bar"><a class="btn" href={`/admin/orders/${o.id}`}>Cancel</a><button class="btn btn-primary" type="submit">Save changes</button></div>
    </form>
  ));
});

r.post('/:id/edit', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  const b = await c.req.parseBody();
  const lines = await getLines(c.env.DB, o.id);
  const next: ReserveLineInput[] = lines.map((l) => readQuantity(b, l)).map((l) => ({ ...l, quantity: Math.max(0, Math.floor(l.quantity) || 0) })).filter((l) => l.quantity > 0);
  const add = str(b.add_key, 100);
  if (add) {
    const q = Math.floor(Number(b.add_qty) || 0);
    if (q < 1) { flash(c, 'err', 'Enter a quantity for the product you add.'); return c.redirect(`/admin/orders/${o.id}/edit`, 303); }
    const addons = [{ units: q, picks: readPicks(b, 'ad') }];
    // A line that stays gets more pieces, with extras of their own; a line set to 0 in the same edit does not come back at its old price.
    const has = next.findIndex((l) => l.slug === add);
    if (has >= 0) next[has] = { ...next[has], quantity: next[has].quantity + q, addons };
    else if (lines.some((l) => l.slug === add)) { flash(c, 'err', 'That item is already on the order: change its quantity instead.'); return c.redirect(`/admin/orders/${o.id}/edit`, 303); }
    else next.push({ slug: add, quantity: q, addons });
  }
  if (!next.length) { flash(c, 'err', 'An order needs at least one item. To drop it, cancel the order instead.'); return c.redirect(`/admin/orders/${o.id}/edit`, 303); }
  const words = (list: OrderLine[]) => list.map((l) => `${l.quantity}× ${l.name}${addonNames(l.addons)}`).join(', ');
  const before = words(lines);
  try {
    const res = await editReservedOrder(c.env.DB, o.id, next, orderSealKeys());
    const after = words(await getLines(c.env.DB, o.id));
    await addEvent(c.env.DB, o.id, 'edit', `Order edited by ${who(c)}: ${before} → ${after}. New total ${money(res.totalCents)}${b.notify_note ? ' (buyer agreed)' : ''}.`, who(c));
    flash(c, 'ok', 'Order updated; stock moved.');
    return back(c, o.id);
  } catch (e) {
    flash(c, 'err', e instanceof StockError ? (e.code === 'unavailable' ? `Not enough stock${e.slug ? ` for ${e.slug}` : ''}.` : e.message) : 'The edit failed; nothing changed.');
    return c.redirect(`/admin/orders/${o.id}/edit`, 303);
  }
});

// ── Tags ────────────────────────────────────────────────────────────────
export const loadOrderTags = (c: Context<AppEnv>, id: string) => orderTagsOf(c.env.DB, id);

export const TagsCard = ({ o, tags }: { o: OrderView; tags: string[] }) => (
  <div class="card">
    <h2 class="mb-8">Tags</h2>
    {tags.length ? (
      <div class="hstack" style="flex-wrap:wrap">
        {tags.map((t) => (
          <form class="inline" method="post" action={`/admin/orders/${o.id}/tags/remove`}>
            <input type="hidden" name="tag" value={t} />
            <span class="chip"><a href={`/admin/orders?tag=${encodeURIComponent(t)}`} style="color:inherit">{t}</a><button class="chip-x" type="submit" aria-label={`Remove tag ${t}`}>×</button></span>
          </form>
        ))}
      </div>
    ) : <p class="muted m-0">No tags yet.</p>}
    {tags.length < MAX_TAGS_PER_ORDER ? (
      <form method="post" action={`/admin/orders/${o.id}/tags`} class="mt-12">
        <div class="field"><label for="tag-add">Add tags</label><input id="tag-add" type="text" name="tags" maxlength={200} placeholder="gift, call back" /><span class="hint">Separate with commas. For your own filing; buyers never see them.</span></div>
        <button class="btn" type="submit">Add</button>
      </form>
    ) : <p class="subtle m-0">The limit is {MAX_TAGS_PER_ORDER} tags per order.</p>}
  </div>
);

r.post('/:id/tags', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  const tags = parseOrderTags((await c.req.parseBody()).tags);
  if (!tags.length) { flash(c, 'err', 'Type a tag, like "gift".'); return back(c, o.id); }
  const n = await addOrderTags(c.env.DB, [o.id], tags);
  flash(c, n ? 'ok' : 'err', n ? `Added ${n} tag${n === 1 ? '' : 's'}.` : 'Nothing added: those tags are already on this order, or the limit is reached.');
  return back(c, o.id);
});

r.post('/:id/tags/remove', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  await removeOrderTags(c.env.DB, [o.id], parseOrderTags((await c.req.parseBody()).tag));
  return back(c, o.id);
});

// ── Refunds (BTCPay pull payment) ───────────────────────────────────────
export const loadRefunds = (c: Context<AppEnv>, id: string) => listRefunds(c.env.DB, id);
export { giftContext };

export const loadExchanged = (c: Context<AppEnv>, id: string) => exchangedCents(c.env.DB, id);
/** Refunds card: what was refunded, what is left, and (owner only) a form to refund through BTCPay. */

export const RefundsCard = ({ o, rows, owner, app, credit = false, gift, exchanged = 0 }: { o: OrderView; rows: RefundRow[]; owner: boolean; app?: PaymentApp; credit?: boolean; gift?: GiftContext; exchanged?: number }) => {
  // After a change of items made the order cost less than was paid: the forms start with what is still owed.
  const owed = owedCents(o, refundedCents(rows));
  const start = (max: number) => ((owed ? Math.min(owed, max) : max) / 100).toFixed(2);
  // Back to store credit: while the feature is on, and always for an order a balance paid towards.
  const toCredit = (credit || !!o.tender_cents) && canRefundToBalance(o) && invoiceTotal(o) > 0;
  const { total: left, bitcoin, credit: asCredit, card } = refundLeft(o, rows, gift, exchanged);
  const toCard = !!gift?.card && !gift.card.voided && canRefundToBalance(o) && card > 0;
  if (!rows.length && !canRefund(o) && !toCredit && !toCard) return null;
  if (onTerms(o)) return null; // nothing was paid: what is owed is lowered under Payment
  if (awaitsBalance(o)) return (
    <div class="card"><h2 class="mb-8">Refunds</h2><p class="muted m-0">Only the deposit of {money(invoiceTotal(o))} is paid. To give it back, cancel the order first; the refund form then shows here.</p></div>
  );
  return (
    <div class="card">
      <div class="card-h"><h2>Refunds</h2>{left > 0 ? <span class="muted">{money(left)} left to refund</span> : <span class="badge b-ok">{exchanged ? 'Nothing left to refund' : 'Refunded in full'}</span>}</div>
      {owed ? <p class="m-0" data-owed><b>{money(owed)}</b> is owed to the buyer since the items of this order were changed. Send it with the form below.</p> : null}
      {exchanged ? <p class="muted m-0">{money(exchanged)} of this payment went into an exchange and can’t be refunded here.</p> : null}
      {rows.map((x) => (
        <div class="card-section mt-0">
          <div class="spread"><b>{money(x.amount_cents)}</b><span class="muted">{fmtDate(x.created_at)}</span></div>
          <div class="muted">{x.note || 'Refund'}{x.method === 'credit' ? ' · to store credit' : x.method === 'gift' ? ' · to gift card' : x.method === 'owed' ? ', before it was paid' : ''}{x.created_by ? ` · by ${x.created_by}` : ''}</div>
          {x.view_link ? <div class="subtle">Claim link: <a href={x.view_link} rel="noopener noreferrer" target="_blank">open in BTCPay</a>. Approve the payout there once the buyer enters an address.</div> : null}
          {isInterruptedRefund(x) ? (
            <div class="subtle" data-refund-interrupted>
              Interrupted: this refund was counted, but BTCPay's answer was never recorded. Look for a pull payment named "Refund {o.id}" in BTCPay. If there is one, nothing is lost: send its link to the buyer from BTCPay. If there is none, release this amount so it can be refunded again.
              {owner ? (
                <form method="post" action={`/admin/orders/${o.id}/refunds/${x.id}/release`} class="mt-8" data-confirm={`Release ${money(x.amount_cents)}? Only do this if BTCPay has no pull payment for it, or the buyer could be refunded twice.`}>
                  <button class="btn btn-sm" type="submit">Release this amount</button>
                </form>
              ) : null}
            </div>
          ) : null}
        </div>
      ))}
      {!rows.length ? <p class="muted m-0">No refunds yet.</p> : null}
      {owner && canRefund(o) && bitcoin > 0 && app && !app.refunds ? <p class="subtle m-0">{noRefundMessage(app)}</p> : null}
      {owner && canRefund(o) && bitcoin > 0 && !(app && !app.refunds) ? (
        <form method="post" action={`/admin/orders/${o.id}/refund`} class="card-section">
          <div class="row">
            <div class="field"><label for="rf-amount">Refund amount</label><input id="rf-amount" type="text" name="amount" inputmode="decimal" value={start(bitcoin)} /></div>
            <div class="field"><label for="rf-note">Note</label><input id="rf-note" type="text" name="note" maxlength={300} placeholder="Optional" /></div>
          </div>
          <label class="check"><input type="checkbox" name="email" value="1" checked /> Email the buyer the claim link</label>
          <button class="btn" type="submit" data-confirm={`Create a refund in BTCPay? The buyer then enters their own address, and you approve the payout in BTCPay.`}>Refund through BTCPay</button>
        </form>
      ) : null}
      {gift?.lockedCents ? <p class="subtle m-0">This order bought gift cards: {money(gift.lockedCents)} of it can be refunded once they are voided.</p> : null}
      {owner && toCard ? (
        <form method="post" action={`/admin/orders/${o.id}/refund`} class="card-section">
          <input type="hidden" name="method" value="gift" />
          <div class="row">
            <div class="field"><label for="rg-amount">Amount back to gift card ····{gift!.card!.last4}</label><input id="rg-amount" type="text" name="amount" inputmode="decimal" value={start(card)} /></div>
            <div class="field"><label for="rg-note">Note</label><input id="rg-note" type="text" name="note" maxlength={300} placeholder="Optional" /></div>
          </div>
          <label class="check"><input type="checkbox" name="email" value="1" checked /> Email the buyer about it</label>
          <button class="btn" type="submit" data-confirm="Put this back on the gift card that paid?">Refund to gift card</button>
        </form>
      ) : null}
      {owner && toCredit && asCredit > 0 ? (
        <form method="post" action={`/admin/orders/${o.id}/refund`} class="card-section">
          <input type="hidden" name="method" value="credit" />
          <div class="row">
            <div class="field"><label for="rc-amount">Amount to store credit</label><input id="rc-amount" type="text" name="amount" inputmode="decimal" value={start(asCredit)} /></div>
            <div class="field"><label for="rc-note">Note</label><input id="rc-note" type="text" name="note" maxlength={300} placeholder="Optional" /></div>
          </div>
          <label class="check"><input type="checkbox" name="email" value="1" checked /> Email the buyer about the credit</label>
          <button class="btn" type="submit" data-confirm="Add this to the customer’s store credit? It is not sent in bitcoin.">Refund to store credit</button>
        </form>
      ) : null}
      {!owner && (canRefund(o) || toCredit || toCard) && left > 0 ? <p class="subtle m-0">Only the owner can issue refunds.</p> : null}
    </div>
  );
};

r.post('/:id/refund', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  const b = await c.req.parseBody();
  const opts = { cents: parseMoney(b.amount), note: str(b.note, 300), by: who(c), emailBuyer: !!b.email };
  const method = str(b.method, 10);
  const res = method === 'credit' ? await issueCreditRefund(c.env, c.var.settings, o, opts)
    : method === 'gift' ? await issueCardRefund(c.env, c.var.settings, o, opts) : await issueRefund(c.env, c.var.settings, o, opts);
  if (!res.ok) flash(c, 'err', res.error);
  else if (method === 'credit') flash(c, 'ok', `${money(res.cents)} added to the customer’s store credit${res.emailed ? ' and the buyer was emailed' : ''}.`);
  else if (method === 'gift') flash(c, 'ok', `${money(res.cents)} put back on the gift card${res.emailed ? ' and the buyer was emailed' : ''}.`);
  else flash(c, 'ok', `Refund of ${money(res.cents)} created in BTCPay${res.emailed ? ' and the buyer was emailed' : ''}. Approve the payout there once the buyer enters an address.`);
  return back(c, o.id);
});

r.post('/:id/refunds/:rid/release', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  const rid = Number(c.req.param('rid'));
  const row = Number.isSafeInteger(rid) ? (await listRefunds(c.env.DB, o.id)).find((x) => x.id === rid) : undefined;
  if (!row || !(await releaseInterruptedRefund(c.env.DB, o.id, rid))) {
    flash(c, 'err', 'Nothing released: only an interrupted refund (no BTCPay answer after 10 minutes) can be released.');
    return back(c, o.id);
  }
  await addEvent(c.env.DB, o.id, 'refund', `Interrupted refund of ${money(row.amount_cents)} released (no BTCPay answer was recorded)`, who(c));
  flash(c, 'ok', `Released ${money(row.amount_cents)}. It can be refunded again.`);
  return back(c, o.id);
});

// ── Returns ─────────────────────────────────────────────────────────────
type ReturnRow = Awaited<ReturnType<typeof listReturnRows>>[number] & { reason: ReturnReason; note: string; refund_cents: number; author: string; created_at: number };
export const loadReturns = async (c: Context<AppEnv>, id: string) => (await listReturnRows(c.env.DB, id)) as ReturnRow[];

/** Returns card on the order page. */
export type ReturnRequestRow = { id: number; reason: string; note: string; status: string; want: string; created_at: number };
export const loadReturnRequests = async (c: Context<AppEnv>, id: string) =>
  (await c.env.DB.prepare('SELECT id, reason, note, status, want, created_at FROM return_requests WHERE order_id = ?1 ORDER BY created_at').bind(id).all<ReturnRequestRow>()).results ?? [];

export const ReturnsCard = ({ o, rows, lines, requests = [] }: { o: OrderView; rows: ReturnRow[]; lines: OrderLine[]; requests?: ReturnRequestRow[] }) => {
  if (!rows.length && !requests.length && o.status !== 'paid' && o.status !== 'shipped') return null;
  const open = requests.filter((x) => x.status === 'open');
  const name = new Map(lines.map((l) => [l.slug, l.name]));
  return (
    <div class="card">
      <div class="card-h"><h2>Returns</h2><div class="hstack">
        {o.status === 'shipped' && o.channel !== 'pos' && !onTerms(o) ? <a class="btn" href={`/admin/orders/${o.id}/exchange`}>Exchange</a> : null}
        {(o.status === 'paid' && !awaitsBalance(o)) || o.status === 'shipped' ? <a class="btn" href={`/admin/orders/${o.id}/return`}>Record a return</a> : null}
      </div></div>
      {open.map((x) => (
        <Banner tone="info" title={x.want === 'exchange' ? 'Exchange requested by the buyer.' : 'Return requested by the buyer.'}>
          {fmtDate(x.created_at)} · 
          {RETURN_REASONS[x.reason as ReturnReason] ?? x.reason}{x.note ? <> · <q>{x.note}</q></> : null}
          <div class="hstack mt-8">
            {o.status === 'shipped' && !onTerms(o) ? <a class="btn" href={`/admin/orders/${o.id}/exchange`}>Set up an exchange</a> : null}
            <form class="inline" method="post" action={`/admin/orders/${o.id}/return-requests/${x.id}/close`}><button class="btn" type="submit">Mark as handled</button></form>
          </div>
        </Banner>
      ))}
      {rows.length ? rows.map((x) => (
        <div class="card-section mt-0">
          <div class="spread"><b>{(JSON.parse(x.lines) as { slug: string; quantity: number }[]).map((l) => `${l.quantity}× ${name.get(l.slug) ?? l.slug}`).join(', ')}</b><span class="muted">{fmtDate(x.created_at)}</span></div>
          <div class="muted">{RETURN_REASONS[x.reason]}{x.note ? ` · ${x.note}` : ''}</div>
          {x.exchange_order_id ? <div>Exchange · replacement order <a class="mono" href={`/admin/orders/${x.exchange_order_id}`}>{x.exchange_order_id}</a></div> : null}
          <div class="hstack" style="margin-top:4px">
            {x.exchange_order_id && x.void ? <span class="badge b-bad">Exchange cancelled</span> : null}
            {x.exchange_order_id && x.replacement_status === 'awaiting_payment' ? <span class="badge b-warn">Waiting for payment of the difference</span> : null}
            <span class={`badge ${x.restocked ? 'b-ok' : ''}`}>{x.restocked ? 'Restocked' : x.exchange_order_id && x.received_at == null ? 'Items not received' : 'Not restocked'}</span>
            <span class="badge">{x.refund_cents ? `${x.exchange_order_id ? 'Difference to refund' : 'Refund'} ${money(x.refund_cents)}` : 'No refund'}</span>
            {x.author ? <span class="subtle">by {x.author}</span> : null}
          </div>
          {x.exchange_order_id && x.received_at == null && !x.void && x.counter_restock == null ? (
            <form method="post" action={`/admin/orders/${o.id}/exchange/${x.id}/receive`} class="hstack mt-8">
              <label class="check"><input type="checkbox" name="restock" value="1" checked /> Put them back in stock</label>
              <button class="btn" type="submit">Items received</button>
            </form>
          ) : null}
        </div>
      )) : <p class="muted m-0">No returns.</p>}
    </div>
  );
};

r.get('/:id/return', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  if (o.status !== 'paid' && o.status !== 'shipped') { flash(c, 'err', 'Returns are recorded on paid or shipped orders.'); return back(c, o.id); }
  if (await pendingChange(c.env.DB, o.id)) { flash(c, 'err', 'A change to this order is waiting for payment. Cancel it first.'); return back(c, o.id); }
  if (awaitsBalance(o)) { flash(c, 'err', 'Nothing of this order has shipped: only its deposit is paid.'); return back(c, o.id); }
  const [lines, rows] = await Promise.all([getLines(c.env.DB, o.id), loadReturns(c, o.id)]);
  const returned = returnedPieces(rows);
  return render(c, `Return ${o.id}`, 'orders', (
    <form class="page-narrow" method="post" action={`/admin/orders/${o.id}/return`}>
      <PageHeader title="Record a return" back={`/admin/orders/${o.id}`} sub={o.id} />
      <div class="card">
        <h2 class="mb-8">Items coming back</h2>
        <div class="lines">
          {lines.map((l) => {
            const left = l.quantity - (returned.get(l.slug) ?? 0);
            return (
              <div class="line">
                <div class="flex-1"><div class="fw-6">{l.name}</div><div class="muted">{money(l.unit_price_cents)} each · bought {l.quantity}{returned.get(l.slug) ? `, ${returned.get(l.slug)} already returned` : ''}</div></div>
                <input type="number" name={`ret_${l.slug}`} value="0" min={0} max={left} disabled={left <= 0} style="width:80px" aria-label={`Returned quantity of ${l.name}`} data-unit={l.unit_price_cents} />
                <span class="muted">of {Math.max(0, left)}</span>
              </div>
            );
          })}
        </div>
        <div class="card-section row">
          <div class="field"><label for="r-reason">Reason</label><select id="r-reason" name="reason">{Object.entries(RETURN_REASONS).map(([k, v]) => <option value={k}>{v}</option>)}</select></div>
          <div class="field"><label for="r-refund">{onTerms(o) ? 'Take off what is owed' : 'Refund amount'}</label><input id="r-refund" type="text" name="refund" inputmode="decimal" value="0.00" /><span class="hint">{onTerms(o) ? <>Not paid yet: this lowers what the buyer has to pay, at most {money(balanceCents(o))}, and tells them. 0 leaves it as it is.</> : <>This only records it. To send the money, use Refunds on the order page. Max {money(invoiceTotal(o))}.</>}</span></div>
        </div>
        <div class="field"><label for="r-note">Note</label><input id="r-note" type="text" name="note" maxlength={1000} placeholder="Optional" /></div>
        <label class="check"><input type="checkbox" name="restock" value="1" checked /> Put the returned items back in stock</label>
      </div>
      <div class="save-bar"><a class="btn" href={`/admin/orders/${o.id}`}>Cancel</a><button class="btn btn-primary" type="submit">Record return</button></div>
    </form>
  ));
});

r.post('/:id/return', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  const b = await c.req.parseBody();
  if (await pendingChange(c.env.DB, o.id)) { flash(c, 'err', 'A change to this order is waiting for payment. Cancel it first.'); return back(c, o.id); }
  if (awaitsBalance(o)) { flash(c, 'err', 'Nothing of this order has shipped: only its deposit is paid.'); return back(c, o.id); }
  const lines = await getLines(c.env.DB, o.id);
  const refund = parseMoney(b.refund) ?? -1;
  const most = onTerms(o) ? balanceCents(o) : invoiceTotal(o);
  if (refund < 0 || refund > most) { flash(c, 'err', `Enter an amount between 0 and ${money(most)}.`); return c.redirect(`/admin/orders/${o.id}/return`, 303); }
  if (refund && onTerms(o) && !isOwner(c.var.admin)) { flash(c, 'err', 'Only the owner can take something off what is owed. Record the return with 0, and ask the owner to lower the amount.'); return c.redirect(`/admin/orders/${o.id}/return`, 303); }
  try {
    const res = await recordReturn(c.env.DB, o.id, {
      lines: lines.map((l) => ({ slug: l.slug, quantity: Math.floor(Number(b[`ret_${l.slug}`] ?? 0)) || 0 })),
      reason: str(b.reason, 30) as ReturnReason, note: str(b.note, 1000), restock: !!b.restock, refundCents: refund, author: who(c),
    });
    await addEvent(c.env.DB, o.id, 'return', `Return recorded: ${res.pieces} item${res.pieces === 1 ? '' : 's'}, ${RETURN_REASONS[str(b.reason, 30) as ReturnReason]}${b.restock ? ', restocked' : ''}${refund ? `, refund ${money(refund)} noted` : ''}.`, who(c));
    if (refund && onTerms(o)) {
      const less = await takeOff(c.env, c.var.settings, o, { cents: refund, note: 'Return', author: who(c), email: true });
      flash(c, less.ok ? 'ok' : 'err', less.ok ? `Return recorded, and ${money(refund)} taken off what is owed.` : `Return recorded, but nothing was taken off: ${less.error}`);
      return back(c, o.id);
    }
    flash(c, 'ok', refund ? `Return recorded. Now send the ${money(refund)} with Refunds on the order page.` : 'Return recorded.');
    return back(c, o.id);
  } catch (e) {
    flash(c, 'err', e instanceof StockError ? e.message : 'The return failed; nothing changed.');
    return c.redirect(`/admin/orders/${o.id}/return`, 303);
  }
});

// ── Packing slips and invoices (printable) ──────────────────────────────
export const PRINT_CSS = `
*{box-sizing:border-box}body{font:13px/1.5 -apple-system,"Segoe UI",Inter,Helvetica,Arial,sans-serif;color:#111;margin:0;background:#f4f4f5}
.doc{background:#fff;max-width:780px;margin:24px auto;padding:40px 44px;box-shadow:0 2px 12px rgba(0,0,0,.08);page-break-after:always}
.doc:last-child{page-break-after:auto}
h1{font-size:22px;margin:0}.head{display:flex;justify-content:space-between;gap:20px;border-bottom:2px solid #111;padding-bottom:16px;margin-bottom:20px}
.meta{text-align:right;color:#444}.meta b{color:#111}.cols{display:flex;gap:40px;margin-bottom:22px}.cols>div{flex:1}
h2{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#666;margin:0 0 6px}
table{width:100%;border-collapse:collapse;margin-bottom:16px}th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#666;border-bottom:1px solid #ccc;padding:6px 4px}
td{padding:8px 4px;border-bottom:1px solid #eee;vertical-align:top}.num{text-align:right;white-space:nowrap}.mono{font-family:ui-monospace,Menlo,monospace;font-size:12px}
.addon{font-weight:600}.tick{width:16px;height:16px;border:1.5px solid #333;border-radius:3px;display:inline-block}
.totals{margin-left:auto;width:300px}.totals td{border:0;padding:3px 4px}.totals .grand td{border-top:2px solid #111;font-weight:700;font-size:15px;padding-top:8px}
.note{background:#f6f6f6;padding:10px 12px;border-radius:6px;white-space:pre-wrap}.foot{margin-top:28px;color:#666;font-size:12px;border-top:1px solid #eee;padding-top:12px}
.seller p{margin:0}.bar{max-width:780px;margin:16px auto 0;display:flex;gap:8px;justify-content:flex-end}
.bar button,.bar a{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid #ccc;background:#fff;color:#111;text-decoration:none;cursor:pointer}.bar button{background:#111;color:#fff;border-color:#111}
@media print{body{background:#fff}.doc{box-shadow:none;margin:0;max-width:none;padding:0}.bar{display:none}@page{margin:16mm}}
`;

type Doc = 'slip' | 'invoice';

type Tender = Awaited<ReturnType<typeof tenderOfOrder>>;

const PrintDoc = ({ o, lines, tender, doc, store, url, contact, seller, stockAt, vatNumber }: { o: OrderView; lines: OrderLine[]; tender: Tender; stockAt: OrderStockAt[]; doc: Doc; store: string; url: string; contact: string; seller: string; vatNumber: string }) => {
  const a = orderAddress(o);
  const pieces = lines.reduce((n, l) => n + l.quantity, 0);
  const used = [tender.giftCents ? 'gift card' : '', tender.creditCents ? 'store credit' : ''].filter(Boolean).join(' and ');
  const inBitcoin = Math.max(0, invoiceTotal(o) - tender.giftCents - tender.creditCents);
  const paid = o.status === 'paid' || o.status === 'shipped', split = o.deposit_cents != null && !!o.balance_open;
  // Lines at different rates, or sold without VAT: each line says its rate, or its price without VAT.
  const terms = stampedTerms(o, lines);
  const perLine = doc === 'invoice' && terms && !singleRate(terms, taxLinesOf(lines)) ? orderTax(terms, taxLinesOf(lines), o.discount_cents ?? 0, 0).lines : null;
  const lineTax = (i: number, l: OrderLine) => (!perLine || l.giftCard ? null : terms!.reverse
    ? (terms!.mode === 'inclusive' ? <div class="muted">Without VAT{o.discount_cents ? ', after discounts' : ''}: {money(perLine[i].paidCents)}</div> : null)
    : <div class="muted">VAT {formatRate(perLine[i].rateBps)}</div>);
  return (
    <section class="doc">
      <div class="head">
        <div><h1>{store}</h1><div style="color:#444">{url}<br />{contact}{doc === 'invoice' && vatNumber ? <><br />VAT number: {vatNumber}</> : null}</div></div>
        <div class="meta"><div style="font-size:18px;font-weight:700;color:#111">{doc === 'slip' ? 'Packing slip' : 'Invoice'}</div>
          <div>Order <b class="mono">{o.id}</b></div>{o.po_number ? <div>Your reference: <b>{o.po_number}</b></div> : null}<div>{fmtDate(o.created_ms, false)}</div>
          {doc === 'invoice' && o.paid_at ? <div>Paid {fmtDate(o.paid_at, false)}</div> : null}{doc === 'invoice' && onTerms(o) ? <div>Due <b>{fmtDate(o.balance_due_at ?? 0, false)}</b></div> : null}</div>
      </div>
      <div class="cols">
        <div><h2>{o.shipping_kind === 'pickup' ? (doc === 'slip' ? 'Pickup for' : 'Bill to') : o.channel === 'pos' ? 'Sold to' : doc === 'slip' ? 'Ship to' : 'Bill and ship to'}</h2>{o.channel === 'pos' ? <p>Counter sale</p> : o.pii_erased_at ? <p>Shipping details erased</p> : <AddressBlock a={a} />}
          {o.shipping_kind === 'locker' && o.buyer_locker && !o.pii_erased_at ? <p class="m-0">Locker or parcel shop: <span class="mono">{o.buyer_locker}</span></p> : null}
          {doc === 'slip' && o.shipping_kind === 'pickup' && o.pickup_code ? <p class="m-0">Pickup code: <b class="mono">{o.pickup_code}</b></p> : null}</div>
        {doc === 'invoice' && seller ? <div class="seller"><h2>Seller</h2>{raw(seller)}</div> : <div><h2>Shipping</h2><p class="m-0">{o.shipping_rate ?? '—'}{timeText(o, 'en-GB') ? <><br /><b>{timeText(o, 'en-GB')}</b></> : null}{o.tracking_number ? <><br /><span class="mono">{o.tracking_number}</span></> : null}</p></div>}
      </div>
      <table>
        <thead><tr>{doc === 'slip' ? <th style="width:28px"></th> : null}<th>Item</th><th>SKU</th><th class="num">Qty</th>{doc === 'invoice' ? <><th class="num">Price</th><th class="num">Total</th></> : null}</tr></thead>
        <tbody>{lines.map((l, i) => (
          <tr>{doc === 'slip' ? <td><span class="tick" /></td> : null}<td>{l.name}{doc === 'invoice' && chosenAmountText(l) ? <div class="muted">Buyer's price: {chosenAmountText(l)} each</div> : null}{lineTax(i, l)}{l.backorder_qty && l.backorder_date ? <div class="muted">Backorder: {l.backorder_qty}, ships by {formatShipDate(l.backorder_date, 'en-GB')}</div> : null}
            {/* A bundle: what to pick for this line, as ordered. */}
            {l.components?.map((x) => <div class="muted">{x.quantity * l.quantity} × {x.name}</div>)}
            {/* What to engrave, wrap or add: on the packing slip as clearly as the item. */}
            {addonLines(l).map((x) => <div class={doc === 'slip' ? 'addon' : 'muted'}>{x}</div>)}
            {doc === 'slip' && lineStockText(l, stockAt) ? <div class="muted">From {lineStockText(l, stockAt)}</div> : null}</td><td class="mono">{l.sku || '—'}</td><td class="num">{l.quantity}</td>
            {doc === 'invoice' ? <><td class="num">{money(l.unit_price_cents)}</td><td class="num">{money(lineTotal(l))}</td></> : null}</tr>
        ))}</tbody>
      </table>
      {doc === 'invoice' ? (
        <table class="totals"><tbody>
          <tr><td>Subtotal</td><td class="num">{money(o.subtotal_cents ?? o.total_cents)}</td></tr>
          {orderDiscounts(o).map((d) => <tr><td>Discount{d.title ? ` (${d.title})` : ''}</td><td class="num">{d.freeShipping ? 'Free shipping' : `−${money(d.amountCents)}`}</td></tr>)}
          {o.tip_cents ? <tr><td>Tip</td><td class="num">{money(o.tip_cents)}</td></tr> : null}
          {o.duty_cents ? <tr><td>Import duties and taxes</td><td class="num">{money(o.duty_cents)}</td></tr> : null}
          <tr><td>Shipping{o.shipping_rate ? ` (${o.shipping_rate})` : ''}</td><td class="num">{o.shipping_cents != null ? money(o.shipping_cents) : 'not quoted yet'}</td></tr>
          {vatRows(o, (rate) => `VAT (${rate}), added at checkout`).map((v) => <tr><td>{v.label}</td><td class="num">{v.minus ? '−' : ''}{money(v.cents)}</td></tr>)}
          <tr class="grand"><td>Total</td><td class="num">{money(orderValue(o))}</td></tr>
          {split ? <><tr><td>{paid ? 'Deposit, paid' : 'Deposit, to pay first'}</td><td class="num">{money(o.deposit_cents!)}</td></tr><tr><td>To pay before it ships</td><td class="num">{money(balanceCents(o))}</td></tr></> : orderValue(o) !== invoiceTotal(o) ? <tr><td>Paid</td><td class="num">{money(invoiceTotal(o))}</td></tr> : null}
          {onTerms(o) ? <>{o.owed_less_cents ? <tr><td>Taken off</td><td class="num">−{money(o.owed_less_cents)}</td></tr> : null}<tr class="grand"><td>To pay by {fmtDate(o.balance_due_at ?? 0, false)}</td><td class="num">{money(balanceCents(o))}</td></tr></> : null}
          {tender.giftCents ? <tr><td>Gift card</td><td class="num">−{money(tender.giftCents)}</td></tr> : null}
          {tender.creditCents ? <tr><td>Store credit</td><td class="num">−{money(tender.creditCents)}</td></tr> : null}
          {used ? <tr class="grand"><td>{paid ? 'Paid in bitcoin' : 'To pay in bitcoin'}{split ? ' (deposit)' : ''}</td><td class="num">{money(inBitcoin)}</td></tr> : null}
        </tbody></table>
      ) : <p><b>{pieces}</b> item{pieces === 1 ? '' : 's'} in this parcel.</p>}
      {doc === 'invoice' && dutyOnDelivery(o) ? <p>Import duties and taxes are not included: the buyer pays them on delivery.</p> : null}
      {doc === 'invoice' && o.buyer_currency ? <p>Shown to the buyer as {moneyOn(o, orderValue(o))} (1 {o.currency} = {o.buyer_rate} {o.buyer_currency}).</p> : null}
      {o.vat_reverse ? <p><b>{reverseNote(o)}</b></p> : null}
      {doc === 'slip' && o.buyer_note ? <><h2>Buyer note</h2><div class="note">{o.buyer_note}</div></> : null}
      {doc === 'slip' && o.buyer_answers?.some((a) => !a.tick) ? <><h2>Asked at checkout</h2>{o.buyer_answers.filter((a) => !a.tick).map((a) => <div class="note"><b>{a.label}</b><br />{a.value}</div>)}</> : null}
      <div class="foot">{doc === 'invoice' && onTerms(o)
        ? <>Payment terms: {o.terms_days} days. Not paid yet: pay it in bitcoin, on-chain, from the order page. Questions: {contact}</>
        : doc === 'invoice'
        ? <>{used && !inBitcoin ? `Paid${split ? '' : ' in full'} by ${used}` : <>Paid {used ? `by ${used} and ` : ''}in bitcoin, on-chain{o.btcpay_invoice_id ? <> · Invoice <span class="mono">{o.btcpay_invoice_id}</span></> : o.balance_invoice_id ? <> · Invoice <span class="mono">{o.balance_invoice_id}</span></> : null}</>}. {paid ? (split ? 'Only the deposit is paid so far. ' : '') : 'Not paid yet. '}Questions: {contact}</>
        : <>Thank you for your order. Questions: {contact}</>}</div>
    </section>
  );
};

r.get('/print', async (c) => {
  const doc: Doc = c.req.query('doc') === 'invoice' ? 'invoice' : 'slip';
  const ids = [...new Set((c.req.query('ids') ?? '').split(',').map((x) => x.trim()).filter((x) => ID_RE.test(x)))].slice(0, MAX_BULK);
  if (!ids.length) return c.notFound();
  const { results } = await c.env.DB.prepare(`${ORDER_SELECT} WHERE o.id IN (${ids.map((_, i) => `?${i + 1}`).join(',')}) ORDER BY o.created_at`).bind(...ids).all<OrderView>();
  if (!results.length) return c.notFound();
  await openOrders(results);
  const all = await Promise.all(results.map(async (o) => ({ o, lines: await getLines(c.env.DB, o.id), tender: await tenderOfOrder(c.env.DB, o.id), stockAt: doc === 'slip' ? await orderStockAt(c.env.DB, o.id) : [] })));
  await logAccess(c, doc === 'slip' ? 'Printed packing slips' : 'Printed invoices', results.map((o) => o.id).join(', '));
  const s = c.var.settings;
  const contactPolicy = (await loadPolicies(c.env.DB)).find((p) => p.kind === 'contact')?.body.trim() ?? '';
  const seller = contactPolicy ? renderMarkdown(contactPolicy) : '';
  const url = new URL(c.env.PUBLIC_URL || c.req.url).host;
  const title = `${doc === 'slip' ? 'Packing slip' : 'Invoice'}${results.length > 1 ? `s (${results.length})` : ` ${results[0].id}`}`;
  const html = '<!DOCTYPE html>' + await (
    <html lang="en">
      <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="robots" content="noindex" /><title>{title}</title><link rel="icon" href={BITPIFY_FAVICON} /><style>{raw(PRINT_CSS)}</style></head>
      <body>
        <div class="bar"><a href={results.length === 1 ? `/admin/orders/${results[0].id}` : '/admin/orders'}>Back</a><button type="button" data-print>Print</button></div>
        {all.map(({ o, lines, tender, stockAt }) => <PrintDoc o={o} lines={lines} tender={tender} stockAt={stockAt} doc={doc} store={s.store_name} url={url} contact={s.contact_email} seller={seller} vatNumber={s.tax_vat_number} />)}
        <script src="/js/admin.js" defer></script>
      </body>
    </html>
  ).toString();
  return c.html(html, 200, { 'cache-control': 'no-store' });
});

// ── Bulk actions from the order list ────────────────────────────────────
r.post('/bulk', async (c) => {
  const b = await c.req.parseBody({ all: true });
  const raw_ = b.ids;
  const ids = [...new Set((Array.isArray(raw_) ? raw_ : raw_ ? [raw_] : []).map(String).filter((x) => ID_RE.test(x)))].slice(0, MAX_BULK);
  const action = str(Array.isArray(b.action) ? b.action[0] : b.action, 20);
  const backTo = str(Array.isArray(b.back) ? b.back[0] : b.back, 300);
  const home = /^\/admin\/orders(\?[\w=&%.+-]*)?$/.test(backTo) ? backTo : '/admin/orders';
  if (!ids.length) { flash(c, 'err', 'Select at least one order.'); return c.redirect(home, 303); }
  if (action === 'slips' || action === 'invoices') return c.redirect(`/admin/orders/print?doc=${action === 'slips' ? 'slip' : 'invoice'}&ids=${ids.join(',')}`, 303);
  if (action === 'export') return c.redirect(`/admin/orders/export.csv?ids=${ids.join(',')}`, 303);
  if (action === 'cancel') {
    let done = 0, skipped = 0;
    for (const id of ids) {
      const o = await getOrder(c.env.DB, id);
      if (o && (o.status === 'reserved' || o.status === 'awaiting_payment') && await closeOrder(c.env, o, 'cancelled', true, who(c))) done++;
      else skipped++;
    }
    flash(c, done ? 'ok' : 'err', `${done} order${done === 1 ? '' : 's'} cancelled, stock restored.${skipped ? ` ${skipped} skipped (paid, shipped or already closed: open them to cancel one by one).` : ''}`);
    return c.redirect(home, 303);
  }
  if (action === 'tag_add' || action === 'tag_remove') {
    const tags = parseOrderTags(Array.isArray(b.tag) ? b.tag[0] : b.tag);
    if (!tags.length) { flash(c, 'err', 'Type a tag first.'); return c.redirect(home, 303); }
    const n = action === 'tag_add' ? await addOrderTags(c.env.DB, ids, tags) : await removeOrderTags(c.env.DB, ids, tags);
    flash(c, n ? 'ok' : 'err', n ? `${action === 'tag_add' ? 'Added' : 'Removed'} ${n} tag${n === 1 ? '' : 's'} on the selected orders.` : 'Nothing changed: the orders already had that, or did not have the tag.');
    return c.redirect(home, 303);
  }
  flash(c, 'err', 'Pick an action.');
  return c.redirect(home, 303);
});

export default r;

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv, OrderView } from '../../types';
import { timeOf } from '../../core/localDelivery';
import { SHOP_TZ } from '../../core/store';
import { toTzInput } from '../../core/time';
import { getLines, ORDER_SELECT } from '../../lib/orders';
import { openOrders } from '../../lib/pii';
import { BITPIFY_FAVICON } from '../../views/brand';
import { AddressBlock, FulBadge, orderAddress, PageHeader, PayBadge } from '../../views/ui';
import { logAccess, render } from './common';
import { PRINT_CSS } from './orderTools';

/** Orders → Local deliveries: what the shop brings itself, day by day (core/localDelivery.ts, docs/local-delivery.md). */
const r = new Hono<AppEnv>();
const MAX = 200;
const dayName = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

/** Not delivered yet, soonest first. `day`: only that one. Orders without a time come first. */
async function open(c: Context<AppEnv>, day: string | null, paidOnly: boolean): Promise<OrderView[]> {
  const { results } = await c.env.DB.prepare(`${ORDER_SELECT} WHERE o.local_delivery IS NOT NULL AND m.delivered_at IS NULL AND o.status IN (${paidOnly ? "'paid', 'shipped'" : "'reserved', 'awaiting_payment', 'paid', 'shipped'"})
      AND (?1 IS NULL OR substr(o.local_delivery, 1, 10) = ?1) ORDER BY o.local_delivery, o.created_at LIMIT ${MAX}`).bind(day).all<OrderView>();
  await openOrders(results);
  if (results.length) await logAccess(c, 'Viewed local deliveries', results.map((o) => o.id).join(', '));
  return results;
}
const dayOf = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const time = (o: OrderView) => { const t = timeOf(o.local_delivery); return t ? `${t.from}–${t.to}` : 'Any time'; };
const dayIn = (o: OrderView) => timeOf(o.local_delivery)?.on ?? '';

r.get('/', async (c) => {
  const orders = await open(c, null, false), today = toTzInput(Date.now(), SHOP_TZ).slice(0, 10);
  const days = [...new Set(orders.map(dayIn))];
  return render(c, 'Local deliveries', 'orders', (
    <div class="page">
      <PageHeader title="Local deliveries" back="/admin/orders" sub="Orders you bring yourself and that are not delivered yet." />
      {days.map((day) => {
        const list = orders.filter((o) => dayIn(o) === day), paid = list.filter((o) => o.status === 'paid' || o.status === 'shipped');
        return (
          <div class="card card-flush">
            <div class="card-h" style="padding-bottom:12px"><h2>{day ? dayName(day) : 'No time picked'}{day === today ? <> <span class="badge b-info">Today</span></> : day && day < today ? <> <span class="badge b-bad">Past</span></> : null}</h2>
              {paid.length ? <div class="hstack">{day ? <a class="btn" href={`/admin/orders/deliveries/print?day=${day}`} target="_blank" rel="noopener">Print route</a> : null}<a class="btn" href={`/admin/orders/print?doc=slip&ids=${paid.map((o) => o.id).join(',')}`} target="_blank" rel="noopener">Packing slips</a></div> : null}</div>
            <table class="tbl">
              <thead><tr><th>Time</th><th>Order</th><th>Buyer</th><th>Address</th><th>Status</th></tr></thead>
              <tbody>{list.map((o) => (
                <tr class="click" data-href={`/admin/orders/${o.id}`}>
                  <td class="nowrap">{time(o)}</td>
                  <td class="nowrap"><a class="strong mono" href={`/admin/orders/${o.id}`}>{o.id}</a></td>
                  <td>{o.buyer_name}{o.buyer_phone ? <div class="subtle fs-12">{o.buyer_phone}</div> : null}</td>
                  <td>{o.pii_erased_at || o.shipping_erased_at ? <span class="muted">Erased</span> : <>{o.buyer_address}<div class="subtle fs-12">{[o.buyer_postal_code, o.buyer_city].filter(Boolean).join(' ')}</div></>}</td>
                  <td><div class="badge-stack"><PayBadge o={o} /><FulBadge o={o} /></div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        );
      })}
      {orders.length ? orders.length === MAX ? <p class="hint">The first {MAX} are shown.</p> : null : <div class="card empty"><b>Nothing to deliver</b>Orders with a local delivery show up here. Set one up as a rate in <a href="/admin/settings/shipping">Shipping</a>.</div>}
    </div>
  ));
});

r.get('/print', async (c) => {
  const day = dayOf(c.req.query('day'));
  if (!day) return c.notFound();
  const orders = await open(c, day, true), lines = await Promise.all(orders.map((o) => getLines(c.env.DB, o.id)));
  const html = '<!DOCTYPE html>' + await (
    <html lang="en">
      <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="robots" content="noindex" /><title>{`Deliveries ${day}`}</title><link rel="icon" href={BITPIFY_FAVICON} /><style>{raw(PRINT_CSS)}</style></head>
      <body>
        <div class="bar"><a href="/admin/orders/deliveries">Back</a><button type="button" data-print>Print</button></div>
        <section class="doc">
          <div class="head"><div><h1>Deliveries</h1><div>{c.var.settings.store_name}</div></div><div class="meta"><b>{dayName(day)}</b><br />{orders.length} order{orders.length === 1 ? '' : 's'}</div></div>
          <table>
            <thead><tr><th style="width:28px"></th><th>Time</th><th>To</th><th>Order</th></tr></thead>
            <tbody>{orders.map((o, i) => <tr><td><span class="tick" /></td><td>{time(o)}</td><td>{o.pii_erased_at || o.shipping_erased_at ? 'Erased' : <><AddressBlock a={orderAddress(o)} />{o.buyer_note ? <div class="addon">{o.buyer_note}</div> : null}</>}</td><td><span class="mono">{o.id}</span>{lines[i].map((l) => <div>{l.quantity} × {l.name}</div>)}</td></tr>)}</tbody>
          </table>
        </section>
        <script src="/js/admin.js" defer></script>
      </body>
    </html>
  ).toString();
  return c.html(html, 200, { 'cache-control': 'no-store' });
});

export default r;

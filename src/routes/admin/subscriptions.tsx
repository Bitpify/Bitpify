// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { fmtDate } from '../../lib/util';
import { openCustomer } from '../../lib/pii';
import { paymentBadge } from '../../lib/orders';
import { act, openSubPii, schedule, withItems, type SubAction, type Subscription } from '../../lib/subscriptions';
import { EmptyState, PageHeader } from '../../views/ui';
import { canOpen } from '../../lib/permissions';
import { SubBadge } from '../../views/subscriptions';
import { logAccess, logActivity, render } from './common';

/**
 * Subscriptions (Orders permission): every subscription shoppers bought, its
 * schedule and the orders it made. Staff can pause, resume or cancel; plans
 * themselves are set on each product (routes/admin/products.tsx).
 */
const r = new Hono<AppEnv>();

const TABS: [string, string, string][] = [
  ['all', 'All', '1=1'],
  ['active', 'Active', "s.status = 'active'"],
  ['paused', 'Paused', "s.status = 'paused'"],
  ['pending', 'Waiting for first payment', "s.status = 'pending'"],
  ['cancelled', 'Cancelled', "s.status = 'cancelled'"],
];
const PER_PAGE = 50;

r.get('/', async (c) => {
  const tab = TABS.find((t) => t[0] === c.req.query('status')) ?? TABS[0];
  const pg = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const { results } = await c.env.DB.prepare(
    `SELECT s.* FROM subscriptions s WHERE ${tab[2]} ORDER BY s.status = 'cancelled', COALESCE(s.next_at, s.created_at) LIMIT ?1 OFFSET ?2`,
  ).bind(PER_PAGE + 1, (pg - 1) * PER_PAGE).all<Subscription>();
  const more = results.length > PER_PAGE;
  const subs = await withItems(c.env, results.slice(0, PER_PAGE));
  const counts = await c.env.DB.prepare("SELECT status, COUNT(*) AS n FROM subscriptions GROUP BY status").all<{ status: string; n: number }>();
  const n = (k: string) => (k === 'all' ? counts.results.reduce((a, x) => a + x.n, 0) : counts.results.find((x) => x.status === k)?.n ?? 0);
  return render(c, 'Subscriptions', 'subscriptions', (
    <div class="page">
      <PageHeader title="Subscriptions" sub="Products bought on a schedule. Each renewal is a new order with its own Bitcoin invoice, emailed to the shopper." />
      <div class="card card-flush">
        <nav class="tabs" aria-label="Subscription status">
          {TABS.map((t) => <a href={t[0] === 'all' ? '/admin/subscriptions' : `/admin/subscriptions?status=${t[0]}`} class={t === tab ? 'on' : ''} aria-current={t === tab ? 'page' : undefined}>{t[1]} <span class="tab-n">{n(t[0])}</span></a>)}
        </nav>
        {subs.length ? (
          <table class="tbl">
            <thead><tr><th>Subscription</th><th>Item</th><th>Schedule</th><th>Status</th><th>Next renewal</th><th class="num">Orders</th></tr></thead>
            <tbody>
              {subs.map((x) => (
                <tr class="click" data-href={`/admin/subscriptions/${x.id}`}>
                  <td><a class="strong mono" href={`/admin/subscriptions/${x.id}`}>{x.id}</a></td>
                  <td>{x.quantity} × {x.item_name}</td>
                  <td class="muted">{schedule(x)}{x.discount_pct ? `, −${x.discount_pct}%` : ''}</td>
                  <td><SubBadge status={x.status} reason={x.pause_reason} /></td>
                  <td class="nowrap">{x.status === 'active' && x.next_at ? <>{fmtDate(x.next_at, false)}{x.skip_next ? <span class="subtle"> (skipped)</span> : null}</> : <span class="subtle">—</span>}</td>
                  <td class="num">{x.cycles + (x.status === 'pending' ? 0 : 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState title={tab[0] === 'all' ? 'No subscriptions yet' : 'No subscriptions here'} action={tab[0] === 'all' ? { label: 'Add a plan to a product', href: '/admin/products' } : undefined}>
            {tab[0] === 'all' ? 'Add a “Subscribe and save” plan to a product. Shoppers with an account can then buy it on a schedule.' : null}
          </EmptyState>
        )}
      </div>
      {pg > 1 || more ? (
        <div class="hstack mt-12">
          {pg > 1 ? <a class="btn" href={`/admin/subscriptions?${tab[0] !== 'all' ? `status=${tab[0]}&` : ''}page=${pg - 1}`}>← Previous</a> : null}
          {more ? <a class="btn" href={`/admin/subscriptions?${tab[0] !== 'all' ? `status=${tab[0]}&` : ''}page=${pg + 1}`}>Next →</a> : null}
        </div>
      ) : null}
    </div>
  ));
});

r.get('/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(c.req.param('id')).first<Subscription>();
  if (!row) return c.notFound();
  const [x] = await withItems(c.env, [row]);
  const addr = await openSubPii(x);
  if (addr) await logAccess(c, 'Viewed subscription', x.id);
  const cu = await openCustomer(await c.env.DB.prepare('SELECT * FROM cms_customers WHERE id = ?').bind(x.customer_id).first<any>());
  const { results: orders } = await c.env.DB.prepare(
    `SELECT so.cycle, so.order_id, o.status, m.flag, o.total_cents FROM subscription_orders so LEFT JOIN orders o ON o.id = so.order_id
       LEFT JOIN cms_order_meta m ON m.order_id = so.order_id
      WHERE so.subscription_id = ? ORDER BY so.cycle DESC LIMIT 100`,
  ).bind(x.id).all<{ cycle: number; order_id: string; status: string | null; flag: string | null; total_cents: number | null }>();
  const Btn = (p: { action: SubAction; label: string; primary?: boolean; confirm?: string }) => (
    <form class="inline" method="post" action={`/admin/subscriptions/${x.id}/${p.action}`} data-confirm={p.confirm}>
      <button class={`btn${p.primary ? ' btn-primary' : ''}`} type="submit">{p.label}</button>
    </form>
  );
  return render(c, x.id, 'subscriptions', (
    <div class="page">
      <PageHeader title={`Subscription ${x.id}`} back="/admin/subscriptions" sub={<SubBadge status={x.status} reason={x.pause_reason} />}>
        {x.status === 'active' ? <Btn action="pause" label="Pause" /> : null}
        {x.status === 'paused' ? <Btn action="resume" label="Resume" primary /> : null}
        {x.status !== 'cancelled' ? <Btn action="cancel" label="Cancel subscription" confirm="Cancel this subscription? The shopper is emailed and no new orders are made. Its delivery address is erased." /> : null}
      </PageHeader>
      <div class="cols">
        <div>
          <section class="card" aria-labelledby="sub-plan">
            <h2 id="sub-plan" class="mb-12">Plan</h2>
            <dl class="kv">
              <dt>Item</dt><dd>{x.quantity} × {x.item_name}{x.extras.map((e) => <div class="subtle">{e}</div>)}</dd>
              <dt>Schedule</dt><dd>{schedule(x)}</dd>
              <dt>Discount</dt><dd>{x.discount_pct ? `${x.discount_pct}% off each delivery` : 'None'}</dd>
              <dt>Next renewal</dt><dd>{x.status === 'active' && x.next_at ? `${fmtDate(x.next_at, false)}${x.skip_next ? ' (shopper skipped it; the one after goes ahead)' : ''}` : '—'}</dd>
              <dt>Started</dt><dd>{fmtDate(x.created_at)}</dd>
              {x.cancelled_at ? <><dt>Cancelled</dt><dd>{fmtDate(x.cancelled_at)}</dd></> : null}
            </dl>
          </section>
          <section class="card card-flush" aria-labelledby="sub-orders">
            <div class="card-h" style="padding-bottom:12px"><h2 id="sub-orders">Orders</h2></div>
            <table class="tbl">
              <thead><tr><th>Order</th><th>Delivery</th><th>Status</th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr class="click" data-href={`/admin/orders/${o.order_id}`}>
                    <td><a class="mono" href={`/admin/orders/${o.order_id}`}>{o.order_id}</a></td>
                    <td class="muted">{o.cycle === 0 ? 'First order' : `Renewal ${o.cycle}`}</td>
                    <td>{o.status ? (() => { const [label, cls] = paymentBadge(o as any); return <span class={`badge ${cls}`}>{label}</span>; })() : <span class="subtle">Deleted</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
        <div>
          <section class="card" aria-labelledby="sub-customer">
            <h2 id="sub-customer" class="mb-12">Customer</h2>
            {cu ? <p>{canOpen(c.var.admin!, '/admin/customers/view') ? <a href={`/admin/customers/view?k=${encodeURIComponent(cu.email_key ?? '')}`}>{`${cu.first_name} ${cu.last_name}`.trim() || cu.email}</a> : `${cu.first_name} ${cu.last_name}`.trim() || cu.email}<br /><span class="muted">{cu.email}</span></p> : <p class="muted">Account deleted</p>}
          </section>
          <section class="card" aria-labelledby="sub-ship">
            <h2 id="sub-ship" class="mb-12">Delivery</h2>
            {addr ? (
              <p>{addr.name}<br />{addr.address}{addr.address ? <br /> : null}{[addr.postalCode, addr.city].filter(Boolean).join(' ')}{addr.city || addr.postalCode ? <br /> : null}{x.country}{addr.phone ? <><br />{addr.phone}</> : null}</p>
            ) : <p class="muted">Erased when the subscription ended.</p>}
            {x.shipping_rate ? <p class="muted mt-8">Shipping: {x.shipping_rate}</p> : null}
          </section>
        </div>
      </div>
    </div>
  ));
});

r.post('/:id/:action', async (c) => {
  const action = c.req.param('action') as SubAction;
  if (!['pause', 'resume', 'cancel'].includes(action)) return c.notFound();
  const sub = await c.env.DB.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(c.req.param('id')).first<Subscription>();
  if (!sub) return c.notFound();
  const res = await act(c.env, c.var.settings, sub, action, 'staff');
  if (res.ok) await logActivity(c, `subscription ${action}: ${sub.id}`);
  flash(c, res.ok ? 'ok' : 'err', res.msg);
  return c.redirect(`/admin/subscriptions/${sub.id}`, 303);
});

export default r;

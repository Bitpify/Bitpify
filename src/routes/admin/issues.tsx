// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/**
 * Orders → Payment issues: orders whose payment needs a person (lib/issues.ts).
 * The list shows no buyer details: the order page opens those, and logs it.
 */
import { Hono } from 'hono';
import type { AppEnv, OrderView } from '../../types';
import { flash } from '../../lib/auth';
import { fmtDate, relTime, str } from '../../lib/util';
import { getOrder, invoiceTotal, ORDER_SELECT } from '../../lib/orders';
import { isOwner } from '../../lib/permissions';
import { acceptUnderpayment, issueActions, issueLabel, refundIssue, refundPlan, resolveIssue } from '../../lib/issues';
import { mailConfigured } from '../../lib/mail';
import { overpaymentThresholdLabel } from '../../lib/site';
import { appOfShop, noRefundMessage } from '../../lib/paymentApp';
import { Amount, Banner, EmptyState, PageHeader, PayBadge } from '../../views/ui';
import { logActivity, render, who } from './common';

const r = new Hono<AppEnv>();
const PER_PAGE = 50;

/** What each issue means and what usually fixes it, in plain words. */
const EXPLAIN: Record<string, string> = {
  underpaid: 'The invoice expired after the buyer paid only part of it. The money is in your wallet and the stock is still reserved. Accept it and ship, or refund what was paid and cancel the order.',
  overpaid: 'The buyer paid more than the invoice. The order went ahead as paid. Nothing is sent back by itself: refund only the extra, or keep it if you agreed that with the buyer.',
  late: 'A payment arrived after the order, a change to its items, or the code it was sent to was cancelled or had expired, and the stock may have gone back. Refund it, or ship by hand after checking stock.',
  double: 'An earlier invoice of this order was paid too, after the order was already paid. Refund that second payment.',
  unknown_invoice: 'Money arrived on an invoice that names this order but that this shop did not create, so it does not count as payment. Check it in your payment app.',
  invalid: 'The payment app marked the invoice Invalid after the order was paid. Check the payment in your payment app before shipping.',
  old_connection: 'This order\'s invoice was made on a previous payment app connection, so its status can no longer be read here. Check it in that payment app, then mark the order paid or cancel it.',
};

const loadOpen = async (db: D1Database, resolved: boolean, page: number) => (await db.prepare(
  `${ORDER_SELECT} WHERE COALESCE(m.issue, '') <> '' AND m.issue_resolved_at IS ${resolved ? 'NOT ' : ''}NULL ORDER BY ${resolved ? 'm.issue_resolved_at' : 'm.issue_at'} DESC LIMIT ?1 OFFSET ?2`,
).bind(PER_PAGE + 1, (page - 1) * PER_PAGE).all<OrderView>()).results ?? [];

export const countOpenIssues = async (db: D1Database) =>
  (await db.prepare("SELECT COUNT(*) AS n FROM cms_order_meta WHERE issue <> '' AND issue_resolved_at IS NULL").first<{ n: number }>())?.n ?? 0;

r.get('/', async (c) => {
  const resolved = c.req.query('status') === 'resolved';
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const rows = await loadOpen(c.env.DB, resolved, page);
  const open = await countOpenIssues(c.env.DB);
  return render(c, 'Payment issues', 'issues', (
    <div class="page">
      <PageHeader title="Payment issues" sub="Orders whose payment needs a decision: underpaid, overpaid, paid twice, paid late, or an invoice this shop can't read. Each one stays here until someone resolves it." />
      <div class="card card-flush">
        <nav class="tabs" aria-label="Status">
          <a href="/admin/orders/issues" class={resolved ? '' : 'on'} aria-current={resolved ? undefined : 'page'}>Open <span class="tab-n">{open}</span></a>
          <a href="/admin/orders/issues?status=resolved" class={resolved ? 'on' : ''} aria-current={resolved ? 'page' : undefined}>Resolved</a>
        </nav>
        {rows.length ? (
          <table class="tbl">
            <thead><tr><th>Order</th><th>Issue</th><th>Payment</th><th>{resolved ? 'Resolved' : 'Since'}</th><th class="num">Order total</th></tr></thead>
            <tbody>
              {rows.slice(0, PER_PAGE).map((o) => (
                <tr class="click" data-href={`/admin/orders/issues/${o.id}`}>
                  <td><a class="strong mono" href={`/admin/orders/issues/${o.id}`}>{o.id}</a></td>
                  <td><span class={`badge ${resolved ? '' : o.issue === 'overpaid' ? 'b-warn' : 'b-bad'}`}>{issueLabel(o.issue!)}</span></td>
                  <td><PayBadge o={o} /></td>
                  <td class="nowrap" title={fmtDate((resolved ? o.issue_resolved_at : o.issue_at) ?? 0)}>{relTime((resolved ? o.issue_resolved_at : o.issue_at) ?? 0)}</td>
                  <td class="num"><Amount cents={invoiceTotal(o)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState title={resolved ? 'Nothing resolved yet' : 'No payment issues'}>
            {resolved ? 'Resolved issues show here, with what was done.' : 'When a payment is short, too much, late or on the wrong invoice, the order shows up here with what you can do about it.'}
          </EmptyState>
        )}
      </div>
      {rows.length > PER_PAGE || page > 1 ? (
        <p class="mt-16">{page > 1 ? <a href={`/admin/orders/issues?${resolved ? 'status=resolved&' : ''}page=${page - 1}`}>← Newer</a> : null} {rows.length > PER_PAGE ? <a href={`/admin/orders/issues?${resolved ? 'status=resolved&' : ''}page=${page + 1}`}>Older →</a> : null}</p>
      ) : null}
    </div>
  ));
});

r.get('/:id', async (c) => {
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o || !o.issue) return c.notFound();
  // Refunding and accepting move money: the owner's (lib/permissions.ts). Staff see the issue and can resolve it.
  const owner = isOwner(c.var.admin);
  const acts = issueActions(o).filter((a) => owner || a === 'resolve');
  const plan = refundPlan(o);
  const mail = mailConfigured(c.env);
  const app = appOfShop(c.var.settings, c.env);
  return render(c, `Payment issue ${o.id}`, 'issues', (
    <div class="page page-narrow">
      <PageHeader title={issueLabel(o.issue)} back="/admin/orders/issues" sub={<>Order <a class="mono" href={`/admin/orders/${o.id}`}>{o.id}</a> · since {fmtDate(o.issue_at ?? 0)}</>} />
      {o.issue_resolved_at
        ? <Banner tone="ok" title="Resolved.">{fmtDate(o.issue_resolved_at)} · {o.issue_resolution}{o.issue_payout_link ? <> · <a href={o.issue_payout_link} rel="noopener noreferrer" target="_blank">Refund claim link</a></> : null}</Banner>
        : <Banner tone={o.issue === 'overpaid' ? 'warn' : 'err'} title="What happened.">{EXPLAIN[o.issue]}{o.issue === 'overpaid' ? ` Your Pay with Bitcoin page says you send back overpayments of ${overpaymentThresholdLabel()} or more.` : ''}</Banner>}
      <div class="card">
        <dl class="kv">
          <dt>Order status</dt><dd><PayBadge o={o} /></dd>
          <dt>Order total</dt><dd><Amount cents={invoiceTotal(o)} /></dd>
          {o.issue_invoice || o.btcpay_invoice_id ? <><dt>Invoice</dt><dd class="mono">{o.issue_invoice || o.btcpay_invoice_id}</dd></> : null}
          {o.flag_note ? <><dt>Note</dt><dd>{o.flag_note}</dd></> : null}
        </dl>
      </div>
      {acts.includes('accept') ? (
        <form class="card" method="post" action={`/admin/orders/issues/${o.id}/accept`} data-confirm="Mark this order paid with the partial payment?">
          <div class="card-h"><h2>Accept and mark paid</h2></div>
          <p class="muted mt-0">Keep the partial payment and let the order go ahead: it is marked paid and the buyer gets the payment confirmation.</p>
          <div class="field"><label for="acc-note">Note (optional)</label><input id="acc-note" name="note" maxlength={200} placeholder="e.g. short by the network fee, agreed with the buyer" /></div>
          <button class="btn btn-primary" type="submit">Accept and mark paid</button>
        </form>
      ) : null}
      {acts.includes('refund') && plan && !app.refunds ? (
        <div class="card"><div class="card-h"><h2>Refund {plan.what}</h2></div><p class="muted m-0">{noRefundMessage(app)} Then use “Mark as resolved” below and say what you did.</p></div>
      ) : null}
      {acts.includes('refund') && plan && app.refunds ? (
        <form class="card" method="post" action={`/admin/orders/issues/${o.id}/refund`} data-confirm={`Create a refund of ${plan.what} in BTCPay?${o.issue === 'underpaid' ? ' The order is cancelled too.' : ''}`}>
          <div class="card-h"><h2>Refund {plan.what}</h2></div>
          <p class="muted mt-0">BTCPay makes a refund link for {plan.what} and works out the amount itself. The buyer enters their address on that link; you approve the payout in BTCPay.{o.issue === 'underpaid' ? ' The order is cancelled and its reserved stock goes back.' : ''}</p>
          <div class="field"><label for="ref-note">Note (optional)</label><input id="ref-note" name="note" maxlength={200} /></div>
          <label class="check"><input type="checkbox" name="email" value="1" checked={mail} disabled={!mail} /> Email the buyer the claim link{mail ? '' : ' (email is not set up)'}</label>
          <button class="btn mt-16" type="submit">Create the refund</button>
        </form>
      ) : null}
      {!owner && issueActions(o).some((a) => a !== 'resolve') ? (
        <div class="card"><p class="muted m-0">Refunding or accepting the payment is up to the store owner. Ask them, or mark the issue resolved once it is handled.</p></div>
      ) : null}
      {acts.includes('resolve') ? (
        <form class="card" method="post" action={`/admin/orders/issues/${o.id}/resolve`}>
          <div class="card-h"><h2>Mark as resolved</h2></div>
          <p class="muted mt-0">For anything you handled in your payment app or with the buyer. Say what you did; it goes on the order's timeline.</p>
          <div class="field"><label for="res-note">What you did</label><input id="res-note" name="note" required maxlength={200} /></div>
          <button class="btn" type="submit">Mark as resolved</button>
        </form>
      ) : null}
    </div>
  ));
});

const act = (fn: (c: any, o: OrderView, note: string, b: Record<string, unknown>) => Promise<{ ok: true; message: string } | { ok: false; error: string }>) => async (c: any) => {
  const o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o || !o.issue) return c.notFound();
  const b = await c.req.parseBody();
  const res = await fn(c, o, str(b.note, 200), b);
  if (res.ok) { flash(c, 'ok', res.message); await logActivity(c, `payment issue on ${o.id} (${issueLabel(o.issue)}): ${res.message}`); }
  else flash(c, 'err', res.error);
  return c.redirect(`/admin/orders/issues/${o.id}`, 303);
};

r.post('/:id/resolve', act((c, o, note) => resolveIssue(c.env, o, note, who(c))));
r.post('/:id/accept', act((c, o, note) => acceptUnderpayment(c.env, c.var.settings, o, note, who(c))));
r.post('/:id/refund', act(async (c, o, note, b) => {
  return refundIssue(c.env, c.var.settings, o, { note, by: who(c), emailBuyer: !!b.email && mailConfigured(c.env) });
}));

export default r;

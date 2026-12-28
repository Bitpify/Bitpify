// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The rest of a pre-order paid with a deposit (lib/balances.ts), on the order page. Mounted at /admin/orders. */
import { Hono } from 'hono';
import { awaitsBalance, BALANCE_DAYS, balanceCents, onTerms } from '../../core/deposits';
import { flash } from '../../lib/auth';
import { askForBalance, balanceInvoices, markBalancePaid, refreshBalance, type BalanceInvoice } from '../../lib/balances';
import { getOrder } from '../../lib/orders';
import { isOwner } from '../../lib/permissions';
import { fmtDate, money } from '../../lib/util';
import type { AppEnv, OrderView } from '../../types';
import { logActivity, who } from './common';

const r = new Hono<AppEnv>();
export default r;

export const loadBalance = (db: D1Database, o: OrderView) => (o.deposit_cents != null || o.terms_days != null ? balanceInvoices(db, o.id) : Promise.resolve([]));

/** Inside the Payment card. `link`: the order page the buyer pays from. */
export const BalanceSection = ({ o, invoices, owner, ready, link }: { o: OrderView; invoices: BalanceInvoice[]; owner: boolean; ready: boolean; link: string }) => {
  if (o.deposit_cents == null) return null;
  const open = awaitsBalance(o), late = !!o.balance_due_at && o.balance_due_at < Date.now();
  return (
    <div class="card-section" data-balance>
      <h3 class="mb-4">Paid in two</h3>
      <dl class="kv">
        <dt>Deposit</dt><dd>{money(o.deposit_cents)}{o.deposit_paid_at ? ` · paid ${fmtDate(o.deposit_paid_at)}` : ' · not paid yet'}</dd>
        {o.balance_open ? <><dt>Rest</dt><dd><b>{money(balanceCents(o))}</b></dd></> : null}
        {!o.balance_open && o.balance_paid_at ? <><dt>Rest</dt><dd>Paid {fmtDate(o.balance_paid_at)}</dd></> : null}
        {open && o.balance_requested_at ? <><dt>Asked for</dt><dd>{fmtDate(o.balance_requested_at)}, to pay by {fmtDate(o.balance_due_at ?? 0, false)}{late ? <> <span class="badge b-bad">Late</span></> : null}</dd></> : null}
        {invoices.map((x) => <><dt>Invoice</dt><dd><span class="mono">{x.invoice_id}</span> · {x.hold === 'pending' && x.status === 'New' ? 'held for your approval in the payment app' : x.status}{x.additional !== 'None' ? ` · ${x.additional}` : ''}</dd></>)}
      </dl>
      {open ? (
        <>
          <p class="hint">Nothing of this order can ship until the rest is paid. The buyer opens the invoice from their order page, so its BTC amount is fixed when they pay. Nothing is cancelled by itself if they don’t.</p>
          {ready ? (
            <form method="post" action={`/admin/orders/${o.id}/balance/ask`}>
              <div class="hstack" style="align-items:flex-end;flex-wrap:wrap">
                <div class="field m-0"><label for="bal-days">Days to pay</label><input id="bal-days" type="number" name="days" min={BALANCE_DAYS.min} max={BALANCE_DAYS.max} value={String(BALANCE_DAYS.default)} required style="width:110px" /></div>
                <button class="btn btn-primary" type="submit">{o.balance_requested_at ? 'Ask again' : 'Ask for the rest'}</button>
                <button type="button" class="btn" data-copy={link}>Copy the buyer’s link</button>
              </div>
            </form>
          ) : <p class="muted">No payment app is connected, so the buyer can’t pay the rest. Connect one in <a href="/admin/settings/checkout">Settings → Payments</a>.</p>}
          <div class="hstack mt-8" style="flex-wrap:wrap">
            {invoices.some((x) => x.status === 'New' || x.status === 'Processing') ? <form class="inline" method="post" action={`/admin/orders/${o.id}/balance/recheck`}><button class="btn" type="submit">Re-check payment</button></form> : null}
            {owner ? <form class="inline" method="post" action={`/admin/orders/${o.id}/balance/mark-paid`} data-confirm="Mark the rest as paid? Only if the money arrived outside the payment app. The order can then ship, and the buyer gets a confirmation email."><button class="btn btn-plain" type="submit">Mark the rest as paid</button></form> : null}
          </div>
        </>
      ) : null}
    </div>
  );
};

const load = async (c: { env: AppEnv['Bindings']; req: { param(k: string): string | undefined } }) => getOrder(c.env.DB, c.req.param('id') ?? '');

r.post('/:id/balance/ask', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  const days = Number((await c.req.parseBody()).days);
  const res = await askForBalance(c.env, c.var.settings, o, { days, author: who(c) });
  if (res.ok) await logActivity(c, `asked for the rest of ${o.id}`);
  flash(c, res.ok ? 'ok' : 'err', !res.ok ? res.error : res.emailed ? `${o.buyer_email} was asked to pay the rest.` : 'Saved, but the email was not sent (see the timeline). Send the buyer their link yourself.');
  return c.redirect(`/admin/orders/${o.id}`, 303);
});

r.post('/:id/balance/recheck', async (c) => {
  const o = await load(c);
  if (!o) return c.notFound();
  await refreshBalance(c.env, c.var.settings, o.id, 0);
  const after = (await getOrder(c.env.DB, o.id))!;
  flash(c, 'ok', after.balance_open ? (onTerms(after) ? 'It is not paid yet.' : 'The rest is not paid yet.') : onTerms(o) ? 'It is paid.' : 'The rest is paid.');
  return c.redirect(`/admin/orders/${o.id}`, 303);
});

r.post('/:id/balance/mark-paid', async (c) => {
  if (!isOwner(c.var.admin)) return c.text('Only the owner can mark a payment as received.', 403);
  const o = await load(c);
  if (!o) return c.notFound();
  const res = await markBalancePaid(c.env, c.var.settings, o, who(c));
  if (res.ok) await logActivity(c, `${onTerms(o) ? '' : 'rest of '}${o.id} marked as paid`);
  flash(c, res.ok ? 'ok' : 'err', res.ok ? `Marked as paid in full.${o.status === 'paid' ? ' The order can ship.' : ''}` : res.error);
  return c.redirect(`/admin/orders/${o.id}`, 303);
});


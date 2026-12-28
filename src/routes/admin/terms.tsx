// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/** An order on payment terms (lib/terms.ts), on the order page. Mounted at /admin/orders. The payment is lib/balances.ts, shared with deposits (./balance.tsx). */
import { Hono } from 'hono';
import { balanceCents, fullValue, onTerms } from '../../core/deposits';
import { cleanPo, owedBy, TERMS_DAYS, termsOffer, type Owed } from '../../core/terms';
import { flash } from '../../lib/auth';
import type { BalanceInvoice } from '../../lib/balances';
import { getCompany, type Company } from '../../lib/companies';
import { getLines, getOrder } from '../../lib/orders';
import { isOwner } from '../../lib/permissions';
import { acceptOnTerms, moveDueDate, remindNow, takeOff, termsBlocked } from '../../lib/terms';
import { centsToInput, fmtDate, money, parseMoney, str } from '../../lib/util';
import type { Admin, AppEnv, OrderLine, OrderView } from '../../types';
import { logActivity, who } from './common';

const r = new Hono<AppEnv>();
export default r;

/** What the page needs to offer payment terms on an order request; null when it can't have them. */
export async function loadTerms(db: D1Database, o: OrderView, lines: OrderLine[]): Promise<{ company: Company; owed: Owed } | null> {
  if (await termsBlocked(db, o, lines)) return null;
  const company = await getCompany(db, o.company_id!);
  return company && { company, owed: await owedBy(db, company.id) };
}

/**
 * Giving credit is the owner's decision. Staff can accept what the company was already given: at most its own days, within
 * its limit, with nothing overdue. The order itself is one of those waiting, so it is not counted twice.
 */
const withinTerms = (o: OrderView, d: { company: Company; owed: Owed }, days: number, shippingCents: number) => {
  const value = fullValue({ ...o, shipping_cents: shippingCents }), waiting = o.terms_days == null ? d.owed.waitingCents : Math.max(0, d.owed.waitingCents - fullValue(o));
  return days <= (d.company.termsDays ?? 0) && !!termsOffer(d.company, { ...d.owed, waitingCents: waiting }, value, true)?.ok;
};
const OWNER_ONLY = 'Only the owner can do this: it lowers or delays what a company owes.';

/** What a company owes, in one line. */
export const owedText = (t: Pick<Company, 'creditLimitCents'>, owed: Owed): string =>
  `${owed.cents ? `Owes ${money(owed.cents)} on ${owed.orders} order${owed.orders === 1 ? '' : 's'}` : 'Owes nothing now'}${t.creditLimitCents !== null ? `, of at most ${money(t.creditLimitCents)}` : ''}${owed.lateCents ? `. ${money(owed.lateCents)} is overdue` : ''}.`;

/** On an order request of a company: accept it now, paid later. */
export const TermsOffer = ({ o, d, shipping }: { o: OrderView; d: { company: Company; owed: Owed }; shipping: number }) => (
  <form method="post" action={`/admin/orders/${o.id}/terms/accept`} class="card-section" data-terms-offer>
    <h3 class="mb-4">{o.terms_days ? `Accept: the buyer asked to pay within ${o.terms_days} days` : 'Let the company pay later'}</h3>
    <p class="muted">The order can ship at once, and the buyer pays from their order page by the due date. {owedText(d.company, { ...d.owed })}</p>
    <div class="row3">
      <div class="field"><label for="terms-days">Days to pay</label><input id="terms-days" type="number" name="days" min={TERMS_DAYS.min} max={TERMS_DAYS.max} required value={String(o.terms_days ?? d.company.termsDays ?? TERMS_DAYS.default)} /></div>
      <div class="field"><label for="terms-ship">Shipping ({o.currency}) to {o.buyer_country}</label><input id="terms-ship" type="text" name="shipping" inputmode="decimal" required value={centsToInput(shipping)} /></div>
      <div class="field"><label for="terms-po">Buyer’s order number</label><input id="terms-po" type="text" name="po" maxlength={40} value={o.po_number ?? ''} placeholder="Optional" /></div>
    </div>
    <button class="btn btn-primary" type="submit">Accept, payment due later</button>
  </form>
);

/** Inside the Payment card. `link`: the order page the buyer pays from. */
export const TermsSection = ({ o, invoices, admin, ready, link }: { o: OrderView; invoices: BalanceInvoice[]; admin: Admin | null; ready: boolean; link: string }) => {
  if (o.terms_days == null || o.status === 'reserved') return null;
  const open = onTerms(o), late = !!o.balance_due_at && o.balance_due_at < Date.now(), base = `/admin/orders/${o.id}/terms`;
  return (
    <div class="card-section" data-terms>
      <h3 class="mb-4">Payment terms: {o.terms_days} days</h3>
      <dl class="kv">
        {open ? <><dt>To pay</dt><dd><b>{money(balanceCents(o))}</b></dd></> : null}
        {o.balance_due_at && o.status !== 'cancelled' ? <><dt>Due</dt><dd>{fmtDate(o.balance_due_at, false)}{open && late ? <> <span class="badge b-bad">Overdue</span></> : null}</dd></> : null}
        {o.owed_less_cents ? <><dt>Taken off</dt><dd>{money(o.owed_less_cents)}</dd></> : null}
        {!o.balance_open && o.balance_paid_at ? <><dt>Settled</dt><dd>{fmtDate(o.balance_paid_at)}</dd></> : null}
        {invoices.map((x) => <><dt>Invoice</dt><dd><span class="mono">{x.invoice_id}</span> · {x.hold === 'pending' && x.status === 'New' ? 'held for your approval in the payment app' : x.status}{x.additional !== 'None' ? ` · ${x.additional}` : ''}</dd></>)}
      </dl>
      {open ? (
        <>
          <p class="hint">Ship it like a paid order. It counts as a sale when it is paid. The buyer opens the invoice from their order page, so its BTC amount is fixed when they pay. They get a reminder three days before the date, on the day after it, and a week and a month later. Nothing is cancelled by itself.</p>
          {ready ? null : <p class="muted">No payment app is connected, so the buyer can’t pay. Connect one in <a href="/admin/settings/checkout">Settings → Payments</a>.</p>}
          <div class="hstack" style="flex-wrap:wrap">
            <form class="inline" method="post" action={`${base}/remind`}><button class="btn" type="submit">{late ? 'Send overdue notice' : 'Send a reminder'}</button></form>
            <button type="button" class="btn" data-copy={link}>Copy the buyer’s link</button>
            {invoices.some((x) => x.status === 'New' || x.status === 'Processing') ? <form class="inline" method="post" action={`/admin/orders/${o.id}/balance/recheck`}><button class="btn" type="submit">Re-check payment</button></form> : null}
            {isOwner(admin) ? <form class="inline" method="post" action={`/admin/orders/${o.id}/balance/mark-paid`} data-confirm="Mark this order as paid? Only if the money arrived outside the payment app. The buyer gets a confirmation email."><button class="btn btn-plain" type="submit">Mark as paid</button></form> : null}
          </div>
          {isOwner(admin) ? <><details class="mt-8"><summary class="link">Change the due date</summary>
            <form method="post" action={`${base}/due`} class="hstack mt-8" style="align-items:flex-end;flex-wrap:wrap">
              <div class="field m-0"><label for="due-days">Days from today</label><input id="due-days" type="number" name="days" min={TERMS_DAYS.min} max={TERMS_DAYS.max} value="14" required style="width:120px" /></div>
              <label class="check" style="height:36px;align-items:center"><input type="checkbox" name="email" value="1" checked /> Email the buyer</label>
              <button class="btn" type="submit">Save</button>
            </form>
          </details>
          <details class="mt-8"><summary class="link">Take something off</summary>
            <form method="post" action={`${base}/less`} class="mt-8">
              <p class="hint">For goods that came back, or a price you agreed afterwards. Record the return itself under Returns, for the stock.</p>
              <div class="row">
                <div class="field"><label for="less-amount">Amount ({o.currency})</label><input id="less-amount" type="text" name="amount" inputmode="decimal" required placeholder={centsToInput(balanceCents(o))} /></div>
                <div class="field"><label for="less-note">Note</label><input id="less-note" type="text" name="note" maxlength={300} placeholder="Private" /></div>
              </div>
              <div class="hstack"><button class="btn" type="submit">Take off</button><label class="check"><input type="checkbox" name="email" value="1" checked /> Email the buyer the new amount</label></div>
            </form>
          </details></> : null}
        </>
      ) : null}
    </div>
  );
};

type Ctx = import('hono').Context<AppEnv>;
/** Runs a change on the order, says what happened and goes back to it. */
const act = (what: string, run: (c: Ctx, o: OrderView, f: Record<string, unknown>) => Promise<{ ok: true; emailed?: boolean; said: string } | { ok: false; error: string }>) => async (c: Ctx) => {
  const o = await getOrder(c.env.DB, c.req.param('id') ?? '');
  if (!o) return c.notFound();
  const res = await run(c, o, await c.req.parseBody());
  if (res.ok) await logActivity(c, `${what} ${o.id}`);
  flash(c, res.ok ? 'ok' : 'err', res.ok ? `${res.said}${res.emailed === false ? ' No email was sent (see the timeline).' : ''}` : res.error);
  return c.redirect(`/admin/orders/${o.id}`, 303);
};

r.post('/:id/terms/accept', act('accepted on payment terms:', async (c, o, f) => {
  const po = cleanPo(f.po), shippingCents = parseMoney(f.shipping);
  if (po === 'bad') return { ok: false, error: 'The buyer’s order number can have letters, digits, spaces and . _ - / # : (up to 40).' };
  if (shippingCents === null) return { ok: false, error: 'Enter the shipping cost, e.g. 3.00 (0 for free).' };
  const lines = await getLines(c.env.DB, o.id), d = await loadTerms(c.env.DB, o, lines), days = Number(f.days);
  if (!isOwner(c.var.admin) && d && !withinTerms(o, d, days, shippingCents)) return { ok: false, error: 'This is more than the company’s payment terms allow: more days, over its limit, or something is overdue. Only the owner can accept it.' };
  const res = await acceptOnTerms(c.env, c.var.settings, o, { days, author: who(c), shippingCents, po, quiet: true });
  return res.ok ? { ...res, said: 'Accepted. The order can ship, and is paid later.' } : res;
}));
r.post('/:id/terms/due', act('moved the due date of', async (c, o, f) => {
  if (!isOwner(c.var.admin)) return { ok: false, error: OWNER_ONLY };
  const res = await moveDueDate(c.env, c.var.settings, o, { days: Number(f.days), author: who(c), email: !!f.email });
  return res.ok ? { ok: true, emailed: f.email ? res.emailed : undefined, said: 'Due date changed.' } : res;
}));
r.post('/:id/terms/remind', act('reminded the buyer of', async (c, o) => {
  const res = await remindNow(c.env, c.var.settings, o);
  return res.ok ? { ...res, said: res.emailed ? 'Reminder sent.' : '' } : res;
}));
r.post('/:id/terms/less', act('lowered what is owed on', async (c, o, f) => {
  if (!isOwner(c.var.admin)) return { ok: false, error: OWNER_ONLY };
  const res = await takeOff(c.env, c.var.settings, o, { cents: parseMoney(f.amount), note: str(f.note, 300), author: who(c), email: !!f.email });
  return res.ok ? { ok: true, emailed: f.email ? res.emailed : undefined, said: 'Taken off what is owed.' } : res;
}));

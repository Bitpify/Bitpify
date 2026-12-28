// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { Address, AppEnv } from '../types';
import { flash, recordFailure, requireCustomer, tooManyAttempts } from '../lib/auth';
import {
  acceptInvite, addressesOf, cancelInvite, companyOrders, companyOwes, declineInvite, deleteCompanyAddress, inviteToCompany, invitesOf, isRole, membersOf, membershipOf,
  removeMember, saveCompanyAddress, setRole, type Membership,
} from '../lib/companies';
import { companyInviteEmail, sendMail } from '../lib/mail';
import { fmtDate, isEmail, money, moneyOn, publicUrl, str } from '../lib/util';
import { invoiceTotal } from '../lib/orders';
import { balanceCents } from '../core/deposits';
import { owedBy } from '../core/terms';
import { openOrders } from '../lib/pii';
import { PHONE_POLICY } from '../core/store';
import { AddressBlock, FulBadge, PayBadge } from '../views/ui';
import { AccountShell, AddressForm, page } from './account';
import { t } from '../i18n/index.ts';

/**
 * Company in the buyer's account (lib/companies.ts). Every member sees the company, its addresses and how to leave.
 * Only a manager sees its people and all its orders, and changes anything; each write asks for the role again.
 */
const r = new Hono<AppEnv>();
const HOME = '/account/company';
const PER_PAGE = 20;

const mine = async (c: Context<AppEnv>): Promise<Membership | null> => {
  const cu = c.var.customer!;
  return cu.email_verified_at ? membershipOf(c.env.DB, cu.id) : null;
};
const asManager = async (c: Context<AppEnv>) => { const m = await mine(c); return m?.role === 'manager' ? m : null; };
const back = (c: Context<AppEnv>, kind: 'ok' | 'err', text: string) => { flash(c, kind, text); return c.redirect(HOME, 303); };
const roleName = (role: string) => (role === 'manager' ? t('Manager') : t('Buyer'));

r.get(HOME, requireCustomer, async (c) => {
  const m = await mine(c), db = c.env.DB, cu = c.var.customer!;
  if (!m) return c.redirect('/account', 303);
  const boss = m.role === 'manager';
  const pg = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const [addresses, people, invites, orders, due, owed] = await Promise.all([
    addressesOf(db, m.company.id), boss ? membersOf(db, m.company.id) : [], boss ? invitesOf(db, m.company.id) : [],
    boss ? companyOrders(db, m.company.id, PER_PAGE + 1, (pg - 1) * PER_PAGE).then(openOrders) : [],
    boss ? companyOwes(db, m.company.id) : [], boss ? owedBy(db, m.company.id) : null,
  ]);
  const { termsDays, creditLimitCents } = m.company;
  const editing = boss ? addresses.find((a) => a.id === c.req.query('edit')) : undefined, adding = boss && !!c.req.query('new');
  return page(c, t('Company'), (
    <AccountShell active="company" c={c}>
      <h1 style="margin-bottom:6px">{m.company.name}</h1>
      <p class="muted" style="margin-bottom:14px">{m.company.vatId ? `${t('VAT number: {number}', { number: m.company.vatId })} · ` : ''}{t('While you are signed in, your orders are placed for this company and made out to it.')}{termsDays ? ` ${t('Your company has {days} days to pay.', { days: termsDays })}` : ''}</p>

      {boss && owed && (termsDays || due.length) ? (
        <div class="card card-flush" style="margin-bottom:16px" data-owed>
          <div class="card-h" style="padding-bottom:12px"><h2>{t('To pay')}</h2><b>{money(owed.cents)}</b></div>
          {due.length ? (
            <table class="tbl">
              <thead><tr><th>{t('Order')}</th><th>{t('Due')}</th><th>{t('Your reference')}</th><th class="num">{t('To pay')}</th></tr></thead>
              <tbody>
                {due.map((o) => (
                  <tr>
                    <td><a class="strong mono" href={`/account/orders/${o.id}`}>{o.id}</a></td>
                    <td>{fmtDate(o.balance_due_at ?? 0, false)}<div><PayBadge o={o} /></div></td>
                    <td>{o.po_number ?? <span class="subtle">—</span>}</td>
                    <td class="num">{moneyOn(o, balanceCents(o))}{o.buyer_currency ? <div class="subtle fs-12">{money(balanceCents(o))}</div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p class="muted" style="padding:0 16px 16px;margin:0">{t('Nothing to pay right now.')}</p>}
          {termsDays && creditLimitCents !== null ? <p class="hint" style="padding:12px 16px 14px;margin:0">{t('Your company can owe up to {amount} at once.', { amount: money(creditLimitCents) })}</p> : null}
        </div>
      ) : null}

      {boss ? (
        <div class="card card-flush" style="margin-bottom:16px">
          <div class="card-h" style="padding-bottom:12px"><h2>{t('Company orders')}</h2></div>
          {orders.length ? (
            <table class="tbl">
              <thead><tr><th>{t('Order')}</th><th>{t('Ordered by')}</th><th>{t('Payment')}</th><th>{t('Delivery')}</th><th class="num">{t('Total')}</th></tr></thead>
              <tbody>
                {orders.slice(0, PER_PAGE).map((o) => (
                  <tr>
                    <td><a class="strong mono" href={`/account/orders/${o.id}`}>{o.id}</a><div class="subtle fs-12">{fmtDate(o.created_ms, false)}</div></td>
                    <td>{o.pii_erased_at ? <span class="subtle">—</span> : o.buyer_name}</td>
                    <td><PayBadge o={o} /></td>
                    <td>{o.status === 'paid' || o.status === 'shipped' ? <FulBadge o={o} /> : <span class="subtle">—</span>}</td>
                    <td class="num">{moneyOn(o, invoiceTotal(o))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p class="muted" style="padding:0 16px 16px;margin:0">{t('No orders yet')}</p>}
          {pg > 1 || orders.length > PER_PAGE ? (
            <div class="pager" style="display:flex;gap:8px;padding:12px 16px">
              {pg > 1 ? <a class="btn" href={`${HOME}?page=${pg - 1}`}>{t('← Newer')}</a> : null}
              {orders.length > PER_PAGE ? <a class="btn" href={`${HOME}?page=${pg + 1}`}>{t('Older →')}</a> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {boss ? (
        <div class="card" style="margin-bottom:16px">
          <h2 style="margin-bottom:4px">{t('People')}</h2>
          <p class="muted" style="margin-bottom:12px">{t('A buyer orders for the company. A manager also sees all its orders and changes its people and addresses.')}</p>
          {people.map((p) => (
            <div class="spread person-row">
              <div><b>{p.name || p.email}</b>{p.id === cu.id ? <span class="subtle"> · {t('you')}</span> : null}<div class="muted fs-13">{p.name ? `${p.email} · ` : ''}{roleName(p.role)}</div></div>
              {p.id === cu.id ? null : (
                <form class="inline hstack" method="post" action={`${HOME}/people/${p.id}`}>
                  <button class="btn" name="action" value={p.role === 'manager' ? 'buyer' : 'manager'} type="submit" aria-label={`${p.role === 'manager' ? t('Make a buyer') : t('Make a manager')}: ${p.email}`}>{p.role === 'manager' ? t('Make a buyer') : t('Make a manager')}</button>
                  <button class="btn btn-plain" name="action" value="remove" type="submit" aria-label={`${t('Remove')}: ${p.email}`}>{t('Remove')}</button>
                </form>
              )}
            </div>
          ))}
          {invites.map((i) => (
            <div class="spread person-row">
              <div><b>{i.email}</b><div class="muted fs-13">{roleName(i.role)} · {t('Invited, until {date}', { date: fmtDate(i.expires_at, false) })}</div></div>
              <form class="inline" method="post" action={`${HOME}/invites/${i.id}/cancel`}><button class="btn btn-plain" type="submit" aria-label={`${t('Cancel the invitation')}: ${i.email}`}>{t('Cancel the invitation')}</button></form>
            </div>
          ))}
          <form method="post" action={`${HOME}/invite`} style="margin-top:14px">
            <div class="row">
              <div class="field"><label for="ci-email">{t('Invite by email')}</label><input id="ci-email" type="email" name="email" required maxlength={254} autocomplete="off" /></div>
              <div class="field"><label for="ci-role">{t('Role')}</label><select id="ci-role" name="role"><option value="buyer">{t('Buyer')}</option><option value="manager">{t('Manager')}</option></select></div>
            </div>
            <button class="btn btn-primary" type="submit">{t('Send invitation')}</button>
          </form>
        </div>
      ) : null}

      <div class="spread" style="margin-bottom:10px"><h2 style="margin:0">{t('Delivery addresses')}</h2>{boss && !adding && !editing ? <a class="btn" href={`${HOME}?new=1#address`}>{t('Add address')}</a> : null}</div>
      <p class="muted" style="margin-bottom:12px">{t('Everyone who buys for the company can pick one of these at checkout.')}</p>
      {adding || editing ? <div id="address" style="margin-bottom:16px"><AddressForm label a={editing ?? { is_default: addresses.length ? 0 : 1 }} action={editing ? `${HOME}/addresses/${editing.id}` : `${HOME}/addresses`} submit={editing ? t('Update address') : t('Save address')} /></div> : null}
      {addresses.length ? (
        <div class="addr-grid">
          {addresses.map((a) => (
            <div class="card">
              {a.label || a.is_default ? <div style="margin-bottom:8px" class="hstack">{a.label ? <b>{a.label}</b> : null}{a.is_default ? <span class="badge b-accent">{t('Default')}</span> : null}</div> : null}
              <AddressBlock a={a} />
              {boss ? <><hr /><div class="hstack">
                <a class="btn" href={`${HOME}?edit=${a.id}#address`}>{t('Edit')}</a>
                <form class="inline" method="post" action={`${HOME}/addresses/${a.id}/delete`}><button class="btn btn-plain" type="submit">{t('Delete')}</button></form>
              </div></> : null}
            </div>
          ))}
        </div>
      ) : !adding ? <div class="card empty"><b>{t('No saved addresses')}</b></div> : null}

      <form method="post" action={`${HOME}/leave`} style="margin-top:20px">
        <button class="btn btn-plain" type="submit">{t('Stop buying for {company}', { company: m.company.name })}</button>
        <p class="hint">{t('Your account stays, with the orders you placed. The company keeps its orders too.')}</p>
      </form>
    </AccountShell>
  ), { heading: t('My account') });
});

// ── Invitations ─────────────────────────────────────────────────────────
r.post('/account/invites/:id', requireCustomer, async (c) => {
  const cu = c.var.customer!;
  if (!cu.email_verified_at) return c.redirect('/account', 303);
  const id = c.req.param('id'), action = (await c.req.parseBody()).action;
  if (action === 'decline') { await declineInvite(c.env.DB, cu.email_key!, id); flash(c, 'ok', t('Invitation declined.')); return c.redirect('/account', 303); }
  if (action !== 'accept') return c.redirect('/account', 303);
  const res = await acceptInvite(c.env.DB, cu, id);
  if (res === 'ok') return back(c, 'ok', t('You now buy for this company.'));
  flash(c, 'err', res === 'elsewhere' ? t('You already buy for another company. Leave it first, then accept this invitation.') : t('This invitation is no longer open. Ask for a new one.'));
  return c.redirect('/account', 303);
});

r.post(`${HOME}/invite`, requireCustomer, async (c) => {
  const m = await asManager(c);
  if (!m) return c.notFound();
  const f = await c.req.parseBody(), email = str(f.email, 254).toLowerCase();
  if (!isEmail(email)) return back(c, 'err', t('Enter a valid email address.'));
  // Each one is an email this shop sends to someone a customer names.
  if (await tooManyAttempts(c, 'coinvite', m.company.id)) return back(c, 'err', t('Too many attempts — try again in 15 minutes.'));
  await recordFailure(c, 'coinvite', m.company.id);
  const res = await inviteToCompany(c.env.DB, m.company.id, email, isRole(f.role) ? f.role : 'buyer');
  if (res === 'member') return back(c, 'ok', t('This person already buys for the company.'));
  if (res === 'full') return back(c, 'err', t('A company can have up to 100 people. Remove someone first.'));
  const sent = await sendMail(c.env, { to: email, ...companyInviteEmail(c.var.settings, m.company.name, publicUrl(c, '/account')) });
  return back(c, sent.ok ? 'ok' : 'err', sent.ok ? t('Invitation sent to {email}.', { email }) : t('The invitation is saved, but the email could not be sent. Tell them to sign in here with this email.'));
});

r.post(`${HOME}/invites/:id/cancel`, requireCustomer, async (c) => {
  const m = await asManager(c);
  if (!m) return c.notFound();
  await cancelInvite(c.env.DB, m.company.id, c.req.param('id'));
  return back(c, 'ok', t('Invitation cancelled.'));
});

// ── People ──────────────────────────────────────────────────────────────
r.post(`${HOME}/people/:id`, requireCustomer, async (c) => {
  const m = await asManager(c), id = c.req.param('id');
  if (!m) return c.notFound();
  const action = (await c.req.parseBody()).action;
  const done = action === 'remove' ? await removeMember(c.env.DB, m.company.id, id, true) : isRole(action) ? await setRole(c.env.DB, m.company.id, id, action, true) : false;
  return done ? back(c, 'ok', t('Saved.')) : back(c, 'err', t('Nothing changed. A company needs at least one manager.'));
});

r.post(`${HOME}/leave`, requireCustomer, async (c) => {
  const m = await mine(c);
  if (!m) return c.redirect('/account', 303);
  if (!(await removeMember(c.env.DB, m.company.id, c.var.customer!.id, true))) return back(c, 'err', t('You are its only manager. Make someone else a manager first.'));
  flash(c, 'ok', t('You no longer buy for {company}.', { company: m.company.name }));
  return c.redirect('/account', 303);
});

// ── Addresses ───────────────────────────────────────────────────────────
async function save(c: Context<AppEnv>, id: string | null) {
  const m = await asManager(c);
  if (!m) return c.notFound();
  const f = await c.req.parseBody();
  const a = readCompanyAddress(f);
  if (!a) {
    flash(c, 'err', PHONE_POLICY === 'required' ? t('Name, phone, address, city, postal code and country are all required (same as checkout).') : t('Name, address, city, postal code and country are all required (same as checkout).'));
    return c.redirect(id ? `${HOME}?edit=${id}#address` : `${HOME}?new=1#address`, 303);
  }
  const ok = await saveCompanyAddress(c.env.DB, m.company.id, id, a, !!f.is_default);
  return ok ? back(c, 'ok', t('Address saved.')) : back(c, 'err', t('A company can save up to 50 addresses. Delete one first.'));
}
r.post(`${HOME}/addresses`, requireCustomer, (c) => save(c, null));
r.post(`${HOME}/addresses/:id`, requireCustomer, (c) => save(c, c.req.param('id')));
r.post(`${HOME}/addresses/:id/delete`, requireCustomer, async (c) => {
  const m = await asManager(c);
  if (!m) return c.notFound();
  await deleteCompanyAddress(c.env.DB, m.company.id, c.req.param('id'));
  return back(c, 'ok', t('Address deleted.'));
});

/** An address form as posted, or null when a field checkout needs is missing. Shared with the admin (routes/admin/companies.tsx). */
export function readCompanyAddress(f: Record<string, unknown>): (Omit<Address, 'id' | 'customer_id' | 'is_default' | 'created_at'> & { label: string }) | null {
  const a = {
    label: str(f.label, 80), name: str(f.name, 200), phone: PHONE_POLICY === 'off' ? '' : str(f.phone, 40), address: str(f.address, 300),
    city: str(f.city, 80), postal_code: str(f.postal_code, 20), country: str(f.country, 80),
  };
  return a.name && (PHONE_POLICY !== 'required' || a.phone) && a.address && a.city && a.postal_code && a.country ? a : null;
}

export default r;

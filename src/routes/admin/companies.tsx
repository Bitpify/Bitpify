// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import {
  addressesOf, cancelInvite, companyOrders, deleteCompany, deleteCompanyAddress, getCompany, inviteToCompany, invitesOf, isRole, listCompanies, membersOf,
  removeMember, saveCompany, saveCompanyAddress, saveCompanyTerms, setRole, type Company, type CompanyAddress, type CompanyPii,
} from '../../lib/companies';
import { listCatalogs, setCompanyCatalog } from '../../lib/catalogs';
import { companyInviteEmail, sendMail } from '../../lib/mail';
import { openOrders } from '../../lib/pii';
import { centsToInput, fmtDate, isEmail, money, parseMoney, publicUrl, str } from '../../lib/util';
import { owedBy, owedByAll, TERMS_DAYS, type Owed } from '../../core/terms';
import { owedText } from './terms';
import { DEFAULT_COUNTRY, PHONE_POLICY } from '../../core/store';
import { AddressBlock, Icon, PageHeader } from '../../views/ui';
import { readCompanyAddress } from '../companyAccount';
import { can, isOwner } from '../../lib/permissions';
import { logAccess, OrderTable, render } from './common';

/** Customers → Companies (lib/companies.ts). Under the Customers permission; every view and change is in the access log. */
const r = new Hono<AppEnv>();
const BASE = '/admin/companies';
const NONE: CompanyPii = { name: '', vatId: '', phone: '', note: '', billingEmail: '' };

const read = (f: Record<string, unknown>): CompanyPii => ({ name: str(f.name, 200), vatId: str(f.vat_id, 40), phone: str(f.phone, 40), billingEmail: str(f.billing_email, 254).toLowerCase(), note: String(f.note ?? '').slice(0, 2000).trim() });

const Details = ({ v, action, submit, catalogs = [], catalog = null, prices }: { v: CompanyPii; action: string; submit: string; catalogs?: { id: number; title: string }[]; catalog?: number | null; /** May change prices (the Discounts permission). */ prices: boolean }) => (
  <form class="card" method="post" action={action}>
    <h2 class="mb-12">Company</h2>
    <div class="field"><label for="co-name">Name</label><input id="co-name" type="text" name="name" required maxlength={200} value={v.name} /><span class="hint">On its orders, invoices and emails.</span></div>
    <div class="row">
      <div class="field"><label for="co-vat">VAT number</label><input id="co-vat" type="text" name="vat_id" maxlength={40} value={v.vatId} placeholder="DE123456789" /></div>
      <div class="field"><label for="co-phone">Phone</label><input id="co-phone" type="tel" name="phone" maxlength={40} value={v.phone} /></div>
    </div>
    <p class="hint" style="margin-top:-6px;margin-bottom:14px">The VAT number goes on every order. With <a href="/admin/settings/taxes">Buying for a business</a> on, it is checked at each order, and VAT is left out where the rules allow it.</p>
    <div class="field"><label for="co-billing">Email for invoices</label><input id="co-billing" type="email" name="billing_email" maxlength={254} value={v.billingEmail} placeholder="accounts@example.com" /><span class="hint">Optional. Emails about orders on payment terms also go here. They link to the order, with its items and prices.</span></div>
    <div class="field"><label for="co-catalog">Catalog</label><select id="co-catalog" name="catalog" disabled={!prices}><option value="">None: the shop as everyone sees it</option>{catalogs.map((x) => <option value={String(x.id)} selected={x.id === catalog}>{x.title}</option>)}</select><span class="hint">Which products its buyers see, and at which prices. {prices ? <a href="/admin/catalogs">Catalogs</a> : 'Changing it needs the Discounts permission.'}</span></div>
    <div class="field"><label for="co-note">Note</label><textarea id="co-note" name="note" rows={3} maxlength={2000} placeholder="Private: the company never sees this">{v.note}</textarea></div>
    <button class="btn btn-primary" type="submit">{submit}</button>
  </form>
);

/** Only the owner lends money: staff see it. */
const Terms = ({ co, owed, owner, base }: { co: Company; owed: Owed; owner: boolean; base: string }) => (
  <form class="card" method="post" action={`${base}/terms`} id="terms">
    <h2 class="mb-8">Payment terms</h2>
    <p class="muted mb-12">{co.termsDays === null && !owed.orders ? 'This company pays at checkout, like everyone.' : <>{owedText(co, owed)} {owed.orders ? <a href={`/admin/orders?tab=${owed.lateOrders ? 'overdue' : 'terms'}`}>See orders</a> : null}</>}</p>
    <fieldset disabled={!owner} style="border:0;margin:0;padding:0;min-width:0">
      <div class="row">
        <div class="field"><label for="tm-days">Days to pay</label><input id="tm-days" type="number" name="days" min={TERMS_DAYS.min} max={TERMS_DAYS.max} value={co.termsDays === null ? '' : String(co.termsDays)} placeholder="Pays at checkout" /></div>
        <div class="field"><label for="tm-limit">May owe at most</label><input id="tm-limit" type="text" name="limit" inputmode="decimal" value={co.creditLimitCents === null ? '' : centsToInput(co.creditLimitCents)} placeholder="No limit" /></div>
      </div>
      <p class="hint" style="margin-top:-6px;margin-bottom:12px">With a number of days, its buyers can choose at checkout to pay later. The order ships like a paid one, and they pay it in Bitcoin by the due date. An order above the limit is paid at checkout.</p>
      <label class="check mb-12"><input type="checkbox" name="pause" value="1" checked={co.termsPause} /> While an order is overdue, new ones are paid at checkout</label>
      {owner ? <button class="btn btn-primary" type="submit">Save terms</button> : <p class="hint m-0">Only the owner can change these.</p>}
    </fieldset>
  </form>
);

r.get('/', async (c) => {
  const q = str(c.req.query('q'), 100);
  const [all, owed] = await Promise.all([listCompanies(c.env.DB), owedByAll(c.env.DB)]);
  const list = q ? all.filter((x) => [x.name, x.vatId].some((s) => s.toLowerCase().includes(q.toLowerCase()))) : all;
  await logAccess(c, 'Viewed companies', '');
  return render(c, 'Companies', 'companies', (
    <div class="page">
      <PageHeader title="Companies" sub="Business customers with several buyers. Signed in, each of them orders for the company."><a class="btn btn-primary" href={`${BASE}/new`}><Icon name="plus" />Add company</a></PageHeader>
      {all.length ? (
        <div class="card card-flush">
          <form class="toolbar" method="get" style="padding:12px 16px"><label class="sr-only" for="co-q">Search companies</label><input id="co-q" type="search" name="q" value={q} placeholder="Name or VAT number" style="max-width:320px" /></form>
          {list.length ? (
            <table class="tbl">
              <thead><tr><th>Company</th><th class="num">People</th><th class="num">Orders</th><th class="num">Paid</th><th class="num">Owes</th></tr></thead>
              <tbody>{list.map((x) => (
                <tr class="click" data-href={`${BASE}/${x.id}`}>
                  <td><a class="strong" href={`${BASE}/${x.id}`}>{x.name}</a>{x.vatId ? <div class="subtle fs-12">{x.vatId}</div> : null}</td>
                  <td class="num">{x.people}</td><td class="num">{x.orders}</td><td class="num">{money(x.paidCents)}</td><td class="num">{owed.get(x.id) ? <>{money(owed.get(x.id)!.cents)}{owed.get(x.id)!.lateCents ? <div><span class="badge b-bad">Overdue</span></div> : null}</> : <span class="subtle">—</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          ) : <div class="empty"><b>No company matches “{q}”</b></div>}
        </div>
      ) : <div class="card empty"><b>No companies yet</b>Add one, then invite the people who buy for it.</div>}
    </div>
  ));
});

r.get('/new', async (c) => render(c, 'Add company', 'companies', (
  <div class="page"><PageHeader title="Add company" back={BASE} sub="Next, you invite its people." /><div style="max-width:720px"><Details v={NONE} action={`${BASE}/new`} submit="Add company" catalogs={await listCatalogs(c.env.DB)} prices={can(c.var.admin!, 'discounts')} /></div></div>
)));

r.post('/new', async (c) => {
  const f = await c.req.parseBody(), v = read(f);
  if (!v.name || (v.billingEmail && !isEmail(v.billingEmail))) { flash(c, 'err', v.name ? 'The email for invoices is not an email address.' : 'Enter the company name.'); return c.redirect(`${BASE}/new`, 303); }
  const id = await saveCompany(c.env.DB, null, v);
  if (can(c.var.admin!, 'discounts')) await setCompanyCatalog(c.env.DB, id, Number(f.catalog) || null);
  await logAccess(c, 'Added company', id);
  flash(c, 'ok', 'Company added. Invite the people who buy for it.');
  return c.redirect(`${BASE}/${id}`, 303);
});

const Address = ({ base, a }: { base: string; a?: CompanyAddress }) => {
  const k = a?.id ?? 'new';
  const F = ({ n, l, v, req, max = 200 }: { n: string; l: string; v?: string; req?: boolean; max?: number }) => <div class="field"><label for={`${n}-${k}`}>{l}</label><input id={`${n}-${k}`} type="text" name={n} value={v ?? ''} required={req} maxlength={max} /></div>;
  return (
    <form method="post" action={a ? `${base}/addresses/${a.id}` : `${base}/addresses`} style="margin-top:10px">
      <F n="label" l="Name of this address (optional)" v={a?.label} max={80} />
      <div class="row"><F n="name" l="Full name" v={a?.name} req />{PHONE_POLICY === 'off' ? null : <F n="phone" l={PHONE_POLICY === 'required' ? 'Phone' : 'Phone (optional)'} v={a?.phone} req={PHONE_POLICY === 'required'} max={40} />}</div>
      <F n="address" l="Street address" v={a?.address} req max={300} />
      <div class="row3"><F n="city" l="City" v={a?.city} req max={80} /><F n="postal_code" l="Postal code" v={a?.postal_code} req max={20} /><F n="country" l="Country" v={a?.country ?? DEFAULT_COUNTRY} req max={80} /></div>
      <label class="check mb-12"><input type="checkbox" name="is_default" value="1" checked={!!a?.is_default} /> Use at checkout by default</label>
      <button class="btn" type="submit">Save address</button>
    </form>
  );
};

const load = async (c: Context<AppEnv>): Promise<Company | null> => getCompany(c.env.DB, c.req.param('id') ?? '');

r.get('/:id', async (c) => {
  const co = await load(c), db = c.env.DB;
  if (!co) return c.notFound();
  const seeOrders = can(c.var.admin!, 'orders'), manage = can(c.var.admin!, 'customers');
  const [people, invites, addresses, orders] = await Promise.all([membersOf(db, co.id), invitesOf(db, co.id), addressesOf(db, co.id), seeOrders ? companyOrders(db, co.id, 50).then(openOrders) : []]);
  await logAccess(c, 'Viewed company', co.id);
  const base = `${BASE}/${co.id}`;
  return render(c, co.name, 'companies', (
    <div class="page">
      <PageHeader title={co.name} back={BASE} sub={co.vatId || undefined}>{seeOrders && manage ? <a class="btn btn-primary" href={`/admin/orders/new?company=${co.id}`}><Icon name="plus" />Create order</a> : null}</PageHeader>
      <div class="cols">
        <div>
          <div class="card">
            <h2 class="mb-8">People</h2>
            <p class="muted mb-12">A buyer orders for the company. A manager also sees all its orders and changes its people and addresses.</p>
            {people.map((p) => (
              <div class="spread person-row">
                <div><a class="strong" href={`/admin/customers/view?k=${p.emailKey}`}>{p.name || p.email}</a><div class="muted fs-13">{p.name ? `${p.email} · ` : ''}{p.role === 'manager' ? 'Manager' : 'Buyer'} since {fmtDate(p.created_at, false)}</div></div>
                <form class="inline hstack" method="post" action={`${base}/people/${p.id}`}>
                  <button class="btn" name="action" value={p.role === 'manager' ? 'buyer' : 'manager'} type="submit" aria-label={`Make ${p.email} a ${p.role === 'manager' ? 'buyer' : 'manager'}`}>Make {p.role === 'manager' ? 'buyer' : 'manager'}</button>
                  <button class="btn btn-plain" name="action" value="remove" type="submit" aria-label={`Remove ${p.email}`}>Remove</button>
                </form>
              </div>
            ))}
            {invites.map((i) => (
              <div class="spread person-row">
                <div><b>{i.email}</b><div class="muted fs-13">{i.role === 'manager' ? 'Manager' : 'Buyer'} · invited, until {fmtDate(i.expires_at, false)}</div></div>
                <div class="hstack">
                  <form class="inline" method="post" action={`${base}/invite`}><input type="hidden" name="email" value={i.email} /><input type="hidden" name="role" value={i.role} /><button class="btn" type="submit" aria-label={`Send the invitation to ${i.email} again`}>Send again</button></form>
                  <form class="inline" method="post" action={`${base}/invites/${i.id}/cancel`}><button class="btn btn-plain" type="submit" aria-label={`Cancel the invitation of ${i.email}`}>Cancel</button></form>
                </div>
              </div>
            ))}
            {!people.length && !invites.length ? <p class="muted">Nobody yet.</p> : null}
            <form method="post" action={`${base}/invite`} class="card-section">
              <div class="row">
                <div class="field"><label for="inv-email">Invite by email</label><input id="inv-email" type="email" name="email" required maxlength={254} /></div>
                <div class="field"><label for="inv-role">Role</label><select id="inv-role" name="role"><option value="buyer">Buyer</option><option value="manager" selected={!people.length && !invites.length}>Manager</option></select></div>
              </div>
              <p class="hint" style="margin-top:-6px;margin-bottom:12px">They get an email, and join when they accept it in their account. The invitation is open for 30 days.</p>
              <button class="btn btn-primary" type="submit">Send invitation</button>
            </form>
          </div>
          {seeOrders ? <div class="card card-flush"><div class="card-h" style="padding-bottom:12px"><h2>Orders</h2>{orders.length === 50 ? <span class="muted">The latest 50</span> : null}</div><OrderTable compact orders={orders} /></div> : null}
        </div>
        <div>
          <Details v={co} action={base} submit="Save" catalogs={await listCatalogs(db)} catalog={co.catalogId} prices={can(c.var.admin!, 'discounts')} />
          <Terms co={co} owed={await owedBy(db, co.id)} owner={isOwner(c.var.admin)} base={base} />
          <div class="card">
            <h2 class="mb-8">Delivery addresses</h2>
            <p class="muted mb-12">Its buyers pick one of these at checkout.</p>
            {addresses.map((a) => (
              <div class="addr-row">
                {a.label || a.is_default ? <div class="hstack mb-8">{a.label ? <b>{a.label}</b> : null}{a.is_default ? <span class="badge b-info">Default</span> : null}</div> : null}
                <AddressBlock a={a} />
                <details><summary class="link">Edit</summary><Address base={base} a={a} /><form method="post" action={`${base}/addresses/${a.id}/delete`} style="margin-top:6px"><button class="btn btn-plain" type="submit">Delete address</button></form></details>
              </div>
            ))}
            <details class="card-section" open={!addresses.length}><summary class="link">Add an address</summary><Address base={base} /></details>
          </div>
          <form class="card" method="post" action={`${base}/delete`} data-confirm="Delete this company? Its people keep their accounts and become ordinary customers. Its orders stay.">
            <button class="btn btn-critical" type="submit">Delete company</button>
          </form>
        </div>
      </div>
    </div>
  ));
});

r.post('/:id', async (c) => {
  const co = await load(c);
  if (!co) return c.notFound();
  const f = await c.req.parseBody(), v = read(f);
  if (!v.name) flash(c, 'err', 'Enter the company name.');
  else if (v.billingEmail && !isEmail(v.billingEmail)) flash(c, 'err', 'The email for invoices is not an email address.');
  else { await saveCompany(c.env.DB, co.id, v); if (can(c.var.admin!, 'discounts')) await setCompanyCatalog(c.env.DB, co.id, Number(f.catalog) || null); await logAccess(c, 'Edited company', co.id); flash(c, 'ok', 'Saved. Orders already placed keep the name they were made out to.'); }
  return c.redirect(`${BASE}/${co.id}`, 303);
});

/** Runs a change on a company that exists, logs it, says what happened and goes back to its page. */
const act = (what: string, run: (c: Context<AppEnv>, co: Company, f: Record<string, unknown>) => Promise<['ok' | 'err', string]>) => async (c: Context<AppEnv>) => {
  const co = await load(c);
  if (!co) return c.notFound();
  const [kind, text] = await run(c, co, await c.req.parseBody());
  if (kind === 'ok') await logAccess(c, what, co.id);
  flash(c, kind, text);
  return c.redirect(`${BASE}/${co.id}`, 303);
};

r.post('/:id/terms', act('Changed payment terms of company', async (c, co, f) => {
  if (!isOwner(c.var.admin)) return ['err', 'Only the owner can change payment terms.'];
  const typed = str(f.days, 10), days = typed === '' ? null : Number(typed), max = str(f.limit, 20), limit = max === '' ? null : parseMoney(max);
  if (days !== null && (!Number.isInteger(days) || days < TERMS_DAYS.min || days > TERMS_DAYS.max)) return ['err', `Enter from ${TERMS_DAYS.min} to ${TERMS_DAYS.max} days, or nothing.`];
  if (max !== '' && !limit) return ['err', 'Enter the most it may owe, like 5000, or nothing for no limit.'];
  await saveCompanyTerms(c.env.DB, co.id, { termsDays: days, creditLimitCents: limit, termsPause: !!f.pause });
  return ['ok', days === null ? 'Saved. New orders are paid at checkout; orders already accepted keep their date.' : `Saved. Its buyers can pay within ${days} days.`];
}));
r.post('/:id/invite', act('Invited to company', async (c, co, f) => {
  const email = str(f.email, 254).toLowerCase();
  if (!isEmail(email)) return ['err', 'Enter a valid email address.'];
  const res = await inviteToCompany(c.env.DB, co.id, email, isRole(f.role) ? f.role : 'buyer');
  if (res === 'member') return ['err', `${email} already buys for this company.`];
  if (res === 'full') return ['err', 'A company can have up to 100 people.'];
  const m = await sendMail(c.env, { to: email, ...companyInviteEmail(c.var.settings, co.name, publicUrl(c, '/account')) });
  return m.ok ? ['ok', `Invitation sent to ${email}.`] : ['err', `The invitation is saved, but the email failed: ${m.error}. They can also sign in and accept it in their account.`];
}));
r.post('/:id/invites/:invite/cancel', act('Cancelled company invitation', async (c, co) => { await cancelInvite(c.env.DB, co.id, c.req.param('invite')!); return ['ok', 'Invitation cancelled.']; }));
r.post('/:id/people/:customer', act('Changed people of company', async (c, co, f) => {
  const who = c.req.param('customer')!;
  const done = f.action === 'remove' ? await removeMember(c.env.DB, co.id, who) : isRole(f.action) ? await setRole(c.env.DB, co.id, who, f.action) : false;
  return done ? ['ok', f.action === 'remove' ? 'Removed. They keep their account.' : 'Saved.'] : ['err', 'Nothing changed.'];
}));
const saveAddress = (id: (c: Context<AppEnv>) => string | null) => act('Edited company address', async (c, co, f) => {
  const a = readCompanyAddress(f);
  if (!a) return ['err', 'Fill in the name, address, city, postal code and country, and the phone if checkout asks for one.'];
  return (await saveCompanyAddress(c.env.DB, co.id, id(c), a, !!f.is_default)) ? ['ok', 'Address saved.'] : ['err', 'A company can save up to 50 addresses.'];
});
r.post('/:id/addresses', saveAddress(() => null));
r.post('/:id/addresses/:address', saveAddress((c) => c.req.param('address')!));
r.post('/:id/addresses/:address/delete', act('Deleted company address', async (c, co) => { await deleteCompanyAddress(c.env.DB, co.id, c.req.param('address')!); return ['ok', 'Address deleted.']; }));

r.post('/:id/delete', async (c) => {
  const co = await load(c);
  if (!co) return c.notFound();
  // Who owes it would be lost with the company, and an order waiting to be accepted couldn't be any more.
  const owed = await owedBy(c.env.DB, co.id);
  if (owed.orders || owed.waitingCents) { flash(c, 'err', owed.orders ? 'This company still owes money for orders on payment terms. Settle those first.' : 'An order of this company waits to be accepted on payment terms. Accept, invoice or decline it first.'); return c.redirect(`${BASE}/${co.id}`, 303); }
  await deleteCompany(c.env.DB, co.id);
  await logAccess(c, 'Deleted company', co.id);
  flash(c, 'ok', `${co.name} deleted.`);
  return c.redirect(BASE, 303);
});

export default r;

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Address, AppEnv, Customer, OrderView } from '../../types';
import { flash, issueToken, revokeAllSessions } from '../../lib/auth';
import { membershipOf } from '../../lib/companies';
import { resetEmail, sendMail } from '../../lib/mail';
import { subscribe, subscriberStatus, unsubscribe } from '../../lib/newsletter';
import { ORDER_SELECT } from '../../lib/orders';
import {
  eidx, openAddress, openCustomer, openNote, openOrders, openRow, sealCustomer, sealNote, subscriberEmail, type CustomerPii, type OrderPii,
} from '../../lib/pii';
import { fmtDate, isEmail, money, now, parseMoney, publicUrl, str } from '../../lib/util';
import { AddressBlock, EmptyState, Icon, PageHeader, Pager, Amount } from '../../views/ui';
import { like, logAccess, logActivity, OrderTable, PAGE_SIZE, pageNum, render, who } from './common';
import { can, canOpen } from '../../lib/permissions';
import { adjustBalance, closeStatements, creditAccount, entriesOf, MAX_ADD_CENTS, MAX_ADJUST_CENTS } from '../../core/ledger';
import { creditBalance, creditOn } from '../../lib/credit';
import { giftCardsOn } from '../../lib/giftcards';
import { CURRENCY } from '../../core/catalog';
import { randomToken } from '../../lib/crypto';
import { PEOPLE } from '../../lib/people';
import { newId } from '../../lib/crypto';
import { CUSTOMER_CSV_COLUMNS, MAX_CUSTOMER_CSV_BYTES, MAX_CUSTOMER_ROWS, planCustomerImport, type CustomerPlan } from '../../core/customerCsv';
import { conflicts, describe, normalizeFilters, parseCountries, parseStored, segmentWhere, toCents, type Filters } from '../../core/segments';

/**
 * A "customer" is an email: everyone who placed an order plus everyone with an
 * account or newsletter signup. All of them are keyed by the email's BLIND
 * INDEX (lib/pii.ts) — the address itself is only ever decrypted for display,
 * and the admin's URLs carry the index (?k=), never the email.
 */
const r = new Hono<AppEnv>();

const LEDGER_LABELS: Record<string, string> = { adjust: 'Changed by staff', hold: 'Used on an order', release: 'Returned (order not paid)', excess: 'Returned (order came to less)', refund: 'Refund', close: 'Account deleted' };

type Row = {
  k: string; n_orders: number; n_paid: number; spent: number; last_order: string | null; account_id: string | null; c_pii: string | null;
  email_verified_at: number | null; nl: string | null; s_pii: string | null; o_id: string | null; o_pii: string | null; country: string | null;
};
type Person = Row & { email: string; name: string };

/** Email and name from whichever sealed record exists: account, latest order, then signup. */
async function person(row: Row): Promise<Person> {
  if (row.account_id && row.c_pii) {
    const p = await openRow<CustomerPii>('cms_customers', row.account_id, row.c_pii);
    return { ...row, email: p.email, name: `${p.first_name} ${p.last_name}`.trim() };
  }
  if (row.o_id && row.o_pii) {
    const p = await openRow<OrderPii>('orders', row.o_id, row.o_pii);
    return { ...row, email: p.email, name: p.name };
  }
  if (row.s_pii) return { ...row, email: await subscriberEmail({ email: row.k, pii: row.s_pii }), name: '' };
  return { ...row, email: '(not yet sealed)', name: '' };
}

const isKey = (v: string) => /^[0-9a-f]{64}$/.test(v);
const view = (k: string) => `/admin/customers/view?k=${k}`;

r.get('/', async (c) => {
  const q = str(c.req.query('q'), 100);
  const seg = c.req.query('seg') || '';
  const segId = str(c.req.query('segment'), 40);
  const saved = segId ? await c.env.DB.prepare('SELECT * FROM customer_segments WHERE id = ?').bind(segId).first<any>() : null;
  if (segId && !saved) return c.notFound();
  const page = pageNum(c);
  const where = ['1=1'];
  const binds: any[] = [];
  if (saved) { const w = segmentWhere(parseStored(saved.filters)); where.push(w.sql); binds.push(...w.binds); }
  // Names and emails are sealed: search is by exact email (its blind index).
  if (q) { where.push('k = ?'); binds.push(isEmail(q) ? await eidx(q) : '-'); }
  if (seg === 'buyers') where.push('n_paid > 0');
  if (seg === 'accounts') where.push('account_id IS NOT NULL');
  if (seg === 'subscribers') where.push("nl = 'subscribed'");
  if (seg === 'repeat') where.push('n_paid > 1');
  const { results: rows } = await c.env.DB.prepare(
    `SELECT * FROM (${PEOPLE}) WHERE ${where.join(' AND ')} ORDER BY spent DESC, last_order DESC LIMIT ? OFFSET ?`,
  ).bind(...binds, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all<Row>();
  const results = await Promise.all(rows.map(person));
  if (results.length) await logAccess(c, 'Viewed customers list', `${saved ? `segment ${saved.id}` : seg || 'all'} · page ${page}${q ? ' · by email' : ''}`);
  const segs: [string, string][] = [['', 'All'], ['buyers', 'Paid buyers'], ['repeat', 'Repeat buyers'], ['accounts', 'With account'], ['subscribers', 'Subscribers']];
  return render(c, 'Customers', 'customers', (
    <div class="page">
      <PageHeader title={saved ? saved.name : 'Customers'} back={saved ? '/admin/customers/segments' : undefined} sub={saved ? describe(parseStored(saved.filters), money) : undefined}>
        {saved ? <a class="btn" href={`/admin/customers/segments/${saved.id}`}>Edit segment</a> : <a class="btn" href="/admin/customers/segments">Segments</a>}
        <a class="btn" href="/admin/customers/import">Import</a>
        {giftCardsOn(c.var.settings) && can(c.var.admin!, 'credit') ? <a class="btn" href="/admin/gift-cards">Gift cards</a> : null}
        {canOpen(c.var.admin!, '/admin/customers/export.csv') ? <a class="btn" href={`/admin/customers/export.csv${saved ? `?segment=${saved.id}` : ''}`}>Export</a> : null}
      </PageHeader>
      <div class="card card-flush">
        {saved ? null : <div class="tabs">{segs.map(([k, l]) => <a href={`/admin/customers${k ? `?seg=${k}` : ''}`} class={seg === k ? 'on' : ''}>{l}</a>)}</div>}
        <form class="toolbar" method="get"><input type="hidden" name="seg" value={seg} />{saved ? <input type="hidden" name="segment" value={saved.id} /> : null}<input type="search" name="q" value={q} placeholder="Exact email" /><button class="btn">Search</button></form>
        {results.length ? (
          <table class="tbl">
            <thead><tr><th>Customer</th><th>Newsletter</th><th>Account</th><th class="num">Orders</th><th class="num">Spent</th></tr></thead>
            <tbody>
              {results.slice(0, PAGE_SIZE).map((p) => (
                <tr class="click" data-href={view(p.k)}>
                  <td><a class="strong" href={view(p.k)}>{p.name || p.email}</a>{p.name ? <div class="subtle fs-12">{p.email}</div> : null}</td>
                  <td>{p.nl === 'subscribed' ? <span class="badge b-ok">Subscribed</span> : p.nl === 'pending' ? <span class="badge b-warn">Pending</span> : <span class="subtle">—</span>}</td>
                  <td>{p.account_id ? (p.email_verified_at ? <span class="badge b-info">Active</span> : <span class="badge b-warn">Unverified</span>) : <span class="subtle">Guest</span>}</td>
                  <td class="num">{p.n_paid}{p.n_orders > p.n_paid ? <span class="subtle"> / {p.n_orders}</span> : null}</td>
                  <td class="num"><Amount cents={p.spent} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <EmptyState title="No customers yet" action={{ label: 'Import customers', href: '/admin/customers/import' }}>Buyers appear here after their first order request.</EmptyState>}
        <Pager page={page} hasNext={results.length > PAGE_SIZE} base={`/admin/customers?seg=${seg}${saved ? `&segment=${saved.id}` : ''}&q=${encodeURIComponent(q)}`} />
      </div>
    </div>
  ));
});

r.get('/export.csv', async (c) => {
  const segId = str(c.req.query('segment'), 40);
  const saved = segId ? await c.env.DB.prepare('SELECT * FROM customer_segments WHERE id = ?').bind(segId).first<any>() : null;
  if (segId && !saved) return c.notFound();
  const w = saved ? segmentWhere(parseStored(saved.filters)) : { sql: '1=1', binds: [] };
  const { results: rows } = await c.env.DB.prepare(`SELECT * FROM (${PEOPLE}) WHERE ${w.sql} ORDER BY spent DESC`).bind(...w.binds).all<Row>();
  const results = await Promise.all(rows.map(person));
  const cols = ['email', 'name', 'country', 'n_orders', 'n_paid', 'spent', 'nl'] as const;
  await logAccess(c, 'Exported customers CSV', `${saved ? `segment ${saved.id} · ` : ''}${results.length} people`);
  const q = (v: any) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return c.body([cols.join(','), ...results.map((p) => cols.map((k) => q(p[k])).join(','))].join('\n'), 200, {
    'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="customers.csv"',
  });
});

// ── Import ───────────────────────────────────────────────────────────────
const ImportForm = ({ error, owner }: { error?: string; owner?: boolean }) => (
  <form class="page-narrow" method="post" action="/admin/customers/import" enctype="multipart/form-data">
    <PageHeader title="Import customers" back="/admin/customers" sub="Create customer accounts from a CSV file. You see a preview before anything is saved." />
    {error ? <div class="flash flash-err">{error}</div> : null}
    <div class="card">
      <div class="field"><label for="csv-file">CSV file</label><input id="csv-file" type="file" name="file" accept=".csv,text/csv" required /><span class="hint">Up to {MAX_CUSTOMER_CSV_BYTES / 1000} KB and {MAX_CUSTOMER_ROWS} people, UTF-8. <a href="/admin/customers/import-template.csv">Download a template</a>.</span></div>
      {owner ? <p class="hint">Moving from another shop? <a href="/admin/import">Import its customer file</a> as it is.</p> : null}
      <ul class="hint">
        <li>Columns: <span class="mono">{CUSTOMER_CSV_COLUMNS.join(', ')}</span>. Only <span class="mono">email</span> is required.</li>
        <li>Each person gets an account with no password. They choose one with “Forgot password” on the sign-in page, which also confirms their email.</li>
        <li>Nobody is subscribed to the newsletter and no email is sent by the import. People who already have an account are skipped, not changed.</li>
        <li>Only import people whose data you may hold. The import is written to the access log.</li>
      </ul>
    </div>
    <div class="save-bar"><button class="btn btn-primary" type="submit">Preview</button></div>
  </form>
);

const ImportPreview = ({ plan, fresh, existing, csv }: { plan: CustomerPlan; fresh: CustomerPlan['customers']; existing: number; csv: string }) => (
  <form class="page-narrow" method="post" action="/admin/customers/import/apply">
    <PageHeader title="Review the import" back="/admin/customers/import" />
    {plan.errors.length ? (
      <div class="card"><h2 class="mb-8">Fix these first</h2><ul>{plan.errors.slice(0, 20).map((e) => <li>Line {e.line}: {e.message}</li>)}</ul>{plan.errors.length > 20 ? <p class="hint">…and {plan.errors.length - 20} more.</p> : null}<p class="hint m-0">Nothing was saved. Correct the file and upload it again.</p></div>
    ) : (
      <div class="card">
        <h2 class="mb-8">{fresh.length} new account{fresh.length === 1 ? '' : 's'}</h2>
        <p class="mt-0 muted">{existing} already have an account and are skipped{plan.duplicates ? `; ${plan.duplicates} repeated in the file` : ''}.</p>
        {plan.warnings.map((w) => <p class="hint">{w}</p>)}
        {fresh.length ? <p class="hint m-0">First rows: {fresh.slice(0, 3).map((x) => x.email.replace(/^(.).*(@.*)$/, '$1…$2')).join(', ')}</p> : null}
        <textarea name="csv" hidden aria-hidden="true" tabindex={-1}>{csv}</textarea>
      </div>
    )}
    <div class="save-bar"><a class="btn" href="/admin/customers/import">Cancel</a>{!plan.errors.length && fresh.length ? <button class="btn btn-primary" type="submit">Create {fresh.length} account{fresh.length === 1 ? '' : 's'}</button> : null}</div>
  </form>
);

async function customerPlan(c: Context<AppEnv>, csv: string) {
  const plan = planCustomerImport(csv);
  const fresh: CustomerPlan['customers'] = [];
  let existing = 0;
  for (const p of plan.customers) {
    const key = await eidx(p.email);
    if (await c.env.DB.prepare('SELECT 1 AS x FROM cms_customers WHERE email = ?').bind(key).first()) existing++;
    else fresh.push(p);
  }
  return { plan, fresh, existing };
}

r.get('/import', (c) => render(c, 'Import customers', 'customers', <ImportForm owner={canOpen(c.var.admin!, '/admin/import')} />));

r.get('/import-template.csv', (c) => c.body(`${CUSTOMER_CSV_COLUMNS.join(',')}\r\nada@example.com,Ada,Lovelace,+44 20 7946 0000\r\n`, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="customers-template.csv"' }));

r.post('/import', async (c) => {
  const f = await c.req.parseBody();
  const file = f.file;
  if (!(file instanceof File) || !file.size) return render(c, 'Import customers', 'customers', <ImportForm error="Choose a CSV file." />);
  if (file.size > MAX_CUSTOMER_CSV_BYTES) return render(c, 'Import customers', 'customers', <ImportForm error={`That file is larger than ${MAX_CUSTOMER_CSV_BYTES / 1000} KB. Split it.`} />);
  let csv: string;
  try { csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()).replace(/^﻿/, ''); }
  catch { return render(c, 'Import customers', 'customers', <ImportForm error="The file is not UTF-8 text. In your spreadsheet, save as “CSV UTF-8”." />); }
  const { plan, fresh, existing } = await customerPlan(c, csv);
  return render(c, 'Review the import', 'customers', <ImportPreview plan={plan} fresh={fresh} existing={existing} csv={csv} />);
});

r.post('/import/apply', async (c) => {
  const csv = String((await c.req.parseBody()).csv ?? '');
  if (!csv) { flash(c, 'err', 'Nothing to import.'); return c.redirect('/admin/customers/import', 303); }
  const { plan, fresh } = await customerPlan(c, csv);
  if (plan.errors.length || !fresh.length) { flash(c, 'err', 'The file no longer passes the checks. Upload it again.'); return c.redirect('/admin/customers/import', 303); }
  let created = 0;
  for (let i = 0; i < fresh.length; i += 25) {
    const stmts = [];
    for (const p of fresh.slice(i, i + 25)) {
      const id = newId();
      const t = now();
      const pii = await sealCustomer(id, { email: p.email, first_name: p.firstName, last_name: p.lastName, phone: p.phone });
      // '!imported' never verifies as a password; the person sets one through "Forgot password".
      stmts.push(c.env.DB.prepare("INSERT OR IGNORE INTO cms_customers(id, email, password_hash, first_name, last_name, created_at, updated_at, pii) VALUES (?,?,?,'','',?,?,?)")
        .bind(id, await eidx(p.email), '!imported', t, t, pii));
    }
    created += (await c.env.DB.batch(stmts)).reduce((n, x) => n + (x.meta?.changes ?? 0), 0);
  }
  await logAccess(c, 'Imported customers', `${created} accounts created`);
  flash(c, 'ok', `${created} customer account${created === 1 ? '' : 's'} created. They can set a password with “Forgot password”.`);
  return c.redirect('/admin/customers', 303);
});

// ── Saved segments ───────────────────────────────────────────────────────
// Filters are validated in core/segments.ts; the list shows counts only (no
// personal data), opening a segment's people is access-logged like the list.
const MAX_SEGMENTS = 50;
const units = (cents?: number) => (cents === undefined ? '' : String(cents / 100));
const countFor = async (db: D1Database, f: Filters) => {
  const w = segmentWhere(f);
  return (await db.prepare(`SELECT COUNT(*) AS n FROM (${PEOPLE}) WHERE ${w.sql}`).bind(...w.binds).first<{ n: number }>())?.n ?? 0;
};

r.get('/segments', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM customer_segments ORDER BY name').all<any>();
  const rows = await Promise.all(results.map(async (s) => ({ s, f: parseStored(s.filters), n: await countFor(c.env.DB, parseStored(s.filters)) })));
  return render(c, 'Segments', 'customers', (
    <div class="page">
      <PageHeader title="Segments" back="/admin/customers"><a class="btn btn-primary" href="/admin/customers/segments/new">New segment</a></PageHeader>
      <div class="card card-flush">
        {rows.length ? (
          <table class="tbl">
            <thead><tr><th>Segment</th><th>Filters</th><th class="num">People</th></tr></thead>
            <tbody>
              {rows.map(({ s, f, n }) => (
                <tr class="click" data-href={`/admin/customers?segment=${s.id}`}>
                  <td><a class="strong" href={`/admin/customers?segment=${s.id}`}>{s.name}</a></td>
                  <td class="subtle">{describe(f, money)}</td>
                  <td class="num">{n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div class="empty"><b>No segments yet</b>Save a group such as “repeat buyers in the last 90 days” and send a newsletter to just them.</div>}
      </div>
    </div>
  ));
});

const SegmentForm = ({ seg, f, name, err }: { seg?: any; f: Filters; name: string; err?: string }) => (
  <form class="page" method="post" action={seg ? `/admin/customers/segments/${seg.id}` : '/admin/customers/segments/new'}>
    <PageHeader title={seg ? 'Edit segment' : 'New segment'} back="/admin/customers/segments" />
    <div class="cols">
      <div class="card">
        {err ? <div class="flash flash-err" role="alert">{err}</div> : null}
        <div class="field"><label for="name">Name</label><input id="name" type="text" name="name" required maxlength={80} value={name} placeholder="Repeat buyers, last 90 days" /></div>
        <p class="muted mb-12">A person must match every filter you fill in. Leave a filter empty to ignore it. Orders and spending count paid and shipped orders only.</p>
        <div class="row">
          <div class="field"><label for="min_orders">Paid orders, at least</label><input id="min_orders" type="number" min="0" name="min_orders" value={f.min_orders ?? ''} /></div>
          <div class="field"><label for="max_orders">Paid orders, at most</label><input id="max_orders" type="number" min="0" name="max_orders" value={f.max_orders ?? ''} /></div>
        </div>
        <div class="row">
          <div class="field"><label for="min_spent">Spent, at least</label><input id="min_spent" type="number" min="0" step="0.01" name="min_spent" value={units(f.min_spent)} /></div>
          <div class="field"><label for="max_spent">Spent, at most</label><input id="max_spent" type="number" min="0" step="0.01" name="max_spent" value={units(f.max_spent)} /></div>
        </div>
        <div class="row">
          <div class="field"><label for="last_within_days">Last order within (days)</label><input id="last_within_days" type="number" min="0" name="last_within_days" value={f.last_within_days ?? ''} /></div>
          <div class="field"><label for="last_before_days">Last order more than (days) ago</label><input id="last_before_days" type="number" min="0" name="last_before_days" value={f.last_before_days ?? ''} /></div>
        </div>
        <div class="field"><label for="countries">Countries</label><input id="countries" type="text" name="countries" value={(f.countries ?? []).join(', ')} placeholder="DE, FR, UA" /><span class="hint">Two-letter codes, country of the last order.</span></div>
        <div class="row">
          <div class="field"><label for="newsletter">Newsletter</label>
            <select id="newsletter" name="newsletter"><option value="">Any</option><option value="yes" selected={f.newsletter === 'yes'}>Subscribed</option><option value="no" selected={f.newsletter === 'no'}>Not subscribed</option></select></div>
          <div class="field"><label for="account">Account</label>
            <select id="account" name="account"><option value="">Any</option><option value="yes" selected={f.account === 'yes'}>Has an account</option><option value="verified" selected={f.account === 'verified'}>Verified account</option><option value="no" selected={f.account === 'no'}>Guest only</option></select></div>
        </div>
      </div>
      <div class="card">
        <h2 class="mb-12">Save</h2>
        <button class="btn btn-primary btn-block" type="submit">Save segment</button>
        {seg ? <button class="btn btn-plain btn-block" type="submit" formaction={`/admin/customers/segments/${seg.id}/delete`} data-confirm="Delete this segment?">Delete</button> : null}
      </div>
    </div>
  </form>
);

const readFilters = (f: Record<string, any>): Filters => normalizeFilters({
  min_orders: f.min_orders, max_orders: f.max_orders, min_spent: toCents(f.min_spent), max_spent: toCents(f.max_spent),
  last_within_days: f.last_within_days, last_before_days: f.last_before_days, countries: parseCountries(f.countries),
  newsletter: f.newsletter, account: f.account,
});

r.get('/segments/new', (c) => render(c, 'New segment', 'customers', <SegmentForm f={{}} name="" />));

r.post('/segments/new', async (c) => {
  const f = await c.req.parseBody();
  const name = str(f.name, 80);
  const filters = readFilters(f);
  const bad = !name ? 'Give the segment a name.' : conflicts(filters);
  if (bad) return render(c, 'New segment', 'customers', <SegmentForm f={filters} name={name} err={bad} />);
  const n = (await c.env.DB.prepare('SELECT COUNT(*) AS n FROM customer_segments').first<{ n: number }>())?.n ?? 0;
  if (n >= MAX_SEGMENTS) { flash(c, 'err', `At most ${MAX_SEGMENTS} segments. Delete one first.`); return c.redirect('/admin/customers/segments', 303); }
  const id = newId();
  await c.env.DB.prepare('INSERT INTO customer_segments(id, name, filters, created_at) VALUES (?,?,?,?)').bind(id, name, JSON.stringify(filters), now()).run();
  flash(c, 'ok', 'Segment saved.');
  return c.redirect(`/admin/customers?segment=${id}`, 303);
});

r.get('/segments/:id', async (c) => {
  const seg = await c.env.DB.prepare('SELECT * FROM customer_segments WHERE id = ?').bind(c.req.param('id')).first<any>();
  if (!seg) return c.notFound();
  return render(c, 'Edit segment', 'customers', <SegmentForm seg={seg} f={parseStored(seg.filters)} name={seg.name} />);
});

r.post('/segments/:id', async (c) => {
  const seg = await c.env.DB.prepare('SELECT * FROM customer_segments WHERE id = ?').bind(c.req.param('id')).first<any>();
  if (!seg) return c.notFound();
  const f = await c.req.parseBody();
  const name = str(f.name, 80);
  const filters = readFilters(f);
  const bad = !name ? 'Give the segment a name.' : conflicts(filters);
  if (bad) { flash(c, 'err', bad); return c.redirect(`/admin/customers/segments/${seg.id}`, 303); }
  await c.env.DB.prepare('UPDATE customer_segments SET name = ?, filters = ? WHERE id = ?').bind(name, JSON.stringify(filters), seg.id).run();
  flash(c, 'ok', 'Segment saved.');
  return c.redirect(`/admin/customers?segment=${seg.id}`, 303);
});

r.post('/segments/:id/delete', async (c) => {
  const id = c.req.param('id');
  // A draft campaign aimed at this segment must not silently fall back to everyone.
  const draft = await c.env.DB.prepare("SELECT subject FROM cms_campaigns WHERE segment_id = ? AND status = 'draft' LIMIT 1").bind(id).first<{ subject: string }>();
  if (draft) { flash(c, 'err', `The draft campaign “${draft.subject}” uses this segment. Change or delete the draft first.`); return c.redirect(`/admin/customers/segments/${id}`, 303); }
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE cms_campaigns SET segment_id = NULL WHERE segment_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM customer_segments WHERE id = ?').bind(id),
  ]);
  flash(c, 'ok', 'Segment deleted.');
  return c.redirect('/admin/customers/segments', 303);
});

r.get('/view', async (c) => {
  const k = str(c.req.query('k'), 64);
  if (!isKey(k)) return c.notFound();
  const db = c.env.DB;
  const [orders, acct, note, sub] = await db.batch<any>([
    db.prepare(`${ORDER_SELECT} WHERE o.buyer_email_idx = ? ORDER BY o.created_at DESC LIMIT 100`).bind(k),
    db.prepare('SELECT * FROM cms_customers WHERE email = ?').bind(k),
    db.prepare('SELECT * FROM cms_customer_notes WHERE email = ?').bind(k),
    db.prepare('SELECT email, status, pii FROM cms_subscribers WHERE email = ?').bind(k),
  ]);
  const os = await openOrders(orders.results as OrderView[]);
  const cu = await openCustomer((acct.results[0] ?? null) as Customer | null);
  const subRow = sub.results[0] ?? null;
  const nl: string | null = subRow?.status ?? null;
  if (!os.length && !cu && !subRow) return c.notFound();
  await logAccess(c, 'Viewed customer', cu ? `account ${cu.id}` : os[0] ? `buyer of ${os[0].id}` : 'subscriber');
  const nt = (await openNote(note.results[0] ?? null)) ?? { note: '', tags: '' };
  const email = cu?.email ?? os[0]?.buyer_email ?? (subRow ? await subscriberEmail(subRow) : '');
  const addrs = cu ? (await db.prepare('SELECT * FROM cms_addresses WHERE customer_id = ? ORDER BY is_default DESC').bind(cu.id).all<Address>()).results : [];
  for (const a of addrs) await openAddress(a);
  const member = cu ? await membershipOf(db, cu.id) : null;
  const balance = cu ? await creditBalance(db, cu.id) : 0;
  const history = cu ? await entriesOf(db, creditAccount(cu.id), 20) : [];
  const paid = os.filter((o) => (o.status === 'paid' || o.status === 'shipped') && !o.balance_open);
  const spent = paid.reduce((a, o) => a + o.total_cents + (o.shipping_cents ?? 0), 0);
  const name = (cu && `${cu.first_name} ${cu.last_name}`.trim()) || os[0]?.buyer_name || email;
  const enc = k;
  return render(c, name, 'customers', (
    <div class="page">
      <PageHeader title={name} back="/admin/customers" sub={email}>
        <a class="btn btn-primary" href="/admin/orders/new"><Icon name="plus" />Create order</a>
      </PageHeader>
      <div class="stats" style="grid-template-columns:repeat(3,1fr)">
        <div class="card stat"><div class="lbl">Amount spent</div><div class="val"><Amount cents={spent} /></div></div>
        <div class="card stat"><div class="lbl">Paid orders</div><div class="val">{paid.length}</div></div>
        <div class="card stat"><div class="lbl">Avg. order</div><div class="val"><Amount cents={paid.length ? Math.round(spent / paid.length) : 0} /></div></div>
      </div>
      <div class="cols">
        <div>
          <div class="card card-flush"><div class="card-h" style="padding-bottom:12px"><h2>Orders</h2></div><OrderTable compact orders={os} /></div>
          <form class="card" method="post" action={`/admin/customers/note?k=${enc}`}>
            <h2 class="mb-12">Notes</h2>
            <div class="field"><textarea name="note" rows={3} placeholder="Private — the customer never sees this">{nt.note}</textarea></div>
            <div class="field"><label for="tags">Tags</label><input id="tags" type="text" name="tags" value={nt.tags} placeholder="collector, vip" /></div>
            <button class="btn" type="submit">Save</button>
          </form>
        </div>
        <div>
          <div class="card">
            <h2 class="mb-8">Account</h2>
            {cu ? (
              <>
                <span class={`badge ${cu.email_verified_at ? 'b-info' : 'b-warn'}`}>{cu.email_verified_at ? 'Active' : 'Email not verified'}</span>
                <div class="muted mt-8">Since {fmtDate(cu.created_at, false)}{cu.phone ? ` · ${cu.phone}` : ''}</div>
                <form method="post" action={`/admin/customers/reset?k=${enc}`} style="margin-top:10px"><button class="btn" type="submit">Send password reset</button></form>
                <form method="post" action={`/admin/customers/signout?k=${enc}`} style="margin-top:6px"><button class="btn btn-plain" type="submit">Sign out everywhere</button></form>
              </>
            ) : <p class="muted m-0">No account. They can register with this email; past orders then appear once the email is verified.</p>}
            {member ? <div class="card-section"><h3 class="mb-8">Company</h3><a href={`/admin/companies/${member.company.id}`}>{member.company.name}</a> <span class="muted">· {member.role === 'manager' ? 'Manager' : 'Buyer'}</span></div> : null}
            <div class="card-section">
              <h3 class="mb-8">Newsletter</h3>
              <div class="spread">
                {nl === 'subscribed' ? <span class="badge b-ok">Subscribed</span> : nl === 'pending' ? <span class="badge b-warn">Awaiting confirmation</span> : <span class="badge">Not subscribed</span>}
                <form method="post" action={`/admin/customers/newsletter?k=${enc}`}>
                  {nl === 'subscribed'
                    ? <button class="btn btn-plain" name="action" value="off" type="submit">Unsubscribe</button>
                    : <button class="btn btn-plain" name="action" value="invite" type="submit" title="Double opt-in email">Send opt-in email</button>}
                </form>
              </div>
            </div>
          </div>
          {cu && (creditOn(c.var.settings) || balance > 0 || history.length) ? (
            <div class="card">
              <div class="spread"><h2 class="mb-8">Store credit</h2><b><Amount cents={balance} /></b></div>
              {history.map((x) => (
                <div style="padding:6px 0;border-bottom:1px solid var(--border)">
                  <div class="spread"><span>{LEDGER_LABELS[x.kind] ?? x.kind}{x.order_id ? <> · <a href={`/admin/orders/${x.order_id}`}>{x.order_id}</a></> : null}</span><b>{x.amount_cents < 0 ? '−' : '+'}{money(Math.abs(x.amount_cents))}</b></div>
                  <div class="subtle">{fmtDate(x.created_at, false)}{x.created_by ? ` · by ${x.created_by}` : ''}{x.note ? ` · ${x.note}` : ''}</div>
                </div>
              ))}
              {creditOn(c.var.settings) && can(c.var.admin!, 'credit') && can(c.var.admin!, 'customers') && cu.email_verified_at ? (
                <form method="post" action={`/admin/customers/credit?k=${enc}`} class="card-section" data-confirm="Change this customer’s store credit?">
                  <input type="hidden" name="once" value={randomToken(16)} />
                  <div class="row">
                    <div class="field"><label for="sc-action">Change</label><select id="sc-action" name="action">{c.var.admin!.role === 'owner' ? <option value="add">Add</option> : null}<option value="remove">Remove</option></select></div>
                    <div class="field"><label for="sc-amount">Amount</label><input id="sc-amount" type="text" name="amount" inputmode="decimal" placeholder="10.00" required /></div>
                  </div>
                  <div class="field"><label for="sc-reason">Reason</label><input id="sc-reason" type="text" name="reason" maxlength={300} required /><span class="hint">Kept in the history. The customer sees the amounts, not the reason.{c.var.admin!.role === 'owner' ? ` You can add up to ${money(MAX_ADD_CENTS)} at a time.` : ' Only the owner can add credit.'}</span></div>
                  <button class="btn" type="submit">Save store credit</button>
                </form>
              ) : null}
              {!cu.email_verified_at ? <p class="subtle m-0">Credit needs a verified email.</p> : null}
            </div>
          ) : null}
          {addrs.length ? (
            <div class="card">
              <h2 class="mb-8">Saved addresses</h2>
              {addrs.map((a) => <div style="padding:8px 0;border-bottom:1px solid var(--border)">{a.is_default ? <span class="badge b-info mb-8">Default</span> : null}<AddressBlock a={a} /></div>)}
            </div>
          ) : null}
          {cu ? (
            <form class="card" method="post" action={`/admin/customers/delete?k=${enc}`} data-confirm={`Delete this login? Orders stay; saved addresses and sessions are removed.${balance > 0 ? ` Their ${money(balance)} of store credit is lost.` : ''}`}>
              <button class="btn btn-critical" type="submit">Delete account</button>
            </form>
          ) : null}
        </div>
      </div>
    </div>
  ));
});

const keyOf = (c: any) => { const k = str(c.req.query('k'), 64); return isKey(k) ? k : ''; };
const backTo = (c: any) => c.redirect(view(keyOf(c)), 303);
const account = async (c: any) => openCustomer(await c.env.DB.prepare('SELECT * FROM cms_customers WHERE email = ?').bind(keyOf(c)).first());

/** The real address behind a key, from the account, the latest order or the signup. */
async function emailFor(c: any, k: string): Promise<string | null> {
  const cu = await openCustomer(await c.env.DB.prepare('SELECT * FROM cms_customers WHERE email = ?').bind(k).first());
  if (cu) return cu.email;
  const o = await c.env.DB.prepare('SELECT id, buyer_pii FROM orders WHERE buyer_email_idx = ? AND buyer_pii IS NOT NULL ORDER BY created_at DESC LIMIT 1').bind(k).first();
  if (o) return (await openRow<OrderPii>('orders', o.id, o.buyer_pii)).email;
  const sub = await c.env.DB.prepare('SELECT email, pii FROM cms_subscribers WHERE email = ?').bind(k).first();
  return sub ? subscriberEmail(sub) : null;
}

r.post('/note', async (c) => {
  const k = keyOf(c);
  if (!k) return c.notFound();
  const f = await c.req.parseBody();
  await c.env.DB.prepare(
    "INSERT INTO cms_customer_notes(email, note, tags, updated_at, pii) VALUES (?, '', '', ?, ?) ON CONFLICT(email) DO UPDATE SET note = '', tags = '', updated_at = excluded.updated_at, pii = excluded.pii",
  ).bind(k, now(), await sealNote(k, str(f.note, 2000), str(f.tags, 200))).run();
  await logAccess(c, 'Edited customer note', k);
  flash(c, 'ok', 'Saved.');
  return backTo(c);
});

r.post('/reset', async (c) => {
  const cu = await account(c); if (!cu) return c.notFound();
  const token = await issueToken(c.env.DB, 'reset', cu.id, 3600_000);
  const m = await sendMail(c.env, { to: cu.email, ...resetEmail(c.var.settings, publicUrl(c, `/account/reset/${token}`)) });
  await logAccess(c, 'Sent customer password reset', `account ${cu.id}`);
  flash(c, m.ok ? 'ok' : 'err', m.ok ? `Reset link sent to ${cu.email}.` : `Email failed: ${m.error}`);
  return backTo(c);
});

r.post('/signout', async (c) => {
  const cu = await account(c); if (!cu) return c.notFound();
  await revokeAllSessions(c.env.DB, 'customer', cu.id);
  await logAccess(c, 'Ended customer sessions', `account ${cu.id}`);
  flash(c, 'ok', 'All sessions ended.');
  return backTo(c);
});

r.post('/newsletter', async (c) => {
  const k = keyOf(c);
  if (!k) return c.notFound();
  const f = await c.req.parseBody();
  if (f.action === 'off') { await unsubscribe(c.env.DB, k); flash(c, 'ok', 'Unsubscribed.'); }
  else {
    const email = await emailFor(c, k);
    if (!email) return c.notFound();
    await subscribe(c.env, c.var.settings, email, `staff:${who(c)}`, false);
    flash(c, 'ok', 'Opt-in email sent — subscribed once they confirm.');
  }
  return backTo(c);
});

r.post('/credit', async (c) => {
  const cu = await account(c); if (!cu) return c.notFound();
  if (!creditOn(c.var.settings)) return c.notFound();
  const f = await c.req.parseBody();
  const removing = f.action === 'remove';
  // Adding creates spendable money, so it is the owner's, whatever the staff permission says.
  if (!removing && c.var.admin?.role !== 'owner') return c.text('Forbidden', 403);
  if (!cu.email_verified_at) { flash(c, 'err', 'Store credit needs a verified email.'); return backTo(c); }
  const amount = parseMoney(f.amount);
  const reason = str(f.reason, 300);
  const max = removing ? MAX_ADJUST_CENTS : MAX_ADD_CENTS;
  if (amount === null || amount <= 0 || amount > max) { flash(c, 'err', `Enter an amount above 0 and at most ${money(max)}.`); return backTo(c); }
  if (!reason) { flash(c, 'err', 'Say why, so the next person knows.'); return backTo(c); }
  const cents = removing ? -amount : amount;
  const res = await adjustBalance(c.env.DB, { account: creditAccount(cu.id), currency: CURRENCY, cents, note: reason, by: who(c), onceKey: str(f.once, 64) });
  if (res === 'insufficient') flash(c, 'err', 'That is more than this customer has.');
  else if (res === 'repeat') flash(c, 'ok', 'Already saved.');
  else if (res !== 'ok') flash(c, 'err', 'Nothing changed.');
  else {
    // The reason stays in the ledger (blanked if the account is deleted); the activity log has who, how much and which account.
    await logActivity(c, `Store credit: ${cents < 0 ? 'removed' : 'added'} ${money(amount)}, account ${cu.id}`);
    flash(c, 'ok', `${money(amount)} ${cents < 0 ? 'removed from' : 'added to'} store credit.`);
  }
  return backTo(c);
});

r.post('/delete', async (c) => {
  const cu = await account(c); if (!cu) return c.notFound();
  await c.env.DB.batch([
    ...closeStatements(c.env.DB, creditAccount(cu.id), Date.now()),
    // First, while the account still exists: saved checkouts of this account or its email.
    c.env.DB.prepare('DELETE FROM checkouts WHERE customer_id = ?1 OR email_idx = (SELECT email FROM cms_customers WHERE id = ?1)').bind(cu.id),
    // Their product reviews (core/reviews.ts: erased with the account).
    c.env.DB.prepare('DELETE FROM product_reviews WHERE email_idx = (SELECT email FROM cms_customers WHERE id = ?1)').bind(cu.id),
    c.env.DB.prepare("DELETE FROM cms_sessions WHERE kind = 'customer' AND subject_id = ?").bind(cu.id),
    // Invitations to a company hold their email; membership goes with the account.
    c.env.DB.prepare('DELETE FROM company_invites WHERE email_idx = (SELECT email FROM cms_customers WHERE id = ?)').bind(cu.id),
    c.env.DB.prepare('DELETE FROM cms_customers WHERE id = ?').bind(cu.id),
    c.env.DB.prepare('UPDATE cms_order_meta SET customer_id = NULL WHERE customer_id = ?').bind(cu.id),
  ]);
  await logAccess(c, 'Erased customer account', `account ${cu.id}`);
  flash(c, 'ok', `Account ${cu.email} deleted.`);
  return backTo(c);
});

export default r;

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Company accounts: several buyers, shared delivery addresses and shared orders under one company (Customers →
 * Companies, and Company in the buyer's account).
 *
 * A signed-in member with a confirmed email always buys for their company: the server puts the company's own name and
 * VAT number on the order, whatever the page sent. Nobody joins without agreeing: staff or a manager invite an email,
 * and its owner accepts it from their account. Managers see every order placed for the company, so the invitation says
 * so. Everything that names someone is sealed (migrations/0085).
 */
import type { CompanyTerms } from '../core/terms';
import type { Env, OrderView } from '../types';
import { newId } from './crypto';
import { eidx, openCustomer, openRow, sealRow, type AddressPii } from './pii';
import { ORDER_SELECT } from './orders';
import { now } from './util';

export type Role = 'buyer' | 'manager';
export type CompanyPii = { name: string; vatId: string; phone: string; note: string; /** Where its invoices and payment reminders also go. */ billingEmail: string };
export type Company = CompanyPii & CompanyTerms & { id: string; /** Its products and prices (lib/catalogs.ts); null: as in the shop. */ catalogId: number | null; created_at: number; updated_at: number };
export type Membership = { company: Company; role: Role };
export type Invite = { id: string; companyId: string; companyName: string; email: string; role: Role; created_at: number; expires_at: number };
export type CompanyAddress = AddressPii & { id: string; label: string; is_default: number };
export type Member = { id: string; name: string; email: string; emailKey: string; role: Role; created_at: number };

export const INVITE_DAYS = 30;
export const MAX_PEOPLE = 100;
export const MAX_COMPANY_ADDRESSES = 50;
const DAY = 86_400_000;
type Row = { id: string; pii: string; catalog_id: number | null; terms_days: number | null; credit_limit_cents: number | null; terms_pause: number; created_at: number; updated_at: number };

export const isRole = (v: unknown): v is Role => v === 'buyer' || v === 'manager';
const openCompany = async (r: Row): Promise<Company> => {
  const pii = await openRow<CompanyPii>('companies', r.id, r.pii);
  return {
    id: r.id, catalogId: r.catalog_id, termsDays: r.terms_days, creditLimitCents: r.credit_limit_cents, termsPause: r.terms_pause === 1, created_at: r.created_at, updated_at: r.updated_at,
    ...pii, billingEmail: pii.billingEmail ?? '',
  };
};

export async function getCompany(db: D1Database, id: string): Promise<Company | null> {
  const r = await db.prepare('SELECT * FROM companies WHERE id = ?1').bind(id).first<Row>();
  return r ? openCompany(r) : null;
}

export async function saveCompany(db: D1Database, id: string | null, v: CompanyPii): Promise<string> {
  const key = id ?? `co_${newId()}`;
  const pii = await sealRow('companies', key, v satisfies CompanyPii);
  await (id
    ? db.prepare('UPDATE companies SET pii = ?2, updated_at = ?3 WHERE id = ?1').bind(key, pii, now())
    : db.prepare('INSERT INTO companies (id, pii, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)').bind(key, pii, now())).run();
  return key;
}

/** Its payment terms (core/terms.ts). Null days: it pays at checkout. Orders already accepted keep their date. */
export const saveCompanyTerms = (db: D1Database, id: string, t: CompanyTerms) =>
  db.prepare('UPDATE companies SET terms_days = ?2, credit_limit_cents = ?3, terms_pause = ?4, updated_at = ?5 WHERE id = ?1').bind(id, t.termsDays, t.creditLimitCents, t.termsPause ? 1 : 0, now()).run();

/** Its people become ordinary customers again and keep their accounts; its orders stay. Not while it owes something: the page checks. */
export const deleteCompany = (db: D1Database, id: string) => db.batch([
  db.prepare('UPDATE orders SET company_id = NULL WHERE company_id = ?1').bind(id),
  db.prepare('DELETE FROM companies WHERE id = ?1').bind(id),
]);

/** Every company with what the list shows, by name. Names are sealed, so sorting and searching happen here. */
export async function listCompanies(db: D1Database): Promise<(Company & { people: number; orders: number; paidCents: number })[]> {
  const { results } = await db.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM company_members m WHERE m.company_id = c.id) AS people,
            (SELECT COUNT(*) FROM orders o WHERE o.company_id = c.id) AS orders,
            (SELECT COALESCE(SUM(o.total_cents + COALESCE(m.shipping_cents, 0)), 0) FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id
              WHERE o.company_id = c.id AND o.status IN ('paid', 'shipped') AND o.balance_open = 0) AS paidCents
       FROM companies c`,
  ).all<Row & { people: number; orders: number; paidCents: number }>();
  const list = await Promise.all((results ?? []).map(async (r) => ({ ...(await openCompany(r)), people: r.people, orders: r.orders, paidCents: r.paidCents })));
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

/** The company this customer buys for, or null. The caller checks that their email is confirmed. */
export async function membershipOf(db: D1Database, customerId: string): Promise<Membership | null> {
  const r = await db.prepare('SELECT c.*, m.role FROM company_members m JOIN companies c ON c.id = m.company_id WHERE m.customer_id = ?1').bind(customerId).first<Row & { role: Role }>();
  return r ? { company: await openCompany(r), role: r.role } : null;
}

export async function membersOf(db: D1Database, companyId: string): Promise<Member[]> {
  const { results } = await db.prepare('SELECT cu.*, m.role, m.created_at AS joined FROM company_members m JOIN cms_customers cu ON cu.id = m.customer_id WHERE m.company_id = ?1 ORDER BY m.created_at').bind(companyId).all<any>();
  return Promise.all((results ?? []).map(async (r) => {
    const cu = (await openCustomer(r))!;
    return { id: cu.id, name: `${cu.first_name} ${cu.last_name}`.trim(), email: cu.email, emailKey: cu.email_key!, role: r.role as Role, created_at: r.joined };
  }));
}

// ── Invitations ─────────────────────────────────────────────────────────
type InviteRow = { id: string; company_id: string; role: Role; pii: string; created_at: number; expires_at: number; cpii: string };
const INVITES = 'SELECT i.id, i.company_id, i.role, i.pii, i.created_at, i.expires_at, c.pii AS cpii FROM company_invites i JOIN companies c ON c.id = i.company_id';
const openInvite = async (r: InviteRow): Promise<Invite> => ({
  id: r.id, companyId: r.company_id, role: r.role, created_at: r.created_at, expires_at: r.expires_at,
  email: (await openRow<{ email: string }>('company_invites', r.id, r.pii)).email,
  companyName: (await openRow<CompanyPii>('companies', r.company_id, r.cpii)).name,
});

export async function invitesOf(db: D1Database, companyId: string): Promise<Invite[]> {
  const { results } = await db.prepare(`${INVITES} WHERE i.company_id = ?1 AND i.expires_at > ?2 ORDER BY i.created_at`).bind(companyId, now()).all<InviteRow>();
  return Promise.all((results ?? []).map(openInvite));
}

/** Invitations waiting for the owner of this email. */
export async function invitesFor(db: D1Database, emailKey: string): Promise<Invite[]> {
  const { results } = await db.prepare(`${INVITES} WHERE i.email_idx = ?1 AND i.expires_at > ?2 ORDER BY i.created_at`).bind(emailKey, now()).all<InviteRow>();
  return Promise.all((results ?? []).map(openInvite));
}

/**
 * Invites an email, or again: the same row with a new end date. `member`: already one of its people. Someone who buys
 * for another company is invited like anyone else; a manager must not learn that from the answer.
 */
export async function inviteToCompany(db: D1Database, companyId: string, email: string, role: Role): Promise<'ok' | 'member' | 'full'> {
  const key = await eidx(email), t = now();
  const there = await db.prepare('SELECT 1 FROM company_members m JOIN cms_customers c ON c.id = m.customer_id WHERE m.company_id = ?1 AND c.email = ?2').bind(companyId, key).first();
  if (there) return 'member';
  const old = await db.prepare('SELECT id FROM company_invites WHERE company_id = ?1 AND email_idx = ?2').bind(companyId, key).first<{ id: string }>();
  const id = old?.id ?? newId();
  const pii = await sealRow('company_invites', id, { email });
  const r = await db.prepare(
    `INSERT INTO company_invites (id, company_id, email_idx, role, pii, created_at, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
      WHERE (SELECT COUNT(*) FROM company_members WHERE company_id = ?2) + (SELECT COUNT(*) FROM company_invites WHERE company_id = ?2 AND email_idx <> ?3 AND expires_at > ?6) < ${MAX_PEOPLE}
     ON CONFLICT (company_id, email_idx) DO UPDATE SET role = excluded.role, pii = excluded.pii, created_at = excluded.created_at, expires_at = excluded.expires_at`,
  ).bind(id, companyId, key, role, pii, t, t + INVITE_DAYS * DAY).run();
  return r.meta.changes ? 'ok' : 'full';
}

export const cancelInvite = (db: D1Database, companyId: string, id: string) =>
  db.prepare('DELETE FROM company_invites WHERE id = ?1 AND company_id = ?2').bind(id, companyId).run();

/** The owner of the invited email joins. Only their own, open invitation counts, and only while they are in no other company. */
export async function acceptInvite(db: D1Database, customer: { id: string; email_key?: string }, id: string): Promise<'ok' | 'gone' | 'elsewhere'> {
  const t = now();
  const [added, used] = await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO company_members (customer_id, company_id, role, created_at)
       SELECT ?1, i.company_id, i.role, ?4 FROM company_invites i WHERE i.id = ?2 AND i.email_idx = ?3 AND i.expires_at > ?4
         AND EXISTS (SELECT 1 FROM cms_customers c WHERE c.id = ?1 AND c.email_verified_at IS NOT NULL)`,
    ).bind(customer.id, id, customer.email_key ?? '', t),
    db.prepare('DELETE FROM company_invites WHERE id = ?1 AND email_idx = ?2 AND EXISTS (SELECT 1 FROM company_members m WHERE m.customer_id = ?3 AND m.company_id = company_invites.company_id)')
      .bind(id, customer.email_key ?? '', customer.id),
  ]);
  if (added.meta.changes) return 'ok';
  // Not added: the invitation is gone, or they are in a company already. In this very one, that is what they wanted.
  const at = await db.prepare('SELECT m.company_id, i.id AS open FROM company_members m LEFT JOIN company_invites i ON i.id = ?2 AND i.email_idx = ?3 WHERE m.customer_id = ?1').bind(customer.id, id, customer.email_key ?? '').first<{ company_id: string; open: string | null }>();
  return used.meta.changes ? 'ok' : at?.open ? 'elsewhere' : 'gone';
}

export const declineInvite = (db: D1Database, emailKey: string, id: string) =>
  db.prepare('DELETE FROM company_invites WHERE id = ?1 AND email_idx = ?2').bind(id, emailKey).run();

// ── People ──────────────────────────────────────────────────────────────
/** With `keepManager`, the last manager of a company with other people can't go or step down: nobody could manage it then. */
const KEEP = `(?3 = 0 OR (SELECT COUNT(*) FROM company_members WHERE company_id = ?2 AND role = 'manager' AND customer_id <> ?1) > 0
  OR (SELECT role FROM company_members WHERE customer_id = ?1) <> 'manager'`;

export async function setRole(db: D1Database, companyId: string, customerId: string, role: Role, keepManager = false): Promise<boolean> {
  const r = await db.prepare(`UPDATE company_members SET role = ?4 WHERE customer_id = ?1 AND company_id = ?2 AND (?4 = 'manager' OR ${KEEP}))`)
    .bind(customerId, companyId, keepManager ? 1 : 0, role).run();
  return r.meta.changes > 0;
}

export async function removeMember(db: D1Database, companyId: string, customerId: string, keepManager = false): Promise<boolean> {
  const r = await db.prepare(
    `DELETE FROM company_members WHERE customer_id = ?1 AND company_id = ?2 AND ${KEEP} OR (SELECT COUNT(*) FROM company_members WHERE company_id = ?2) = 1)`,
  ).bind(customerId, companyId, keepManager ? 1 : 0).run();
  return r.meta.changes > 0;
}

// ── Addresses ───────────────────────────────────────────────────────────
export async function addressesOf(db: D1Database, companyId: string): Promise<CompanyAddress[]> {
  const { results } = await db.prepare('SELECT id, is_default, pii FROM company_addresses WHERE company_id = ?1 ORDER BY is_default DESC, created_at').bind(companyId).all<{ id: string; is_default: number; pii: string }>();
  return Promise.all((results ?? []).map(async (r) => ({ id: r.id, is_default: r.is_default, ...(await openRow<AddressPii & { label: string }>('company_addresses', r.id, r.pii)) })));
}

export async function saveCompanyAddress(db: D1Database, companyId: string, id: string | null, a: AddressPii & { label: string }, makeDefault: boolean): Promise<boolean> {
  const key = id ?? newId();
  const pii = await sealRow('company_addresses', key, a);
  const [r] = await db.batch([
    id
      ? db.prepare('UPDATE company_addresses SET pii = ?3 WHERE id = ?1 AND company_id = ?2').bind(key, companyId, pii)
      : db.prepare(`INSERT INTO company_addresses (id, company_id, pii, created_at) SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM company_addresses WHERE company_id = ?2) < ${MAX_COMPANY_ADDRESSES}`).bind(key, companyId, pii, now()),
    // The chosen one, or the first there is.
    db.prepare(`UPDATE company_addresses SET is_default = (id = ?1) WHERE company_id = ?2 AND EXISTS (SELECT 1 FROM company_addresses WHERE id = ?1 AND company_id = ?2)
      AND (?3 = 1 OR NOT EXISTS (SELECT 1 FROM company_addresses WHERE company_id = ?2 AND is_default = 1))`).bind(key, companyId, makeDefault ? 1 : 0),
  ]);
  return r.meta.changes > 0;
}

export const deleteCompanyAddress = (db: D1Database, companyId: string, id: string) =>
  db.prepare('DELETE FROM company_addresses WHERE id = ?1 AND company_id = ?2').bind(id, companyId).run();

// ── Orders ──────────────────────────────────────────────────────────────
/** Newest first, one more than asked so the caller knows about a next page. Buyer details still sealed. */
export const companyOrders = async (db: D1Database, companyId: string, limit: number, offset = 0): Promise<OrderView[]> =>
  (await db.prepare(`${ORDER_SELECT} WHERE o.company_id = ?1 ORDER BY o.created_at DESC LIMIT ?2 OFFSET ?3`).bind(companyId, limit, offset).all<OrderView>()).results ?? [];

/** Its orders on payment terms that are not paid, the oldest due date first. Buyer details still sealed. */
export const companyOwes = async (db: D1Database, companyId: string, limit = 50): Promise<OrderView[]> =>
  (await db.prepare(`${ORDER_SELECT} WHERE o.company_id = ?1 AND o.terms_days IS NOT NULL AND o.balance_open = 1 AND o.status IN ('paid', 'shipped') ORDER BY ob.due_at LIMIT ?2`).bind(companyId, limit).all<OrderView>()).results ?? [];

/** Expired invitations hold an email nobody answered: gone after their last day (lib/retention.ts). */
export const pruneInvites = async (env: Env, t: number): Promise<number> =>
  (await env.DB.prepare('DELETE FROM company_invites WHERE expires_at <= ?1').bind(t).run()).meta.changes ?? 0;

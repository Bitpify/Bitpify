// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Payment terms (migrations/0087), the rules. lib/terms.ts accepts such an order, reminds and lowers what is owed;
 * lib/balances.ts takes the payment.
 *
 * - The owner gives a company a number of days to pay. Its buyers then choose at checkout: pay now, or by invoice later.
 * - An order on terms ships like a paid one. What it costs is fixed in the store currency; its BTC amount is worked out
 *   when it is paid. It counts as a sale on the day it is paid.
 * - What a company may owe can have a limit, and an overdue order can pause its terms. Orders waiting to be accepted
 *   count towards the limit. Both are checked again inside the transaction that places the order.
 * - Only for goods that ship or are collected: a download, a gift card or a subscription is delivered on payment.
 */
import { SHOP_TZ } from './store.ts';
import { fromTzInput, toTzInput } from './time.ts';
import { splitKey, type Product } from './catalog.ts';

export const TERMS_DAYS = { min: 1, max: 365, default: 30 } as const;
export const DAY_MS = 86_400_000;

/** What a company may do, from its row. */
export type CompanyTerms = { termsDays: number | null; creditLimitCents: number | null; termsPause: boolean };
export type Owed = { /** Orders accepted and not paid. */ cents: number; orders: number; lateCents: number; lateOrders: number; /** Asked for, not accepted yet. */ waitingCents: number };

/** What one order costs in all, in SQL. `o`: orders, `m`: cms_order_meta. The same sum as core/deposits.ts fullValue. */
const VALUE_SQL = `(o.total_cents + COALESCE(m.shipping_cents, o.shipping_quote_cents, 0) + CASE WHEN o.vat_mode = 'exclusive' THEN COALESCE(o.vat_cents, 0) ELSE 0 END - o.owed_less_cents)`;
const ACCEPTED_SQL = `(o.status IN ('paid', 'shipped') AND o.balance_open = 1)`;
const FROM_SQL = `FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id LEFT JOIN order_balances b ON b.order_id = o.id
  WHERE o.company_id = ?1 AND o.terms_days IS NOT NULL AND (o.status = 'reserved' OR ${ACCEPTED_SQL})`;

/** What a company owes at `at`. */
export async function owedBy(db: D1Database, companyId: string, at = Date.now()): Promise<Owed> {
  const r = await db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN o.status <> 'reserved' THEN ${VALUE_SQL} END), 0) AS cents, COALESCE(SUM(o.status <> 'reserved'), 0) AS orders,
        COALESCE(SUM(CASE WHEN o.status <> 'reserved' AND b.due_at < ?2 THEN ${VALUE_SQL} END), 0) AS lateCents, COALESCE(SUM(o.status <> 'reserved' AND b.due_at < ?2), 0) AS lateOrders,
        COALESCE(SUM(CASE WHEN o.status = 'reserved' THEN ${VALUE_SQL} END), 0) AS waitingCents ${FROM_SQL}`,
  ).bind(companyId, at).first<Owed>();
  return r ?? { cents: 0, orders: 0, lateCents: 0, lateOrders: 0, waitingCents: 0 };
}

/** What every company owes, for lists. */
export async function owedByAll(db: D1Database, at = Date.now()): Promise<Map<string, { cents: number; lateCents: number }>> {
  const { results } = await db.prepare(
    `SELECT o.company_id AS id, SUM(${VALUE_SQL}) AS cents, SUM(CASE WHEN b.due_at < ?1 THEN ${VALUE_SQL} ELSE 0 END) AS lateCents
       FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id LEFT JOIN order_balances b ON b.order_id = o.id
      WHERE o.company_id IS NOT NULL AND o.terms_days IS NOT NULL AND ${ACCEPTED_SQL} GROUP BY o.company_id`,
  ).bind(at).all<{ id: string; cents: number; lateCents: number }>();
  return new Map((results ?? []).map((r) => [r.id, { cents: r.cents, lateCents: r.lateCents }]));
}

/** Can these items be paid later? */
export function termsItems(products: ReadonlyMap<string, Product> | readonly Product[], lines: readonly { slug: string; plan?: number | null }[]): boolean {
  const bySlug = Array.isArray(products) ? new Map((products as readonly Product[]).map((p) => [p.slug, p])) : products as ReadonlyMap<string, Product>;
  return lines.length > 0 && lines.every((l) => { const p = bySlug.get(splitKey(l.slug).slug); return !!p && l.plan == null && !p.giftCard && p.kind === 'physical'; });
}

export type TermsOffer = { ok: true; days: number } | { ok: false; days: number; why: 'items' | 'late' | 'limit'; leftCents?: number };

/** May this company put `cents` more on its account? Null: it has no payment terms. */
export function termsOffer(t: CompanyTerms, owed: Owed, cents: number, items: boolean): TermsOffer | null {
  if (t.termsDays === null) return null;
  const days = t.termsDays;
  if (!items) return { ok: false, days, why: 'items' };
  if (t.termsPause && owed.lateOrders > 0) return { ok: false, days, why: 'late' };
  const left = t.creditLimitCents === null ? null : Math.max(0, t.creditLimitCents - owed.cents - owed.waitingCents);
  return left !== null && cents > left ? { ok: false, days, why: 'limit', leftCents: left } : { ok: true, days };
}

/**
 * Runs after the order is written, in the same transaction: aborts it all when the company's terms are not the ones
 * agreed to, or the order takes it over its limit. Two checkouts at once can't both use the same room.
 */
export const termsGuard = (db: D1Database, companyId: string, days: number, at: number): D1PreparedStatement => db.prepare(
  `INSERT INTO order_terms_guard (sentinel) SELECT 1 WHERE NOT EXISTS (
     SELECT 1 FROM companies c WHERE c.id = ?1 AND c.terms_days = ?3
        AND (c.terms_pause = 0 OR NOT EXISTS (SELECT 1 ${FROM_SQL} AND o.status <> 'reserved' AND b.due_at < ?2))
        AND (c.credit_limit_cents IS NULL OR (SELECT COALESCE(SUM(${VALUE_SQL}), 0) ${FROM_SQL}) <= c.credit_limit_cents))`,
).bind(companyId, at, days);

/** Due on a day means until that day is over, in the shop's time zone. */
export function dueDate(from: number, days: number): number {
  const day = toTzInput(from, SHOP_TZ).slice(0, 10);
  const end = new Date(Date.parse(`${day}T00:00:00Z`) + (days + 1) * DAY_MS).toISOString().slice(0, 10);
  return fromTzInput(`${end}T00:00`, SHOP_TZ)! - 1;
}

/** A purchase order number as typed, or null. 'bad': not one. */
export function cleanPo(v: unknown): string | null | 'bad' {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') return 'bad';
  const s = v.replace(/\s+/g, ' ').trim();
  return s === '' ? null : s.length <= 40 && /^[\p{L}\p{N} ._\-/#:]+$/u.test(s) ? s : 'bad';
}

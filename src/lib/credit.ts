// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Store credit: a balance per customer account, in the store currency (core/ledger.ts). Off until the owner turns it on. */
import { CURRENCY } from '../core/catalog';
import { balanceOf, creditAccount } from '../core/ledger';
import type { Settings } from '../types';

export const creditOn = (s: Pick<Settings, 'store_credit'>) => s.store_credit === 1;

export const creditBalance = (db: D1Database, customerId: string) => balanceOf(db, creditAccount(customerId), CURRENCY);

/**
 * The account a refund of this order goes to as store credit: the one that paid with credit, else the account that
 * placed it, else the account with the buyer's email. Only an account with a verified email. Null when there is none.
 */
export async function creditAccountForOrder(db: D1Database, orderId: string): Promise<string | null> {
  const row = await db.prepare(
    `SELECT COALESCE(
       (SELECT c.id FROM ledger_entries l JOIN cms_customers c ON l.account = 'credit:' || c.id WHERE l.order_id = ?1 AND l.kind = 'hold' AND c.email_verified_at IS NOT NULL LIMIT 1),
       (SELECT c.id FROM cms_order_meta m JOIN cms_customers c ON c.id = m.customer_id WHERE m.order_id = ?1 AND c.email_verified_at IS NOT NULL),
       (SELECT c.id FROM orders o JOIN cms_customers c ON c.email = o.buyer_email_idx WHERE o.id = ?1 AND c.email_verified_at IS NOT NULL)
     ) AS id`,
  ).bind(orderId).first<{ id: string | null }>();
  return row?.id ?? null;
}

/** What all customers together hold (the shop owes this). */
export async function outstandingCredit(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM ledger_entries WHERE account LIKE 'credit:%' AND currency = ?1").bind(CURRENCY).first<{ n: number }>();
  return row?.n ?? 0;
}

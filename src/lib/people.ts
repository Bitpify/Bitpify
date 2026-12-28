// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Every "customer" as one row: an email (its blind index) with what it bought,
 * its account and its newsletter state. Shared by the Customers page, the
 * segments and the segment-targeted campaigns. Only non-sealed columns are
 * filterable; names and emails stay sealed.
 */
const people = (one: boolean) => `
  WITH buyers AS (
    SELECT o.buyer_email_idx AS k, COUNT(*) AS n_orders,
           SUM(CASE WHEN o.status IN ('paid','shipped') AND o.balance_open = 0 THEN 1 ELSE 0 END) AS n_paid,
           SUM(CASE WHEN o.status IN ('paid','shipped') AND o.balance_open = 0 THEN o.total_cents + COALESCE(m.shipping_cents, 0) ELSE 0 END) AS spent,
           MAX(o.created_at) AS last_order,
           (SELECT o2.id FROM orders o2 WHERE o2.buyer_email_idx = o.buyer_email_idx ORDER BY o2.created_at DESC LIMIT 1) AS last_id
      FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id WHERE ${one ? 'o.buyer_email_idx = ?1' : 'o.buyer_email_idx IS NOT NULL'} GROUP BY o.buyer_email_idx),
  everyone AS (
    ${one ? 'SELECT ?1 AS k' : "SELECT k FROM buyers UNION SELECT email FROM cms_customers UNION SELECT email FROM cms_subscribers WHERE status = 'subscribed'"})
  SELECT e.k, COALESCE(b.n_orders, 0) AS n_orders, COALESCE(b.n_paid, 0) AS n_paid, COALESCE(b.spent, 0) AS spent, b.last_order,
         c.id AS account_id, c.pii AS c_pii, c.email_verified_at, s.status AS nl, s.pii AS s_pii,
         lo.id AS o_id, lo.buyer_pii AS o_pii, lo.buyer_country AS country
    FROM everyone e
    LEFT JOIN buyers b ON b.k = e.k
    LEFT JOIN cms_customers c ON c.email = e.k
    LEFT JOIN cms_subscribers s ON s.email = e.k
    LEFT JOIN orders lo ON lo.id = b.last_id`;

export const PEOPLE = people(false);

/** The same row for one email index (?1), without reading anyone else's orders. */
export const PERSON = people(true);

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { pruneAnalytics } from '../core/analytics';
import type { Env, OrderView, Settings } from '../types';
import { mailConfigured } from './mail';
import { closeOrder, erasePii, eraseShippingDetails, ERASED, ORDER_SELECT } from './orders';
import { now } from './util';
import { pruneCheckouts } from './checkouts';
import { LOG_READ_DAYS } from './apiTokens';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const BATCH = 50;

/** Retention rules (SECURITY.md). Changing one = changing the plan. */
export const RETENTION = {
  /** Shipping details and email, counted from the delivery scan. */
  afterDeliveryDays: 30,
  /** Shipped with no delivery scan (no live carrier tracking): counted from shipping. */
  afterShippingNoScanDays: 60,
  /** An invoice that ran out unpaid is closed (stock back) and erased after this. */
  expiredInvoiceDays: 7,
  /** Cancelled / expired orders lose their shipping details once they have been closed this long. */
  closedHours: 1,
  /** ...and their name and email this long after that, so the shop can still contact the buyer. */
  contactAfterCloseDays: 30,
  /** Accounts never confirmed, and newsletter signups never confirmed. */
  unconfirmedDays: 7,
  /** Admin access log. */
  accessLogDays: 365,
} as const;

/** Must match the second entry of [triggers].crons in wrangler.toml. */
export const RETENTION_CRON = '23 * * * *';

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Deletes what the shop no longer needs. Runs hourly from the cron; each step
 * handles at most 50 rows per run, so a backlog drains over a few hours.
 * Returns how many rows each step touched.
 */
export async function runRetention(env: Env, s: Settings, t = now()): Promise<Record<string, number>> {
  const db = env.DB;
  const done: Record<string, number> = {};
  const author = 'retention';

  // 1. Order requests never invoiced. Default 48 hours (settings.ts); 0 turns it off.
  //    Invoiced orders are not touched here — BTCPay expiry covers those.
  if (s.reserved_expiry_hours > 0) {
    const { results } = await db.prepare(
      `${ORDER_SELECT} WHERE o.status = 'reserved' AND o.created_at < ? LIMIT ${BATCH}`,
    ).bind(iso(t - s.reserved_expiry_hours * HOUR)).all<OrderView>();
    for (const o of results) {
      await closeOrder(env, o, 'expired', false, author);
      await eraseShippingDetails(db, o.id, author, `not invoiced within ${s.reserved_expiry_hours} h`, RETENTION.contactAfterCloseDays);
    }
    done.reservations = results.length;
  }

  // 2. Invoices that ran out unpaid and were left alone for 7 days.
  {
    const { results } = await db.prepare(
      `${ORDER_SELECT} WHERE o.status = 'awaiting_payment' AND m.flag = 'invoice_expired' AND m.updated_at < ? LIMIT ${BATCH}`,
    ).bind(t - RETENTION.expiredInvoiceDays * DAY).all<OrderView>();
    for (const o of results) {
      await closeOrder(env, o, 'expired', false, author);
      await eraseShippingDetails(db, o.id, author, `invoice unpaid for ${RETENTION.expiredInvoiceDays} days`, RETENTION.contactAfterCloseDays);
    }
    done.expiredInvoices = results.length;
  }

  // 3. Cancelled or expired orders: shipping details after an hour, name and email 30 days later.
  {
    const { results } = await db.prepare(
      `SELECT o.id FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id
        WHERE o.status IN ('cancelled', 'expired') AND m.pii_erased_at IS NULL AND m.shipping_erased_at IS NULL
          AND o.buyer_email != ? AND o.updated_at < ? LIMIT ${BATCH}`,
    ).bind(ERASED, iso(t - RETENTION.closedHours * HOUR)).all<{ id: string }>();
    for (const o of results) await eraseShippingDetails(db, o.id, author, 'order closed', RETENTION.contactAfterCloseDays);
    done.closed = results.length;

    const { results: aged } = await db.prepare(
      `SELECT o.id FROM orders o JOIN cms_order_meta m ON m.order_id = o.id
        WHERE o.status IN ('cancelled', 'expired') AND m.pii_erased_at IS NULL AND m.shipping_erased_at < ? LIMIT ${BATCH}`,
    ).bind(t - RETENTION.contactAfterCloseDays * DAY).all<{ id: string }>();
    for (const o of aged) await erasePii(db, o.id, author, `${RETENTION.contactAfterCloseDays} days after the order closed`);
    done.closedContact = aged.length;
  }

  // 4. Delivered 30 days ago, or shipped 60 days ago without a delivery scan.
  {
    const { results } = await db.prepare(
      `SELECT o.id FROM orders o JOIN cms_order_meta m ON m.order_id = o.id
        WHERE o.status = 'shipped' AND m.pii_erased_at IS NULL
          AND ((m.delivered_at IS NOT NULL AND m.delivered_at < ?1)
            OR (m.delivered_at IS NULL AND m.shipped_at IS NOT NULL AND m.shipped_at < ?2))
        LIMIT ${BATCH}`,
    ).bind(t - RETENTION.afterDeliveryDays * DAY, t - RETENTION.afterShippingNoScanDays * DAY).all<{ id: string }>();
    for (const o of results) await erasePii(db, o.id, author, `${RETENTION.afterDeliveryDays} days after delivery`);
    done.delivered = results.length;
  }

  // 5. Unconfirmed accounts and newsletter signups. Only while email works:
  //    without it nobody can confirm, and deleting them would punish that.
  if (mailConfigured(env)) {
    const cutoff = t - RETENTION.unconfirmedDays * DAY;
    const r = await db.batch([
      db.prepare(
        `DELETE FROM cms_sessions WHERE kind = 'customer' AND subject_id IN
           (SELECT id FROM cms_customers WHERE email_verified_at IS NULL AND created_at < ?)`,
      ).bind(cutoff),
      db.prepare('DELETE FROM cms_customers WHERE email_verified_at IS NULL AND created_at < ?').bind(cutoff),
      db.prepare("DELETE FROM cms_subscribers WHERE status = 'pending' AND created_at < ?").bind(cutoff),
    ]);
    done.unconfirmedAccounts = r[1].meta.changes ?? 0;
    done.unconfirmedSignups = r[2].meta.changes ?? 0;
  }

  // Abandoned checkouts: 30 days after their last change (lib/checkouts.ts).
  done.checkouts = await pruneCheckouts(db, t).catch(() => 0);

  // Pending email changes that were never confirmed.
  await db.prepare('DELETE FROM cms_email_change WHERE created_at < ?').bind(t - 2 * DAY).run();

  // 6. The access log itself.
  const log = await db.prepare('DELETE FROM cms_pii_access WHERE at < ?').bind(t - RETENTION.accessLogDays * DAY).run();
  done.accessLog = log.meta.changes ?? 0;
  const act = await db.prepare('DELETE FROM cms_activity WHERE at < ?').bind(t - RETENTION.accessLogDays * DAY).run();
  done.activityLog = act.meta.changes ?? 0;
  // Admin API log (lib/apiTokens.ts): requests that only read go sooner than changes.
  const api = await db.prepare('DELETE FROM api_token_log WHERE at < ?1 OR (change IS NULL AND at < ?2)').bind(t - RETENTION.accessLogDays * DAY, t - LOG_READ_DAYS * DAY).run();
  done.apiLog = api.meta.changes ?? 0;

  // Analytics: yesterday's salt is the last one kept; hits age out.
  const a = await pruneAnalytics(db, t).catch(() => ({ salts: 0, hits: 0 }));
  done.analytics_salts = a.salts;
  done.analytics_hits = a.hits;

  return done;
}

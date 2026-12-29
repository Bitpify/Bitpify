// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { pruneAnalytics } from '../core/analytics';
import type { Env, OrderView, Settings } from '../types';
import { mailConfigured } from './mail';
import { closeOrder, erasePii, eraseShippingDetails, ERASED, ORDER_SELECT } from './orders';
import { now } from './util';
import { RETENTION_DEFAULTS, retentionPolicy } from '../core/retentionPolicy';
import { pruneAgentCheckouts } from './agentCheckout';
import { pruneCheckouts } from './checkouts';
import { pruneInvites } from './companies';
import { LOG_READ_DAYS } from './apiTokens';
import { pruneLabelFiles } from './parcels/files';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const BATCH = 50;

/**
 * Retention rules (SECURITY.md). The configurable ones come from core/retentionPolicy.ts (defaults below, changed in
 * Admin → Settings → Privacy & data); the job reads them through retentionPolicy(settings). The rest are fixed.
 */
export const RETENTION = {
  ...RETENTION_DEFAULTS,
  /** Cancelled / expired orders lose their shipping details once they have been closed this long. */
  closedHours: 1,
  /** Accounts never confirmed, and newsletter signups never confirmed. */
  unconfirmedDays: 7,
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
  const p = retentionPolicy(s);
  // An unpaid order that closes: shipping details now, name and email after p.contactAfterCloseDays (0 = both now).
  const closeContact = (id: string, why: string) => p.contactAfterCloseDays > 0
    ? eraseShippingDetails(db, id, author, why, p.contactAfterCloseDays)
    : erasePii(db, id, author, why);

  // 1. Order requests never invoiced. Default 48 hours (settings.ts); 0 turns it off.
  //    Invoiced orders are not touched here — BTCPay expiry covers those.
  if (s.reserved_expiry_hours > 0) {
    const { results } = await db.prepare(
      `${ORDER_SELECT} WHERE o.status = 'reserved' AND o.created_at < ? LIMIT ${BATCH}`,
    ).bind(iso(t - s.reserved_expiry_hours * HOUR)).all<OrderView>();
    for (const o of results) {
      await closeOrder(env, o, 'expired', false, author);
      await closeContact(o.id, `not invoiced within ${s.reserved_expiry_hours} h`);
    }
    done.reservations = results.length;
  }

  // 2. Invoices that ran out unpaid and were left alone for p.expiredInvoiceDays (default 7).
  {
    const { results } = await db.prepare(
      `${ORDER_SELECT} WHERE o.status = 'awaiting_payment' AND m.flag = 'invoice_expired' AND m.updated_at < ? LIMIT ${BATCH}`,
    ).bind(t - p.expiredInvoiceDays * DAY).all<OrderView>();
    for (const o of results) {
      await closeOrder(env, o, 'expired', false, author);
      await closeContact(o.id, `invoice unpaid for ${p.expiredInvoiceDays} days`);
    }
    done.expiredInvoices = results.length;
  }

  // 3. Cancelled or expired orders: shipping details after an hour, name and email p.contactAfterCloseDays later.
  {
    const { results } = await db.prepare(
      `SELECT o.id FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id
        WHERE o.status IN ('cancelled', 'expired') AND m.pii_erased_at IS NULL AND m.shipping_erased_at IS NULL
          AND o.buyer_email != ? AND o.updated_at < ? LIMIT ${BATCH}`,
    ).bind(ERASED, iso(t - RETENTION.closedHours * HOUR)).all<{ id: string }>();
    for (const o of results) await closeContact(o.id, 'order closed');
    done.closed = results.length;

    const { results: aged } = await db.prepare(
      `SELECT o.id FROM orders o JOIN cms_order_meta m ON m.order_id = o.id
        WHERE o.status IN ('cancelled', 'expired') AND m.pii_erased_at IS NULL AND m.shipping_erased_at < ? LIMIT ${BATCH}`,
    ).bind(t - p.contactAfterCloseDays * DAY).all<{ id: string }>();
    for (const o of aged) await erasePii(db, o.id, author, `${p.contactAfterCloseDays} days after the order closed`);
    done.closedContact = aged.length;
  }

  // 4. Delivered p.afterDeliveryDays ago, or shipped p.afterShippingNoScanDays ago without a delivery scan. 0 = never (cutoff -1).
  {
    const { results } = await db.prepare(
      `SELECT o.id FROM orders o JOIN cms_order_meta m ON m.order_id = o.id
        WHERE o.status = 'shipped' AND m.pii_erased_at IS NULL AND o.balance_open = 0 -- on payment terms: kept until it is paid
          AND ((m.delivered_at IS NOT NULL AND m.delivered_at < ?1)
            OR (m.delivered_at IS NULL AND m.shipped_at IS NOT NULL AND m.shipped_at < ?2))
        LIMIT ${BATCH}`,
    ).bind(p.afterDeliveryDays > 0 ? t - p.afterDeliveryDays * DAY : -1, p.afterShippingNoScanDays > 0 ? t - p.afterShippingNoScanDays * DAY : -1).all<{ id: string }>();
    for (const o of results) await erasePii(db, o.id, author, 'retention period after delivery or shipping');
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

  // Carts and checkouts AI assistants prepared: a day after their last change (lib/agentCheckout.ts).
  await pruneAgentCheckouts(db, t).catch(() => {});

  // Invitations to a company nobody answered (lib/companies.ts).
  done.companyInvites = await pruneInvites(env, t).catch(() => 0);

  // Kept label and invoice files (lib/parcels/files.ts).
  await pruneLabelFiles(db, t);

  // Answers of the EU's VAT number service (lib/vies.ts): reused for an hour at most.
  await db.prepare('DELETE FROM vies_checks WHERE checked_at < ?').bind(t - DAY).run();

  // Pending email changes that were never confirmed.
  await db.prepare('DELETE FROM cms_email_change WHERE created_at < ?').bind(t - 2 * DAY).run();

  // 6. The access log itself.
  const log = await db.prepare('DELETE FROM cms_pii_access WHERE at < ?').bind(t - p.accessLogDays * DAY).run();
  done.accessLog = log.meta.changes ?? 0;
  const act = await db.prepare('DELETE FROM cms_activity WHERE at < ?').bind(t - p.accessLogDays * DAY).run();
  done.activityLog = act.meta.changes ?? 0;
  // Admin API log (lib/apiTokens.ts): requests that only read go sooner than changes.
  const api = await db.prepare('DELETE FROM api_token_log WHERE at < ?1 OR (change IS NULL AND at < ?2)').bind(t - p.accessLogDays * DAY, t - LOG_READ_DAYS * DAY).run();
  done.apiLog = api.meta.changes ?? 0;

  // Analytics: yesterday's salt is the last one kept; hits age out.
  const a = await pruneAnalytics(db, t).catch(() => ({ salts: 0, hits: 0 }));
  done.analytics_salts = a.salts;
  done.analytics_hits = a.hits;

  return done;
}

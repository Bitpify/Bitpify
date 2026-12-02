// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Seals rows written before customer-data encryption (SECURITY.md). Runs from the every-minute cron, 50 rows per table per run, and
 * does nothing once the backlog is empty. Each row is rewritten in one batch:
 * sealed blob in, plaintext out, emails replaced by their blind index.
 */
import type { Env } from '../types';
import { eidx, isSealed, SEALED, sealAddress, sealCustomer, sealNote, sealOrderPii, sealSubscriber } from './pii';
import { ERASED } from './orders';

const BATCH = 50;

export async function sealBacklog(env: Env): Promise<Record<string, number>> {
  const db = env.DB;
  const done: Record<string, number> = {};

  // Orders written by an old site build or before the migration.
  {
    const { results } = await db.prepare(
      `SELECT id, buyer_name, buyer_email, buyer_address, buyer_city, buyer_postal_code, buyer_phone, buyer_note FROM orders
        WHERE buyer_pii IS NULL AND buyer_email NOT IN (?1, ?2) LIMIT ${BATCH}`,
    ).bind(SEALED, ERASED).all<any>();
    for (const o of results) {
      const { pii, idx } = await sealOrderPii(o.id, {
        name: o.buyer_name, email: o.buyer_email, address: o.buyer_address, city: o.buyer_city,
        postalCode: o.buyer_postal_code, phone: o.buyer_phone, note: o.buyer_note,
      });
      await db.batch([
        db.prepare(
          `UPDATE orders SET buyer_pii = ?1, buyer_email_idx = ?2, buyer_name = ?3, buyer_email = ?3, buyer_address = NULL,
             buyer_city = NULL, buyer_postal_code = NULL, buyer_phone = NULL, buyer_note = NULL WHERE id = ?4 AND buyer_pii IS NULL`,
        ).bind(pii, idx, SEALED, o.id),
        // Older event lines named the buyer's email.
        db.prepare("UPDATE cms_order_events SET message = replace(message, ?1, 'the buyer') WHERE order_id = ?2").bind(o.buyer_email, o.id),
      ]);
    }
    done.orders = results.length;
  }

  // Accounts: email column → blind index, profile → sealed.
  {
    const { results } = await db.prepare(`SELECT * FROM cms_customers WHERE pii IS NULL LIMIT ${BATCH}`).all<any>();
    for (const cu of results) {
      const pii = await sealCustomer(cu.id, { email: cu.email, first_name: cu.first_name, last_name: cu.last_name, phone: cu.phone });
      await db.prepare(
        "UPDATE cms_customers SET pii = ?, email = ?, first_name = '', last_name = '', phone = '' WHERE id = ? AND pii IS NULL",
      ).bind(pii, await eidx(cu.email), cu.id).run();
    }
    done.customers = results.length;
  }

  {
    const { results } = await db.prepare(`SELECT * FROM cms_addresses WHERE pii IS NULL LIMIT ${BATCH}`).all<any>();
    for (const a of results) {
      const pii = await sealAddress(a.id, { name: a.name, phone: a.phone, country: a.country, city: a.city, address: a.address, postal_code: a.postal_code });
      await db.prepare(
        "UPDATE cms_addresses SET pii = ?, name = '', phone = '', country = '', city = '', address = '', postal_code = '' WHERE id = ? AND pii IS NULL",
      ).bind(pii, a.id).run();
    }
    done.addresses = results.length;
  }

  // Newsletter: the primary key itself becomes the blind index, and the
  // campaign sends and confirmation tokens that point at it follow.
  {
    const { results } = await db.prepare(`SELECT email FROM cms_subscribers WHERE pii IS NULL LIMIT ${BATCH}`).all<{ email: string }>();
    for (const s of results) {
      const key = await eidx(s.email);
      await db.batch([
        db.prepare('UPDATE cms_subscribers SET pii = ?, email = ? WHERE email = ? AND pii IS NULL').bind(await sealSubscriber(key, s.email), key, s.email),
        db.prepare('UPDATE cms_campaign_sends SET email = ? WHERE email = ?').bind(key, s.email),
        db.prepare("UPDATE cms_tokens SET subject = ? WHERE kind = 'nl_confirm' AND subject = ?").bind(key, s.email),
      ]);
    }
    done.subscribers = results.length;
  }

  {
    const { results } = await db.prepare(`SELECT * FROM cms_customer_notes WHERE pii IS NULL LIMIT ${BATCH}`).all<any>();
    for (const n of results) {
      const key = isIndex(n.email) ? n.email : await eidx(n.email);
      await db.prepare("UPDATE cms_customer_notes SET pii = ?, email = ?, note = '', tags = '' WHERE email = ? AND pii IS NULL")
        .bind(await sealNote(key, n.note, n.tags), key, n.email).run();
    }
    done.notes = results.length;
  }

  // Throttle rows are short-lived; old ones keyed by a plain email just go.
  const t = await db.prepare("DELETE FROM cms_login_attempts WHERE key LIKE '%@%'").run();
  done.attempts = t.meta.changes ?? 0;

  return done;
}

const isIndex = (v: string) => /^[0-9a-f]{64}$/.test(v);
export { isSealed };

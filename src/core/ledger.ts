// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Balances that pay part or all of an order (migrations/0060): one append-only ledger, an account per owner.
 * A balance is the sum of its entries, and the database itself refuses an entry that would take one below zero.
 * Taking money for an order happens inside the order's own reservation batch (core/stock.ts), and giving it back
 * inside the batch that cancels or expires the order, so neither can happen twice or without the other.
 */

/** A Bitcoin invoice next to a balance is at least this much (minor units): a few cents cannot be sent on chain. */
export const MIN_BITCOIN_REMAINDER_CENTS = 100;
/** The most one manual entry can remove (minor units). */
export const MAX_ADJUST_CENTS = 10_000_000;
/** The most one manual entry can add (minor units): added credit is spendable money, so this is kept small. */
export const MAX_ADD_CENTS = 50_000;

export const creditAccount = (customerId: string) => `credit:${customerId}`;
export const giftAccount = (cardId: string) => `gift:${cardId}`;

export type LedgerEntry = { id: number; account: string; currency: string; amount_cents: number; kind: string; order_id: string | null; note: string; created_by: string; created_at: number };

export async function balanceOf(db: D1Database, account: string, currency: string): Promise<number> {
  const row = await db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM ledger_entries WHERE account = ?1 AND currency = ?2').bind(account, currency).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function entriesOf(db: D1Database, account: string, limit = 50): Promise<LedgerEntry[]> {
  return (await db.prepare('SELECT * FROM ledger_entries WHERE account = ?1 ORDER BY id DESC LIMIT ?2').bind(account, limit).all<LedgerEntry>()).results ?? [];
}

/** What an order actually paid (or still pays) from balances, split by kind: holds less anything given back early or released. */
export async function tenderOfOrder(db: D1Database, orderId: string): Promise<{ giftCents: number; creditCents: number }> {
  const row = await db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN account LIKE 'gift:%' THEN -amount_cents ELSE 0 END), 0) AS giftCents,
            COALESCE(SUM(CASE WHEN account LIKE 'credit:%' THEN -amount_cents ELSE 0 END), 0) AS creditCents
       FROM ledger_entries WHERE order_id = ?1 AND kind IN ('hold', 'excess', 'release')`,
  ).bind(orderId).first<{ giftCents: number; creditCents: number }>();
  return { giftCents: row?.giftCents ?? 0, creditCents: row?.creditCents ?? 0 };
}

export type TenderPart = { account: string; cents: number };

/**
 * What to take from these balances, in order, towards an amount due: all of it when they cover it, otherwise as much
 * as leaves a Bitcoin remainder of at least MIN_BITCOIN_REMAINDER_CENTS.
 */
export function planTender(balances: readonly TenderPart[], dueCents: number): TenderPart[] {
  const have = balances.reduce((n, b) => n + Math.max(0, b.cents), 0);
  let take = have >= dueCents ? Math.max(0, dueCents) : Math.max(0, Math.min(have, dueCents - MIN_BITCOIN_REMAINDER_CENTS));
  const out: TenderPart[] = [];
  for (const b of balances) {
    const cents = Math.min(Math.max(0, b.cents), take);
    if (cents > 0) out.push({ account: b.account, cents });
    take -= cents;
  }
  return out;
}

/** Takes the parts for an order. For the order's reservation batch: a balance spent meanwhile aborts all of it. */
export function holdStatements(db: D1Database, orderId: string, currency: string, parts: readonly TenderPart[], at: number): D1PreparedStatement[] {
  if (!parts.length) return [];
  return [
    ...parts.map((p) => db.prepare(
      `INSERT INTO ledger_entries (account, currency, amount_cents, kind, order_id, created_at) VALUES (?1, ?2, ?3, 'hold', ?4, ?5)`,
    ).bind(p.account, currency, -p.cents, orderId, at)),
    db.prepare('UPDATE orders SET tender_cents = ?2 WHERE id = ?1').bind(orderId, parts.reduce((n, p) => n + p.cents, 0)),
  ];
}

/**
 * Gives back what an order held. It goes BEFORE the status change in the batch that cancels or expires the order,
 * and only acts while the order is still unpaid, so a paid order (also one cancelled later) keeps its hold.
 */
export function releaseStatement(db: D1Database, orderId: string, at: number): D1PreparedStatement {
  return db.prepare(
    `INSERT OR IGNORE INTO ledger_entries (account, currency, amount_cents, kind, order_id, created_at)
     SELECT h.account, h.currency, -h.amount_cents - COALESCE(x.amount_cents, 0), 'release', h.order_id, ?2 FROM ledger_entries h
     -- Less what already went back because the order came to less (releaseExcessStatements).
     LEFT JOIN ledger_entries x ON x.order_id = h.order_id AND x.account = h.account AND x.kind = 'excess'
     WHERE h.order_id = ?1 AND h.kind = 'hold' AND -h.amount_cents - COALESCE(x.amount_cents, 0) > 0
       AND EXISTS (SELECT 1 FROM orders o WHERE o.id = ?1 AND o.status IN ('reserved', 'awaiting_payment'))`,
  ).bind(orderId, at);
}

/**
 * A staff entry. 'insufficient' when it would take the balance below zero, 'repeat' when this form (`onceKey`) was
 * already recorded.
 */
export async function adjustBalance(db: D1Database, input: { account: string; currency: string; cents: number; note: string; by: string; onceKey?: string | null; at?: number }): Promise<'ok' | 'invalid' | 'insufficient' | 'repeat'> {
  if (!Number.isSafeInteger(input.cents) || input.cents === 0 || input.cents > MAX_ADD_CENTS || -input.cents > MAX_ADJUST_CENTS) return 'invalid';
  try {
    await db.prepare(
      `INSERT INTO ledger_entries (account, currency, amount_cents, kind, note, created_by, created_at, once_key) VALUES (?1, ?2, ?3, 'adjust', ?4, ?5, ?6, ?7)`,
    ).bind(input.account, input.currency, input.cents, input.note.slice(0, 300), input.by, input.at ?? Date.now(), input.onceKey || null).run();
    return 'ok';
  } catch (e) {
    const m = String((e as Error)?.message ?? e);
    if (m.includes('ledger_insufficient')) return 'insufficient';
    if (m.includes('once_key')) return 'repeat';
    throw e;
  }
}

/** The account is being deleted: the balance is zeroed by a new entry and the notes are blanked. */
export function closeStatements(db: D1Database, account: string, at: number): D1PreparedStatement[] {
  return [
    db.prepare(
      `INSERT INTO ledger_entries (account, currency, amount_cents, kind, created_at)
       SELECT account, currency, -SUM(amount_cents), 'close', ?2 FROM ledger_entries WHERE account = ?1 GROUP BY account, currency HAVING SUM(amount_cents) > 0`,
    ).bind(account, at),
    db.prepare("UPDATE ledger_entries SET note = '' WHERE account = ?1 AND note <> ''").bind(account),
  ];
}

/** An order's amount went down under what it holds (never below `keepCents`): the rest goes back, last account first. */
export async function releaseExcessStatements(db: D1Database, orderId: string, keepCents: number, at: number): Promise<D1PreparedStatement[]> {
  const holds = (await db.prepare("SELECT account, currency, -amount_cents AS cents FROM ledger_entries WHERE order_id = ?1 AND kind = 'hold' ORDER BY id DESC")
    .bind(orderId).all<{ account: string; currency: string; cents: number }>()).results ?? [];
  let excess = holds.reduce((n, h) => n + h.cents, 0) - keepCents;
  if (excess <= 0) return [];
  const open = "EXISTS (SELECT 1 FROM orders WHERE id = ?4 AND status IN ('reserved', 'awaiting_payment'))";
  const out: D1PreparedStatement[] = [];
  for (const h of holds) {
    const cents = Math.min(h.cents, excess);
    if (cents <= 0) break;
    out.push(db.prepare(`INSERT OR IGNORE INTO ledger_entries (account, currency, amount_cents, kind, order_id, created_at) SELECT ?1, ?2, ?3, 'excess', ?4, ?5 WHERE ${open}`)
      .bind(h.account, h.currency, cents, orderId, at));
    excess -= cents;
  }
  // An absolute value, so running this twice changes nothing more.
  out.push(db.prepare("UPDATE orders SET tender_cents = ?2 WHERE id = ?1 AND status IN ('reserved', 'awaiting_payment')").bind(orderId, keepCents));
  return out;
}

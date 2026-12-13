// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Gift cards (migrations/0061), balances on the ledger of core/ledger.ts. A card is made only for a paid order, its
 * code is emailed once and never stored: the database keeps a keyed hash and the last 4 characters.
 */
import { notifyOwner } from '../core/notify';
import { CMS_URL } from '../core/store';
import { CURRENCY } from '../core/catalog';
import { balanceOf, giftAccount } from '../core/ledger';
import { claimIpSlot } from '../core/placeOrder';
import { loadIndexer, type Indexer } from '../core/seal';
import type { Env, OrderView, Settings } from '../types';
import { giftCardEmail, sendMail } from './mail';
import { addEvent, ERASED, getOrder } from './orders';
import { newId } from './crypto';
import { money } from './util';

export const giftCardsOn = (s: Pick<Settings, 'gift_cards'>) => s.gift_cards === 1;

/** No I, L, O or U, so a code read out or typed from paper is not mistaken. 32 characters: 5 bits each. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 20; // 100 bits

export function newGiftCode(): string {
  return [...crypto.getRandomValues(new Uint8Array(CODE_LENGTH))].map((b) => ALPHABET[b % 32]).join('');
}
export const formatGiftCode = (code: string) => code.match(/.{1,5}/g)!.join('-');

/** What a person typed, as the code it stands for; null when it cannot be one. */
export function normalizeGiftCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 64) return null;
  const code = raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}

const hashCode = (indexer: Indexer, code: string) => indexer(`giftcard:${code}`);

export type GiftCard = {
  id: string; last4: string; currency: string; value_cents: number; order_id: string; line_slug: string; unit_no: number;
  created_at: number; emailed_at: number | null; disabled_at: number | null; voided_at: number | null; balance: number;
};
const CARD_SELECT = `SELECT g.id, g.last4, g.currency, g.value_cents, g.order_id, g.line_slug, g.unit_no, g.created_at, g.emailed_at, g.disabled_at, g.voided_at,
  COALESCE((SELECT SUM(amount_cents) FROM ledger_entries l WHERE l.account = 'gift:' || g.id AND l.currency = g.currency), 0) AS balance FROM gift_cards g`;

export const getCard = (db: D1Database, id: string) => db.prepare(`${CARD_SELECT} WHERE g.id = ?1`).bind(id).first<GiftCard>();
export const cardsOfOrder = async (db: D1Database, orderId: string) => (await db.prepare(`${CARD_SELECT} WHERE g.order_id = ?1 ORDER BY g.line_slug, g.unit_no`).bind(orderId).all<GiftCard>()).results ?? [];
export const listCards = async (db: D1Database, last4 = '') =>
  (await db.prepare(`${CARD_SELECT} WHERE ?1 = '' OR g.last4 = ?1 ORDER BY g.created_at DESC LIMIT 200`).bind(last4).all<GiftCard>()).results ?? [];
export async function outstandingGiftCards(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM ledger_entries WHERE account LIKE 'gift:%' AND currency = ?1").bind(CURRENCY).first<{ n: number }>();
  return row?.n ?? 0;
}
export const anyCardWithBalance = async (db: D1Database) =>
  !!(await db.prepare("SELECT 1 AS x FROM ledger_entries WHERE account LIKE 'gift:%' AND currency = ?1 GROUP BY account HAVING SUM(amount_cents) > 0 LIMIT 1").bind(CURRENCY).first());

/** Wrong codes one address may try in the window, before every code is refused for it. */
export const GIFT_TRIES = 10;
export const GIFT_WINDOW_MS = 15 * 60_000;

export type Redeemable = { ok: true; account: string; balanceCents: number; last4: string } | { ok: false; reason: 'rate' | 'invalid' };

/**
 * The card a code stands for, when it can be spent. Unknown, disabled, voided, empty and malformed codes all answer
 * the same, and only they count towards the address's limit (the slot is claimed first and given back on success,
 * so parallel guesses cannot all pass a count).
 */
export async function redeemableGiftCard(db: D1Database, indexKey: string | undefined, ip: string | null, raw: unknown): Promise<Redeemable> {
  const indexer = await loadIndexer(indexKey);
  if (!indexer) return { ok: false, reason: 'invalid' };
  const slot = await claimIpSlot(db, `gift:ip:${(await indexer(`ip:${ip || 'unknown'}`)).slice(0, 32)}`, GIFT_TRIES, Date.now(), GIFT_WINDOW_MS);
  if (slot == null) return { ok: false, reason: 'rate' };
  const code = normalizeGiftCode(raw);
  const card = code
    ? await db.prepare(`${CARD_SELECT} WHERE g.code_hash = ?1 AND g.disabled_at IS NULL AND g.voided_at IS NULL AND g.currency = ?2`).bind(await hashCode(indexer, code), CURRENCY).first<GiftCard>()
    : null;
  if (!card || card.balance <= 0) return { ok: false, reason: 'invalid' };
  await db.prepare('DELETE FROM cms_login_attempts WHERE rowid = ?1').bind(slot).run();
  return { ok: true, account: giftAccount(card.id), balanceCents: card.balance, last4: card.last4 };
}

async function emailCodes(env: Env, s: Settings, o: OrderView, cards: { id: string; code: string; cents: number }[]): Promise<boolean> {
  if (!o.buyer_email || o.buyer_email === ERASED || o.buyer_email === '[sealed]') return false;
  const shop = `${env.PUBLIC_URL.replace(/\/$/, '')}/shop`;
  const m = await sendMail(env, { to: o.buyer_email, ...giftCardEmail(s, o, cards.map((c) => ({ code: formatGiftCode(c.code), amount: money(c.cents) })), shop) });
  if (m.ok) await env.DB.batch(cards.map((c) => env.DB.prepare('UPDATE gift_cards SET emailed_at = ?2 WHERE id = ?1').bind(c.id, Date.now())));
  await addEvent(env.DB, o.id, 'email', m.ok
    ? `Gift card${cards.length === 1 ? '' : 's'} emailed to the buyer`
    : `Gift card email failed: ${m.error}. Use "Send a new code" on the card.`);
  // The buyer has paid and has no code, and nothing sends it again by itself: tell the owner.
  if (!m.ok) await notifyOwner(env, { title: `⚠️ ${o.id}: gift card not sent`, body: `${o.id} is paid, but the gift card email failed. Use "Send a new code" on the card.\n${CMS_URL}/admin/orders/${o.id}` });
  return m.ok;
}

/**
 * Makes the cards a paid order bought that do not exist yet, and emails their codes. Safe to run again: a unit
 * gets one card. Never for an order that is not paid.
 */
export async function issueGiftCards(env: Env, s: Settings, orderId: string): Promise<number> {
  const o = await getOrder(env.DB, orderId);
  if (!o || (o.status !== 'paid' && o.status !== 'shipped')) return 0;
  const { results: lines } = await env.DB.prepare('SELECT slug, quantity, unit_price_cents FROM order_lines WHERE order_id = ?1 AND gift_card = 1 ORDER BY slug')
    .bind(orderId).all<{ slug: string; quantity: number; unit_price_cents: number }>();
  if (!lines.length) return 0;
  const indexer = await loadIndexer(env.PII_INDEX_KEY);
  if (!indexer) return 0;
  const made: { id: string; code: string; cents: number }[] = [];
  const have = new Set((await cardsOfOrder(env.DB, orderId)).map((c) => `${c.line_slug}#${c.unit_no}`));
  for (const l of lines) {
    for (let unit = 1; unit <= l.quantity; unit++) {
      if (have.has(`${l.slug}#${unit}`) || l.unit_price_cents <= 0) continue;
      const id = newId();
      const code = newGiftCode();
      const at = Date.now();
      const [ins] = await env.DB.batch([
        env.DB.prepare(
          `INSERT OR IGNORE INTO gift_cards (id, code_hash, last4, currency, value_cents, order_id, line_slug, unit_no, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
        ).bind(id, await hashCode(indexer, code), code.slice(-4), CURRENCY, l.unit_price_cents, orderId, l.slug, unit, at),
        env.DB.prepare(`INSERT INTO ledger_entries (account, currency, amount_cents, kind, order_id, created_at) SELECT ?1, ?2, ?3, 'issue', ?4, ?5 WHERE changes() = 1`)
          .bind(giftAccount(id), CURRENCY, l.unit_price_cents, orderId, at),
      ]);
      if (ins!.meta.changes === 1) made.push({ id, code, cents: l.unit_price_cents });
    }
  }
  if (!made.length) return 0;
  await addEvent(env.DB, orderId, 'digital', `${made.length} gift card${made.length === 1 ? '' : 's'} issued`);
  await emailCodes(env, s, o, made);
  return made.length;
}

/** Every minute: an issue that was cut off (the request died between "paid" and the cards) is finished. */
export async function issuePendingGiftCards(env: Env, s: Settings): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT o.id FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.gift_card = 1 AND o.status IN ('paid', 'shipped') AND o.created_at >= ?1
      GROUP BY o.id HAVING SUM(l.quantity) > (SELECT COUNT(*) FROM gift_cards g WHERE g.order_id = o.id) LIMIT 10`,
  ).bind(new Date(Date.now() - 30 * 86400_000).toISOString()).all<{ id: string }>();
  let n = 0;
  for (const o of results ?? []) n += await issueGiftCards(env, s, o.id);
  return n;
}

/** A new code for a card (the old one stops working), emailed to the buyer of the order that bought it. */
export async function sendNewCode(env: Env, s: Settings, cardId: string): Promise<{ ok: boolean; error?: string }> {
  const card = await getCard(env.DB, cardId);
  if (!card || card.voided_at) return { ok: false, error: 'This card was voided.' };
  const o = await getOrder(env.DB, card.order_id);
  if (!o?.buyer_email || o.buyer_email === ERASED || o.buyer_email === '[sealed]') return { ok: false, error: 'The buyer’s email is no longer on the order, so a new code can’t be sent.' };
  const indexer = await loadIndexer(env.PII_INDEX_KEY);
  if (!indexer) return { ok: false, error: 'Customer-data keys are not configured.' };
  const code = newGiftCode();
  await env.DB.prepare('UPDATE gift_cards SET code_hash = ?2, last4 = ?3, emailed_at = NULL WHERE id = ?1 AND voided_at IS NULL').bind(card.id, await hashCode(indexer, code), code.slice(-4)).run();
  const sent = await emailCodes(env, s, o, [{ id: card.id, code, cents: card.value_cents }]);
  return sent ? { ok: true } : { ok: false, error: 'The email could not be sent. The old code no longer works; try again.' };
}

export async function setCardDisabled(db: D1Database, cardId: string, disabled: boolean): Promise<boolean> {
  const r = await db.prepare(`UPDATE gift_cards SET disabled_at = ${disabled ? 'COALESCE(disabled_at, ?2)' : 'NULL'} WHERE id = ?1 AND voided_at IS NULL`)
    .bind(...(disabled ? [cardId, Date.now()] : [cardId])).run();
  return r.meta.changes === 1;
}

/**
 * Removes what is left on a card, for good: what a refund of the purchase needs first. Can be run again if money
 * came back to the card later. Returns what was removed.
 */
export async function voidCard(db: D1Database, cardId: string, by: string): Promise<number> {
  const before = await getCard(db, cardId);
  if (!before) return 0;
  const account = giftAccount(cardId);
  await db.batch([
    db.prepare('UPDATE gift_cards SET voided_at = COALESCE(voided_at, ?2) WHERE id = ?1').bind(cardId, Date.now()),
    db.prepare(
      `INSERT INTO ledger_entries (account, currency, amount_cents, kind, order_id, created_by, created_at)
       SELECT account, currency, -SUM(amount_cents), 'close', ?2, ?3, ?4 FROM ledger_entries WHERE account = ?1 GROUP BY account, currency HAVING SUM(amount_cents) > 0`,
    ).bind(account, before.order_id, by, Date.now()),
  ]);
  return before.balance - (await balanceOf(db, account, before.currency));
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Abandoned checkouts (Orders → Abandoned checkouts).
 *
 * A checkout is saved once the shopper has typed a valid email on the checkout
 * page, and is "abandoned" when no order follows within an hour. The browser
 * holds a random token (localStorage), and only its SHA-256 is stored. The
 * email and name are sealed like order data, with the email's blind index for
 * matching. Prices are re-read from the catalog, never taken from the browser.
 *
 * Sending the order marks the checkout completed and erases its email and name.
 * Staff can email a recovery link: a separate one-time-per-send token that
 * restores the cart on this shopper's browser. A checkout that is not
 * completed is deleted 30 days after its last change.
 */
import { currentMarket, inMoney, sumsShown } from '../core/market.ts';
import { asCustomer } from './catalogs';
import { inCountry } from './markets';
import type { Env } from '../types';
import { chosenPrice, getProducts, resolveKey, STOCK_KEY_RE, type Product } from '../core/catalog';
import { addonText, cleanPicks, resolvePicks, type Picks } from '../core/addons';
import { MAX_ORDER_QTY } from '../core/quantityRules';
import { splitTyped, TYPED } from './addons';
import { money } from './util';
import { planLabel, type Plan } from '../core/subscriptions';
import { randomToken, sha256Hex } from './crypto';
import { eidx, openRow, sealRow } from './pii';

export const ABANDONED_AFTER_MS = 60 * 60_000;
export const CHECKOUT_KEEP_DAYS = 30;
export const MAX_CHECKOUT_LINES = 50;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

/** `amount`: pay what you want (core/pwyw.ts), the buyer's price for one item in the product's price unit. */
export type CheckoutLine = { slug: string; quantity: number; plan?: number; amount?: number; /** Add-ons (core/addons.ts). In the database without what was typed: that is sealed (CheckoutPii.typed). */ addons?: Picks };
export type CheckoutRow = {
  id: string; token_hash: string; email_idx: string | null; pii: string | null; country: string | null;
  lines: string; item_count: number; subtotal_cents: number; discount_code: string | null; customer_id: string | null;
  created_at: number; updated_at: number; completed_at: number | null; order_id: string | null;
  recovery_hash: string | null; recovery_sent_at: number | null; recovery_count: number; recovered: number;
};
/** `typed`: what the shopper typed in add-ons, by the line's place in `lines`. */
export type CheckoutPii = { email: string; name: string; typed?: Record<string, Record<string, string>> };
export type ShownLine = CheckoutLine & { name: string; variant: string | null; image: string | null; priceCents: number; lineCents: number; planLabel: string | null; available: boolean; /** The add-ons in words. */ extras?: string };

export const isCheckoutToken = (v: unknown): v is string => typeof v === 'string' && TOKEN_RE.test(v);

/** The lines the browser sent, cleaned: known keys only, whole quantities, at most 50 lines. */
export function cleanLines(raw: unknown): CheckoutLine[] {
  if (!Array.isArray(raw)) return [];
  const out: CheckoutLine[] = [];
  for (const l of raw.slice(0, MAX_CHECKOUT_LINES)) {
    if (!l || typeof l !== 'object') continue;
    const slug = (l as any).slug, qty = (l as any).qty ?? (l as any).quantity, plan = (l as any).plan;
    if (typeof slug !== 'string' || slug.length > 100 || !STOCK_KEY_RE.test(slug)) continue;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_ORDER_QTY) continue;
    const line: CheckoutLine = { slug, quantity: qty };
    if (Number.isInteger(plan) && plan > 0) line.plan = plan;
    // Only a whole, positive number is kept; the product's bounds are checked whenever the line is priced.
    const amount = (l as any).amount;
    if (Number.isSafeInteger(amount) && amount > 0) line.amount = amount;
    const picks = cleanPicks((l as any).addons);
    if (picks && Object.keys(picks).length) line.addons = picks;
    out.push(line);
  }
  return out;
}

/** Lines with names and today's prices; a line whose product is gone or not on sale is kept but marked unavailable. */
export async function priceLines(db: D1Database, lines: CheckoutLine[]): Promise<{ lines: ShownLine[]; subtotalCents: number; itemCount: number }> {
  const products = await getProducts(db, lines.map((l) => l.slug));
  const planIds = [...new Set(lines.map((l) => l.plan).filter((x): x is number => !!x))];
  const plans = new Map<number, Plan>();
  if (planIds.length) {
    const { results } = await db.prepare(`SELECT * FROM subscription_plans WHERE id IN (${planIds.map(() => '?').join(',')})`).bind(...planIds).all<Plan>();
    for (const p of results) plans.set(p.id, p);
  }
  let subtotalCents = 0, itemCount = 0;
  const shown = lines.map((l) => {
    const p: Product | undefined = products.get(l.slug.split(':')[0]);
    const item = p ? resolveKey(p, l.slug) : null;
    const plan = l.plan ? plans.get(l.plan) : undefined;
    // A pay-what-you-want line is priced at the amount the shopper chose, checked against today's terms like a
    // checkout; a missing or refused amount makes it unavailable (the shopper picks it again on the product page).
    const chosen = p && item && (p.pwyw || l.amount !== undefined) ? chosenPrice(p, l.slug, l.amount) : null;
    // A plan and a chosen amount never go together (checkout refuses it), so such a line is unavailable too.
    // Today's add-ons at today's prices; one that is gone, or a required one that is new, needs the product page again.
    const extra = p && item ? resolvePicks(p, l.addons ?? {}) : null;
    // A text that can't be opened any more is asked again; its placeholder is never ordered.
    const lost = Object.values(l.addons ?? {}).includes(TYPED);
    const available = !!(p && item && extra?.ok && !lost && p.status === 'active' && (!l.plan || (plan && plan.active && plan.product_slug === p.slug)) && (!chosen || (chosen.ok && !l.plan)));
    const priceCents = (chosen ? (chosen.ok ? chosen.unitCents : 0) : item?.priceCents ?? 0) + (extra?.ok ? extra.unitCents : 0);
    const lineCents = priceCents * l.quantity;
    if (available) { subtotalCents += lineCents; itemCount += l.quantity; }
    return { ...l, name: p?.name ?? l.slug, variant: item?.title ?? null, image: item?.image ?? p?.image ?? null, priceCents, lineCents, planLabel: plan ? planLabel(plan) : null, available, ...(extra?.ok && extra.items.length ? { extras: addonText(extra, money, '…') } : {}) };
  });
  return { lines: shown, subtotalCents, itemCount };
}

/**
 * Saves or updates the checkout for this browser token. Nothing is saved
 * without a valid email and at least one line that is on sale. A checkout
 * already completed is left alone (the browser starts a new token).
 */
export async function saveCheckout(env: Env, input: {
  token: string; email: string; name: string; country: string; lines: CheckoutLine[]; discountCode: string; customerId: string | null; at: number;
}): Promise<'saved' | 'ignored'> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254 || !input.lines.length) return 'ignored';
  const priced = await priceLines(env.DB, input.lines);
  if (!priced.itemCount) return 'ignored';
  const tokenHash = await sha256Hex(input.token);
  const existing = await env.DB.prepare('SELECT id, completed_at FROM checkouts WHERE token_hash = ?').bind(tokenHash).first<{ id: string; completed_at: number | null }>();
  if (existing?.completed_at) return 'ignored';
  const id = existing?.id ?? `c_${randomToken(12)}`;
  // What was typed in add-ons is sealed with the email; the row keeps only that something was.
  const products = await getProducts(env.DB, input.lines.filter((l) => l.addons).map((l) => l.slug));
  const typed: Record<string, Record<string, string>> = {};
  const stored = input.lines.map((l, i) => {
    if (!l.addons) return l;
    const x = splitTyped(products.get(l.slug.split(':')[0])?.addonsRaw, l.addons);
    if (Object.keys(x.typed).length) typed[i] = x.typed;
    return { ...l, addons: x.picks };
  });
  const pii = await sealRow('checkouts', id, { email, name: input.name.slice(0, 200), ...(Object.keys(typed).length ? { typed } : {}) } satisfies CheckoutPii);
  const country = input.country.slice(0, 80) || null;
  // The codes entered, comma separated.
  const code = /^[A-Za-z0-9_-]{1,40}(,[A-Za-z0-9_-]{1,40}){0,4}$/.test(input.discountCode) ? input.discountCode.toUpperCase() : null;
  const lines = JSON.stringify(stored);
  if (existing) {
    await env.DB.prepare(
      `UPDATE checkouts SET email_idx = ?2, pii = ?3, country = ?4, lines = ?5, item_count = ?6, subtotal_cents = ?7, discount_code = ?8,
         customer_id = COALESCE(?9, customer_id), updated_at = ?10 WHERE id = ?1 AND completed_at IS NULL`,
    ).bind(id, await eidx(email), pii, country, lines, priced.itemCount, priced.subtotalCents, code, input.customerId, input.at).run();
  } else {
    await env.DB.prepare(
      `INSERT INTO checkouts (id, token_hash, email_idx, pii, country, lines, item_count, subtotal_cents, discount_code, customer_id, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11) ON CONFLICT(token_hash) DO NOTHING`,
    ).bind(id, tokenHash, await eidx(email), pii, country, lines, priced.itemCount, priced.subtotalCents, code, input.customerId, input.at).run();
  }
  return 'saved';
}

/** The order was sent: the checkout is completed, linked to the order, and its email and name are erased. */
export async function completeCheckout(db: D1Database, token: string, orderId: string, at: number): Promise<void> {
  await db.prepare(
    `UPDATE checkouts SET completed_at = ?3, order_id = ?2, pii = NULL, recovery_hash = NULL,
       recovered = CASE WHEN recovery_sent_at IS NOT NULL THEN 1 ELSE 0 END
     WHERE token_hash = ?1 AND completed_at IS NULL AND EXISTS (SELECT 1 FROM orders WHERE id = ?2)`,
  ).bind(await sha256Hex(token), orderId, at).run();
}

export async function openCheckoutPii(row: Pick<CheckoutRow, 'id' | 'pii'>): Promise<CheckoutPii | null> {
  if (!row.pii) return null;
  try { return await openRow<CheckoutPii>('checkouts', row.id, row.pii); } catch { return null; }
}

/** The saved cart, with what was typed in add-ons put back when it can be opened. */
export function savedLines(row: Pick<CheckoutRow, 'lines'>, pii: CheckoutPii | null): CheckoutLine[] {
  return (JSON.parse(row.lines) as CheckoutLine[]).map((l, i) => (l.addons && pii?.typed?.[i] ? { ...l, addons: { ...l.addons, ...pii.typed[i] } } : l));
}

/** A new recovery link for this checkout (the previous one stops working). Returns the token for the link. */
export async function newRecoveryToken(db: D1Database, id: string, at: number): Promise<string> {
  const token = randomToken(24);
  await db.prepare('UPDATE checkouts SET recovery_hash = ?2, recovery_sent_at = ?3, recovery_count = recovery_count + 1 WHERE id = ?1 AND completed_at IS NULL')
    .bind(id, await sha256Hex(token), at).run();
  return token;
}

/** The checkout a recovery link points to, while it is open and not too old. */
export async function checkoutForRecovery(db: D1Database, token: string, at: number): Promise<CheckoutRow | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  return db.prepare('SELECT * FROM checkouts WHERE recovery_hash = ? AND completed_at IS NULL AND updated_at > ?')
    .bind(await sha256Hex(token), at - CHECKOUT_KEEP_DAYS * 86400_000).first<CheckoutRow>();
}

/** The browser that opens a recovery link takes over the checkout: a new browser token, so the order completes it. */
export async function adoptCheckout(db: D1Database, id: string): Promise<string> {
  const token = randomToken(32);
  await db.prepare('UPDATE checkouts SET token_hash = ?2 WHERE id = ?1 AND completed_at IS NULL').bind(id, await sha256Hex(token)).run();
  return token;
}

/** Retention: open checkouts 30 days after their last change; completed ones keep only counts and go after a year. */
export async function pruneCheckouts(db: D1Database, at: number): Promise<number> {
  const r = await db.batch([
    db.prepare('DELETE FROM checkouts WHERE completed_at IS NULL AND updated_at < ?').bind(at - CHECKOUT_KEEP_DAYS * 86400_000),
    db.prepare('DELETE FROM checkouts WHERE completed_at IS NOT NULL AND completed_at < ?').bind(at - 365 * 86400_000),
  ]);
  return (r[0].meta.changes ?? 0) + (r[1].meta.changes ?? 0);
}

/**
 * The lines of a saved checkout as its shopper would see them now: their company's catalog, and the prices of the country
 * they typed. `money` is the currency they read (core/market.ts inMoney): an email shows it, the admin the store's.
 */
export async function pricedFor(db: D1Database, x: Pick<CheckoutRow, 'lines' | 'customer_id' | 'country'>, pii: CheckoutPii | null) {
  return asCustomer(db, x.customer_id, () => inCountry(db, x.country, async () => {
    const market = currentMarket(), priced = await inMoney(market, () => priceLines(db, savedLines(x, pii)));
    if (market) sumsShown(market, { lines: priced.lines.filter((l) => l.available).map((l) => ({ unitCents: l.priceCents, quantity: l.quantity })), discountCents: 0, reliefCents: 0, tipCents: 0, dutyCents: 0, shippingCents: 0, addedCents: 0 });
    return { ...priced, money: market };
  }));
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Pre-order deposits (migrations/0082), the rules. lib/balances.ts takes the second payment.
 *
 * - A pre-order product can ask for a percentage at checkout. The deposit of an order is that part of what those items
 *   cost the buyer (after discounts, with their add-ons and VAT), and the full price of any other item on it.
 * - The rest, with shipping and a tip, is the balance: a fixed amount in the store currency, asked for later.
 * - The buyer may always pay everything at once instead.
 * - An order that has something delivered on payment (a download, a gift card) or a subscription is paid at once.
 */
import { splitKey, type Product } from './catalog.ts';

export const DEPOSIT_PCT_RANGE = [1, 99] as const;
/** Neither part may be smaller than this: a few cents can't be sent on chain. */
export const MIN_PART_CENTS = 100;
export const BALANCE_DAYS = { min: 1, max: 365, default: 14 } as const;

export type DepositPcts = Record<string, number>;

/** The percentage each line is sold with, or null when these items are paid at once. */
export function depositPcts(products: ReadonlyMap<string, Product> | readonly Product[], lines: readonly { slug: string; plan?: number | null }[]): DepositPcts | null {
  const bySlug = Array.isArray(products) ? new Map((products as readonly Product[]).map((p) => [p.slug, p])) : products as ReadonlyMap<string, Product>;
  const out: DepositPcts = {};
  for (const l of lines) {
    const p = bySlug.get(splitKey(l.slug).slug);
    if (!p || l.plan != null || p.giftCard || p.kind !== 'physical') return null;
    if (p.preorderNote && p.depositPct) out[l.slug] = p.depositPct;
  }
  return Object.keys(out).length ? out : null;
}

/** What is paid at checkout of lines that cost the buyer `paidCents`, or null when splitting makes no sense. */
export function depositCents(lines: readonly { slug: string; paidCents: number }[], pcts: DepositPcts): number | null {
  const all = lines.reduce((n, l) => n + l.paidCents, 0);
  const now = lines.reduce((n, l) => n + (pcts[l.slug] ? Math.round((l.paidCents * pcts[l.slug]) / 100) : l.paidCents), 0);
  return now >= MIN_PART_CENTS && all - now >= MIN_PART_CENTS ? now : null;
}

export type BalanceOrder = {
  status: string; total_cents: number; shipping_cents?: number | null; shipping_quote_cents?: number | null; vat_mode?: string | null; vat_cents?: number | null;
  deposit_cents?: number | null; balance_open?: number | null;
  /** On payment terms (core/terms.ts), and what staff took off the amount owed. */
  terms_days?: number | null; owed_less_cents?: number | null;
};

/** All of an order: the goods and tip, shipping, and VAT when it is added on top. */
export const fullValue = (o: BalanceOrder): number =>
  o.total_cents + (o.shipping_cents ?? o.shipping_quote_cents ?? 0) + (o.vat_mode === 'exclusive' ? o.vat_cents ?? 0 : 0);

/** What is left after the deposit, or owed on an order on payment terms; 0 once it is paid, and on an order paid at once. */
export const balanceCents = (o: BalanceOrder): number => (!o.balance_open ? 0
  : o.deposit_cents != null ? Math.max(0, fullValue(o) - o.deposit_cents)
  : onTerms(o) ? Math.max(0, fullValue(o) - (o.owed_less_cents ?? 0)) : 0);

/** Accepted on payment terms (core/terms.ts) and not paid: it ships like a paid order. */
export const onTerms = (o: BalanceOrder): boolean => o.terms_days != null && !!o.balance_open && (o.status === 'paid' || o.status === 'shipped');
/** The deposit is paid and the rest is not: nothing ships yet. */
export const awaitsBalance = (o: BalanceOrder): boolean => o.status === 'paid' && !!o.balance_open && o.terms_days == null;
/** Something is left to pay with an invoice of lib/balances.ts. */
export const owes = (o: BalanceOrder): boolean => awaitsBalance(o) || onTerms(o);

export const BALANCE_FIRST = 'The rest of this order is not paid yet, so nothing of it can ship.';

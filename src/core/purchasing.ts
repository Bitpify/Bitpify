// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Buying stock: what a unit really cost, and what that makes of an item's cost. Pure; the database part is lib/purchases.ts. */

export type PurchaseCosts = {
  /** Units of the store currency for 1 of the order's. */
  rate: number;
  /** On the supplier's invoice, in the order's currency. */
  freightCents: number;
  /** Customs and the like, in the store currency. */
  otherCents: number;
};
export type CostLine = { slug: string; qty: number; /** In the order's currency; null: not known. */ unitCents: number | null };

/**
 * What one unit of each line cost, in store cents: its price, and a share of the freight and other costs by value (by
 * units when nothing has a price above 0). The shares are of all units ordered, so goods that come in two parcels cost
 * the same in both. A line without a price has no cost and takes no share.
 */
export function landedCosts(lines: readonly CostLine[], c: PurchaseCosts): Map<string, number | null> {
  const known = lines.filter((l) => l.unitCents !== null);
  const value = known.reduce((n, l) => n + l.qty * l.unitCents!, 0), units = known.reduce((n, l) => n + l.qty, 0);
  const extra = c.freightCents * c.rate + c.otherCents;
  return new Map(lines.map((l) => [l.slug, l.unitCents === null ? null
    : Math.round(l.unitCents * c.rate + (value > 0 ? (extra * l.unitCents) / value : extra / units))]));
}

/** The cost of an item after `qty` units at `cents` join the `held` ones at `was`. Also in SQL: lib/purchases.ts. */
export const averageCost = (held: number, was: number | null, qty: number, cents: number): number =>
  (was === null || held <= 0 ? cents : Math.round((held * was + qty * cents) / (held + qty)));

export const poNumber = (id: number) => `PO-${String(id).padStart(4, '0')}`;

export type PurchaseStatus = 'draft' | 'ordered' | 'closed' | 'cancelled';
/** What staff read: an order that waits for goods is on its way, or came in part. */
export function purchaseState(status: PurchaseStatus, lines: { qty: number; received: number }): { text: string; tone: '' | 'b-ok' | 'b-info' | 'b-warn' } {
  if (status === 'draft') return { text: 'Draft', tone: 'b-info' };
  if (status === 'cancelled') return { text: 'Cancelled', tone: '' };
  if (status === 'closed') return lines.received >= lines.qty ? { text: 'Received', tone: 'b-ok' } : { text: 'Closed, not all received', tone: '' };
  return lines.received > 0 ? { text: 'Partly received', tone: 'b-warn' } : { text: 'Ordered', tone: 'b-warn' };
}

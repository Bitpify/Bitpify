// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What a new delivery country does to an order sold under reverse charge. The buyer's VAT number was checked for the
 * country the order was placed for; in any other, VAT is due.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { countryCode } from '../core/countries';
import { invoiceTax, taxStatements } from '../core/orderTax';
import { taxMode } from '../core/vat';
import type { OrderView, Settings } from '../types';
import { getLines, getOrder } from './orders';

const moved = (o: Pick<OrderView, 'vat_country' | 'vat_reverse'>, country: string) => o.vat_reverse === 1 && (countryCode(country) ?? '') !== o.vat_country;

/** Why the country can't be changed any more, or null: an invoice without VAT is out, or was paid. */
export const countryLock = (o: OrderView, country: string): string | null => (moved(o, country) && o.status !== 'reserved'
  ? 'This order was invoiced without VAT (reverse charge) for its delivery country, so the country can’t change. Cancel it and create a new order.' : null);

/**
 * After the country of a not yet invoiced order was changed: VAT goes back on, at the new country's rates. Returns what
 * happened, for the timeline. An order that is not under reverse charge is worked out again when its invoice is made.
 */
export async function retaxForCountry(db: D1Database, s: Settings, orderId: string): Promise<string | null> {
  const o = await getOrder(db, orderId);
  if (!o || !moved(o, o.buyer_country)) return null;
  // Its invoice was made in the same moment as the change (countryLock refuses it a moment later).
  if (o.status !== 'reserved') return 'The delivery country changed while an invoice without VAT was being made. Cancel this order and create a new one.';
  const lines = await getLines(db, orderId);
  // The stored shipping price is net; with VAT included in prices it becomes a price with VAT again.
  const grossUp = (cents: number, bps: number, inclusive: boolean) => (inclusive ? Math.round((cents * (10_000 + bps)) / 10_000) : cents);
  const first = await invoiceTax(db, taxMode(s), o, lines, 0);
  const ship = o.shipping_quote_cents == null ? null : grossUp(o.shipping_quote_cents, first.tax.rateBps, o.vat_mode === 'inclusive');
  const { terms, tax } = await invoiceTax(db, taxMode(s), o, lines, ship ?? 0);
  await db.batch([
    ...taxStatements(db, orderId, terms, tax, true),
    db.prepare("UPDATE orders SET shipping_quote_cents = ?2 WHERE id = ?1").bind(orderId, ship),
  ]);
  return 'The delivery country changed, so this order is no longer under reverse charge: VAT is charged.';
}

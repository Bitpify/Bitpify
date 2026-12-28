// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What a new delivery country does to an order sold under reverse charge. The buyer's VAT number was checked for the
 * country the order was placed for; in any other, VAT is due.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { countryCode } from '../core/countries';
import { dutyTermsFor } from '../core/duties';
import { invoiceTax, netShipping, stampedTerms, taxLinesOf, taxStatements } from '../core/orderTax';
import { taxMode } from '../core/vat';
import type { OrderView, Settings } from '../types';
import { getLines, getOrder } from './orders';
import { CLAIM_MS } from './terms';
import { money } from './util';

const moved = (o: Pick<OrderView, 'vat_country' | 'vat_reverse'>, country: string) => o.vat_reverse === 1 && (countryCode(country) ?? '') !== o.vat_country;

/** Why the country can't be changed any more, or null: an invoice without VAT is out, or was paid. */
export const countryLock = (o: OrderView, country: string): string | null => (moved(o, country) && o.status !== 'reserved'
  ? 'This order was invoiced without VAT (reverse charge) for its delivery country, so the country can’t change. Cancel it and create a new order.' : null);

/** Writes a new total only while nothing is invoiced and no invoice is being made. False: one was made in the same moment. */
async function writeUninvoiced(db: D1Database, orderId: string, statements: D1PreparedStatement[]): Promise<boolean> {
  const guard = db.prepare(`INSERT INTO order_edit_guard (sentinel) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND status = 'reserved')
    OR EXISTS (SELECT 1 FROM cms_order_meta m WHERE m.order_id = ?1 AND (COALESCE(m.btcpay_invoice_id, '') <> '' OR (m.invoice_claim IS NOT NULL AND m.invoice_claim_at > ?2)))`).bind(orderId, Date.now() - CLAIM_MS);
  try { await db.batch([guard, ...statements]); return true; } catch (e) {
    if (String(e instanceof Error ? e.message : e).includes('order_not_editable')) return false;
    throw e;
  }
}

/**
 * After the country of a not yet invoiced order was changed: VAT goes back on, at the new country's rates. Returns what
 * happened, for the timeline. An order that is not under reverse charge is worked out again when its invoice is made.
 */
export async function retaxForCountry(db: D1Database, s: Settings, orderId: string): Promise<string | null> {
  const o = await getOrder(db, orderId);
  if (!o || !moved(o, o.buyer_country)) return null;
  // Its invoice was made in the same moment as the change (countryLock refuses it a moment later).
  const late = 'The delivery country changed while an invoice without VAT was being made. Cancel this order and create a new one.';
  if (o.status !== 'reserved') return late;
  const lines = await getLines(db, orderId);
  // The stored shipping price has the VAT taken out, by the terms the order was sold with: put the listed price back, as
  // for the goods. A listed price is the same in every country.
  const was = stampedTerms(o, lines)!;
  const net = (cents: number) => netShipping(was, taxLinesOf(lines), o.discount_cents ?? 0, cents);
  const listed = (cents: number) => {
    const near = Math.round((cents * 1_000_000) / net(1_000_000));
    // Two listed prices a cent apart can round to the same net price: the lower one, so nobody pays more than was listed.
    return [near - 2, near - 1, near, near + 1].find((c) => c >= 0 && net(c) === cents) ?? near;
  };
  const ship = o.shipping_quote_cents == null ? null : listed(o.shipping_quote_cents);
  const { terms, tax } = await invoiceTax(db, taxMode(s), o, lines, ship ?? 0);
  if (!await writeUninvoiced(db, orderId, [
    ...taxStatements(db, orderId, terms, tax, true),
    db.prepare("UPDATE orders SET shipping_quote_cents = ?2 WHERE id = ?1").bind(orderId, ship),
  ])) return late;
  return 'The delivery country changed, so this order is no longer under reverse charge: VAT is charged.';
}

/**
 * The delivery country of an order was edited: its import duties become those of the new country, while nothing is
 * invoiced yet. Returns what to say in the timeline, or null when nothing changed.
 */
export async function redutyForCountry(db: D1Database, s: Settings, orderId: string, was: string | null): Promise<string | null> {
  const o = await getOrder(db, orderId);
  if (!o || countryCode(was) === countryCode(o.buyer_country)) return null;
  const lines = await getLines(db, orderId), fresh = o.shipping_kind === 'pickup' ? null : await dutyTermsFor(db, o.buyer_country, lines.map((l) => l.slug));
  if (!fresh && !o.duty_terms) return null;
  const late = `The delivery country changed after the invoice was made, so import duties and taxes stay as they were${o.duty_cents ? ` (${money(o.duty_cents)})` : ''}.`;
  if (o.status !== 'reserved') return late;
  const next = { ...o, duty_terms: fresh ? JSON.stringify(fresh) : null };
  const { terms, tax } = await invoiceTax(db, taxMode(s), next, lines, o.shipping_quote_cents ?? 0);
  if (!await writeUninvoiced(db, orderId, [db.prepare('UPDATE orders SET duty_terms = ?2 WHERE id = ?1').bind(orderId, next.duty_terms), ...taxStatements(db, orderId, terms, tax, true)])) return late;
  return tax.dutyCents !== (o.duty_cents ?? 0) ? `The delivery country changed: import duties and taxes are now ${money(tax.dutyCents)}.` : null;
}

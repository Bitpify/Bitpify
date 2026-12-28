// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The arithmetic of changing the items of a paid order (pure).
 *
 * - A line already on the order keeps the price the buyer paid per item, also when its quantity goes up.
 * - A new line is priced at today's price.
 * - The order's discount is spread over its lines by value (as for VAT and exchanges): removed items take their share
 *   with them, so what comes off is what was paid for them; added items get no discount.
 * - The shipping charge and the tip stay. VAT uses the order's own rates and mode, not today's, and an order sold under
 *   reverse charge stays under it (`taxedTotals`).
 */
import { allocateDiscount, orderVat, orderVatAdded, type TaxMode } from './vat.ts';
import { orderTax, vatOnTop, type OrderTax, type TaxLine, type TaxTerms } from './orderTax.ts';

export type EditLine = { slug: string; quantity: number; unit_price_cents: number };

export type EditTerms = {
  shippingCents: number;
  tipCents: number;
  /** Import duties and taxes in the total (core/duties.ts); 0 when left out. */
  dutyCents?: number;
  vatMode: TaxMode;
  rateBps: number;
};

export type EditTotals = {
  subtotalCents: number;
  discountCents: number;
  /** orders.total_cents: goods after the discount, plus the tip and import duties. */
  totalCents: number;
  vatCents: number;
  /** What the order is worth: total, shipping, and VAT when it is added on top. */
  valueCents: number;
};

export function orderTotals(lineCents: number[], discountCents: number, terms: EditTerms): EditTotals {
  const subtotalCents = lineCents.reduce((a, b) => a + b, 0);
  const discount = Math.max(0, Math.min(discountCents, subtotalCents));
  const totalCents = subtotalCents - discount + terms.tipCents + (terms.dutyCents ?? 0);
  const vat = terms.vatMode === 'exclusive'
    ? orderVatAdded(lineCents, discount, terms.shippingCents, terms.rateBps)
    : orderVat(lineCents, discount, terms.shippingCents, terms.rateBps);
  return { subtotalCents, discountCents: discount, totalCents, vatCents: vat.vatCents, valueCents: totalCents + terms.shippingCents + (terms.vatMode === 'exclusive' ? vat.vatCents : 0) };
}

/** The same for an order whose rates are stored on it (core/orderTax.ts): lines at their own rates, or reverse charge. */
export function taxedTotals(tt: TaxTerms, lines: TaxLine[], subtotalCents: number, discountCents: number, shippingCents: number, tipCents: number, dutyCents = 0): EditTotals & { tax: OrderTax } {
  const discount = Math.max(0, Math.min(discountCents, subtotalCents));
  const tax = orderTax(tt, lines, discount, shippingCents);
  const totalCents = subtotalCents - discount - tax.reliefCents + tipCents + dutyCents;
  return { subtotalCents, discountCents: discount, totalCents, vatCents: tax.vatCents, valueCents: totalCents + shippingCents + vatOnTop(tt, tax), tax };
}

/** The discount left once the removed items have taken their share of it. */
export function keptDiscount(before: EditLine[], after: EditLine[], discountCents: number): number {
  const shares = allocateDiscount(before.map((l) => l.unit_price_cents * l.quantity), discountCents);
  return before.reduce((sum, l, i) => {
    const left = after.find((x) => x.slug === l.slug)?.quantity ?? 0;
    return sum + (left >= l.quantity ? shares[i] : Math.floor((shares[i] * left) / l.quantity));
  }, 0);
}

/** Units per line that the change adds (to hold in stock) and that it gives back. */
export function stockMoves(before: EditLine[], after: EditLine[]): { added: { slug: string; quantity: number }[]; removed: { slug: string; quantity: number }[] } {
  const was = new Map(before.map((l) => [l.slug, l.quantity]));
  const is = new Map(after.map((l) => [l.slug, l.quantity]));
  const added: { slug: string; quantity: number }[] = [];
  const removed: { slug: string; quantity: number }[] = [];
  for (const slug of new Set([...was.keys(), ...is.keys()])) {
    const d = (is.get(slug) ?? 0) - (was.get(slug) ?? 0);
    if (d > 0) added.push({ slug, quantity: d });
    if (d < 0) removed.push({ slug, quantity: -d });
  }
  return { added, removed };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Exchanges: returned items swapped for other items. The arithmetic (pure) and the SQL that says which return rows
 * still count. An exchange never adds value: what the replacement uses of the buyer's payment (credit_cents) is taken
 * out of what can still be refunded on the original order.
 */
import { allocateDiscount, orderVatAdded, type TaxMode } from './vat.ts';
import { orderTax, vatOnTop, type TaxLine, type TaxTerms } from './orderTax.ts';

/**
 * SQL: this order_returns row is an exchange that fell through. Its replacement order was cancelled or expired and
 * nothing of it was ever shipped, so it uses up none of the buyer's payment. `r` is the order_returns table or alias.
 */
export const voidExchangeSql = (r: string) => `(${r}.exchange_order_id IS NOT NULL AND EXISTS (SELECT 1 FROM orders x WHERE x.id = ${r}.exchange_order_id
  AND x.status IN ('cancelled', 'expired') AND NOT EXISTS (SELECT 1 FROM order_shipments sh WHERE sh.order_id = x.id)))`;

/** SQL: the row's items count as returned. A fallen-through exchange frees them again, unless they already arrived. */
export const countedReturnSql = (r: string) => `NOT (${voidExchangeSql(r)} AND ${r}.received_at IS NULL)`;

/** SQL: cents of order ?1's payment used by its exchanges. */
export const exchangedSql = `(SELECT COALESCE(SUM(e.credit_cents), 0) FROM order_returns e WHERE e.order_id = ?1 AND NOT ${voidExchangeSql('e')})`;

/** SQL: true when order ?1 has more of some line returned (or exchanged) than was bought. */
export const overReturnedSql = `EXISTS (SELECT 1 FROM (
    SELECT json_extract(j.value, '$.slug') AS slug, SUM(json_extract(j.value, '$.quantity')) AS n
      FROM order_returns q, json_each(q.lines) j WHERE q.order_id = ?1 AND ${countedReturnSql('q')} GROUP BY 1
  ) t WHERE t.n > COALESCE((SELECT quantity FROM order_lines l WHERE l.order_id = ?1 AND l.slug = t.slug), 0))`;

export type BoughtLine = { slug: string; quantity: number; lineCents: number };
export type Tax = { mode: TaxMode; rateBps: number };

export type ExchangeMoney = {
  /** What the buyer paid for the returned pieces (after the order's discount, VAT included). */
  returnedCents: number;
  /** The replacement items at today's prices, in the shop's price units (before VAT when VAT is added on top). */
  goodsCents: number;
  /** The replacement order's discount line, in the same units as goodsCents. */
  discountCents: number;
  /** VAT added on top of what is left to pay (tax-exclusive shops only). */
  vatAddedCents: number;
  /** What the buyer still has to pay. 0: the replacement ships free of charge. */
  dueCents: number;
  /** Taken from what can be refunded on the original order. */
  creditCents: number;
  /** A cheaper replacement: still owed to the buyer, to be refunded on the original order. */
  refundCents: number;
};

/**
 * @param refundableCents what is still unspent of the original payment (paid minus refunds minus earlier exchanges).
 * @param waive staff forgive the difference (same item, another size, bought with a discount). Never adds a refund.
 */
export function priceExchange(input: {
  bought: BoughtLine[];
  orderDiscountCents: number;
  returned: { slug: string; quantity: number }[];
  soldTax: Tax;
  tax: Tax;
  replacementCents: number[];
  refundableCents: number;
  waive?: boolean;
}): ExchangeMoney {
  const { bought, returned, soldTax, tax } = input;
  const shares = allocateDiscount(bought.map((l) => l.lineCents), input.orderDiscountCents);
  let paidGoods = 0;
  let paidVat = 0;
  for (const r of returned) {
    const i = bought.findIndex((l) => l.slug === r.slug);
    if (i < 0 || r.quantity <= 0) continue;
    const net = Math.floor(((bought[i].lineCents - shares[i]) * Math.min(r.quantity, bought[i].quantity)) / bought[i].quantity);
    paidGoods += net;
    if (soldTax.mode === 'exclusive') paidVat += Math.round((net * soldTax.rateBps) / 10_000);
  }
  const returnedCents = paidGoods + paidVat;
  const available = Math.max(0, Math.min(returnedCents, input.refundableCents));
  const added = tax.mode === 'exclusive' ? tax.rateBps : 0;
  // The available money, expressed in the units the replacement is priced in.
  const sameShape = available === returnedCents && soldTax.mode === 'exclusive' && soldTax.rateBps === added;
  const availableGoods = !added ? available : sameShape ? paidGoods : Math.floor((available * 10_000) / (10_000 + added));
  const goodsCents = input.replacementCents.reduce((a, b) => a + b, 0);
  const discountCents = input.waive ? goodsCents : Math.min(goodsCents, availableGoods);
  const vatAddedCents = added ? orderVatAdded(input.replacementCents, discountCents, 0, added).vatCents : 0;
  const dueCents = goodsCents - discountCents + vatAddedCents;
  const creditCents = discountCents >= availableGoods ? available : Math.min(available, discountCents + Math.round((discountCents * added) / 10_000));
  return { returnedCents, goodsCents, discountCents, vatAddedCents, dueCents, creditCents, refundCents: available - creditCents };
}

/**
 * The same when lines have different VAT rates, or under reverse charge: `priceExchange` knows one rate only.
 * `paidLines` is what the buyer paid for each bought line in all (VAT included, or net under reverse charge). The
 * replacement's discount is the smallest that leaves no more to pay than its own price less the money available, found
 * by searching, because every line rounds its VAT on its own.
 */
export function priceMixedExchange(input: {
  paidLines: { slug: string; quantity: number; paidCents: number }[];
  returned: { slug: string; quantity: number }[];
  terms: TaxTerms;
  replacement: TaxLine[];
  refundableCents: number;
  waive?: boolean;
  /** What discounts already take off the replacement (at the counter, where they apply as in any sale). */
  baseDiscountCents?: number;
}): ExchangeMoney {
  const { terms, replacement } = input, base = input.baseDiscountCents ?? 0;
  const returnedCents = input.returned.reduce((n, r) => {
    const l = input.paidLines.find((x) => x.slug === r.slug);
    return l && r.quantity > 0 ? n + Math.floor((l.paidCents * Math.min(r.quantity, l.quantity)) / l.quantity) : n;
  }, 0);
  const available = Math.max(0, Math.min(returnedCents, input.refundableCents));
  const goodsCents = replacement.reduce((n, l) => n + l.cents + (l.extraCents ?? 0), 0);
  const pay = (discount: number) => {
    const tax = orderTax(terms, replacement, discount, 0);
    return { due: goodsCents - discount - tax.reliefCents + vatOnTop(terms, tax), vatAdded: vatOnTop(terms, tax) };
  };
  const full = pay(base).due;
  const target = Math.max(0, full - available);
  // pay(hi) <= target always holds, so a rounding step can only ever favour the buyer.
  let lo = base, hi = goodsCents;
  if (!input.waive) {
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (pay(mid).due <= target) hi = mid; else lo = mid + 1;
    }
  }
  const { due: dueCents, vatAdded } = pay(hi);
  const creditCents = Math.min(available, full - dueCents);
  return { returnedCents, goodsCents, discountCents: hi - base, vatAddedCents: vatAdded, dueCents, creditCents, refundCents: available - creditCents };
}

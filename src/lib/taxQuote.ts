// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The VAT part of the totals the cart and checkout show before ordering (routes/api.ts), worked out as
 * core/placeOrder.ts works it out for the order. A business's VAT number is checked here only to show the right total;
 * the order checks it again.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { countryCode } from '../core/countries.ts';
import { netsOf, type Nets } from '../core/duties.ts';
import { isEuCountry, parseBuyerVat } from '../core/euVat.ts';
import { netShipping, NO_TAX, orderTax, taxJson, taxTermsFor, vatOnTop, type TaxJson } from '../core/orderTax.ts';
import { claimIpSlot } from '../core/placeOrder.ts';
import type { Indexer } from '../core/seal.ts';
import type { QuoteRate } from '../core/shipping.ts';
import { taxMode } from '../core/vat.ts';
import type { Settings } from '../types';
import { decideVat, VIES_PER_IP_HOUR, viesKey, type VatDecision } from './vies.ts';

export type QuotedTax = {
  /** The rates at what the buyer pays for them: without their VAT under reverse charge. */
  rates: QuoteRate[];
  shippingCents: number | null;
  /** VAT taken out of the listed prices of the goods, and VAT added on top of everything. */
  reliefCents: number;
  addedCents: number;
  tax: TaxJson | null;
  /** Why VAT is or is not charged to this business; the page words it (public/js/shop.js). Null: no number given. */
  business: { status: 'format' | VatDecision['why'] } | null;
  /** What each line costs the buyer, VAT included (core/deposits.ts). */
  linePaid: { slug: string; paidCents: number }[];
  /** Goods and shipping without VAT (core/duties.ts). */
  nets: Nets;
};

export async function quoteTax(
  db: D1Database, indexer: Indexer, s: Settings,
  input: {
    country: string; ip: string | null; vatId: unknown;
    lineCents: number[]; lineSlugs: string[]; lineBreaks: Record<string, number>; lineExtras?: Record<string, number>; discountCents: number;
    rates: QuoteRate[]; selected: number | null;
  },
  fetchImpl?: typeof fetch,
): Promise<QuotedTax> {
  const mode = taxMode(s), country = input.country.trim();
  const vatId = typeof input.vatId === 'string' ? input.vatId.slice(0, 40).trim() : '';
  const picked = input.rates.find((x) => x.id === input.selected) ?? null;
  let decision: VatDecision | null = null;
  let business: QuotedTax['business'] = null;
  if (vatId && country && s.tax_business) {
    if (isEuCountry(countryCode(country)) && !parseBuyerVat(vatId, country)) business = { status: 'format' };
    else {
      decision = await decideVat(db, indexer, s, { vatId, country, pickup: picked?.kind === 'pickup' }, {
        fetchImpl, claim: async () => (await claimIpSlot(db, await viesKey(indexer, input.ip), VIES_PER_IP_HOUR, Date.now())) !== null,
      });
      business = { status: decision.why };
    }
  }
  const terms = country ? await taxTermsFor(db, { mode, country, slugs: input.lineSlugs, reverse: decision?.reverse }) : NO_TAX;
  const lines = input.lineCents.map((cents, i) => ({ slug: input.lineSlugs[i], cents, breakCents: input.lineBreaks[input.lineSlugs[i]] ?? 0, extraCents: input.lineExtras?.[input.lineSlugs[i]] ?? 0 }));
  const net = (cents: number) => netShipping(terms, lines, input.discountCents, cents);
  const shippingCents = picked ? net(picked.priceCents) : null;
  const vat = orderTax(terms, lines, input.discountCents, shippingCents ?? 0);
  return {
    rates: input.rates.map((x) => ({ ...x, priceCents: net(x.priceCents) })), shippingCents, reliefCents: vat.reliefCents, addedCents: vatOnTop(terms, vat),
    tax: taxJson({ ...vat, added: mode === 'exclusive', reverse: terms.reverse }), business,
    linePaid: vat.lines, nets: netsOf(terms, vat),
  };
}

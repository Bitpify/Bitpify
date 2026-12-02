// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocateDiscount, formatRate, orderVat, orderVatAdded, orderVatForCountry, taxMode, taxRateFor, vatOf } from '../src/core/vat.ts';

test('vatOf: tax-inclusive extraction from a gross', () => {
  assert.equal(vatOf(11900, 1900), 1900); // €119.00 incl. 19% → €100.00 net + €19.00 VAT
  assert.equal(vatOf(1055, 550), 55); // 5.5%
  assert.equal(vatOf(10000, 700), 654); // €100.00 at 7%: net €93.46, VAT €6.54
  assert.equal(vatOf(0, 1900), 0);
  assert.equal(vatOf(11900, 0), 0);
});

test('vatOf: rounding is to the nearest net cent', () => {
  // 350 gross at 19%: net = round(350*10000/11900) = round(294.12) = 294 → vat 56.
  assert.equal(vatOf(350, 1900), 56);
  // 1 cent at 19%: net = round(0.84) = 1 → vat 0 (a gross below the rounding point holds no VAT).
  assert.equal(vatOf(1, 1900), 0);
});

test('allocateDiscount: proportional, exact, deterministic', () => {
  // €100.00 and €99.00, €5.50 off: shares 276.38 and 273.62 → floors 276+273,
  // and the larger remainder (the second line) takes the extra cent.
  assert.deepEqual(allocateDiscount([10000, 9900], 550), [276, 274]);
  // Same inputs always split identically.
  assert.deepEqual(allocateDiscount([10000, 9900], 550), [276, 274]);
  // The shares sum to the discount exactly.
  for (const [lines, d] of [[[10000, 9900], 550], [[333, 333, 334], 100], [[1, 1, 1, 1, 96], 50]] as Array<[number[], number]>) {
    const alloc = allocateDiscount(lines, d);
    assert.equal(alloc.reduce((a, b) => a + b, 0), Math.min(d, lines.reduce((a, b) => a + b, 0)));
    lines.forEach((c, i) => assert.ok(alloc[i] <= c, 'never more than the line'));
  }
});

test('allocateDiscount: caps at the subtotal and at the discount', () => {
  assert.deepEqual(allocateDiscount([100], 1000), [100]); // discount larger than goods
  assert.deepEqual(allocateDiscount([100], -5), [0]); // no discount
  assert.deepEqual(allocateDiscount([], 100), []);
});

test('orderVat: per-line rounding, discount allocated, shipping taxed', () => {
  // Two lines €100.00 + €50.00, €6.00 discount, €3.50 shipping, 19%:
  // allocations [400, 200] → bases 9600 and 4800 → nets round(8067.23)=8067,
  // round(4033.61)=4034 → VAT 1533 + 766; shipping net 294 → VAT 56. Total VAT 2355.
  const v = orderVat([10000, 5000], 600, 350, 1900);
  assert.equal(v.rateBps, 1900);
  assert.equal(v.vatCents, 1533 + 766 + 56);
  // vat + net = the gross exactly, always.
  assert.equal(v.vatCents + v.netCents, 10000 + 5000 - 600 + 350);
});

test('orderVat: zero rate and untaxed orders', () => {
  assert.deepEqual(orderVat([10000], 0, 0, 0), { rateBps: 0, vatCents: 0, netCents: 10000 });
  assert.deepEqual(orderVat([10000], 500, 0, 0), { rateBps: 0, vatCents: 0, netCents: 9500 });
  // A discount that covers everything leaves nothing to tax; the rate stays on
  // the order, so the receipt still says which country's tax applied.
  assert.deepEqual(orderVat([10000], 10000, 0, 1900), { rateBps: 1900, vatCents: 0, netCents: 0 });
});

test('taxRateFor: by name or code, aliases, missing', () => {
  const rates = [{ country: 'DE', rateBps: 1900 }, { country: 'PL', rateBps: 2300 }];
  assert.equal(taxRateFor(rates, 'Germany'), 1900);
  assert.equal(taxRateFor(rates, 'Poland'), 2300);
  assert.equal(taxRateFor(rates, 'de'), 1900);
  assert.equal(taxRateFor(rates, 'United States'), 0);
  assert.equal(taxRateFor(rates, null), 0);
  assert.equal(taxRateFor(rates, 'Narnia'), 0);
});

test('formatRate', () => {
  assert.equal(formatRate(1900), '19%');
  assert.equal(formatRate(550), '5.5%');
  assert.equal(formatRate(0), '0%');
});

test('orderVatAdded: pre-tax prices, per-line rounding, shipping taxed', () => {
  // €100.00 + €50.00 pre-tax, €6.00 discount, €3.50 shipping at 19%:
  // bases 9600 and 4800, shipping 350 → 1824 + 912 + 67 = 2803 added.
  const v = orderVatAdded([10000, 5000], 600, 350, 1900);
  assert.equal(v.rateBps, 1900);
  assert.equal(v.vatCents, 1824 + 912 + 67);
  assert.equal(v.netCents, 10000 + 5000 - 600 + 350); // the pre-tax base
  assert.deepEqual(orderVatAdded([10000], 10000, 0, 1900), { rateBps: 1900, vatCents: 0, netCents: 0 });
});

test('orderVatForCountry: the mode decides the math, off ignores the rates', () => {
  const rates = [{ country: 'DE', rateBps: 1900 }];
  const lines = [11900];
  const inc = orderVatForCountry(rates, 'inclusive', 'Germany', lines, 0, 0);
  assert.equal(inc.vatCents, 1900); // extracted from the gross
  const exc = orderVatForCountry(rates, 'exclusive', 'Germany', lines, 0, 0);
  assert.equal(exc.vatCents, Math.round((11900 * 1900) / 10_000)); // 2261 added on top
  assert.equal(exc.netCents, 11900);
  const off = orderVatForCountry(rates, 'off', 'Germany', lines, 0, 0);
  assert.equal(off.rateBps, 0);
  assert.equal(off.vatCents, 0);
  assert.equal(off.netCents, 11900);
});

test('taxMode: only known modes pass, anything else is off', () => {
  assert.equal(taxMode({ tax_mode: 'inclusive' }), 'inclusive');
  assert.equal(taxMode({ tax_mode: ' EXCLUSIVE ' }), 'exclusive');
  assert.equal(taxMode({ tax_mode: 'nonsense' }), 'off');
  assert.equal(taxMode({}), 'off');
  assert.equal(taxMode(null), 'off');
});

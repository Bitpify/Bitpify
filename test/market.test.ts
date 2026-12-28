// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import test from 'node:test';
import assert from 'node:assert/strict';
import { formatIn, inMarket, inMoney, isWhole, type MarketView, moneyOfLines, moneyOfOrder, orderMoney, pairsOf, parseSeenMarket, partShown, roundPrice, sameMarket, shownOf, storeOf, sumsShown, withMarket } from '../src/core/market.ts';
import { withCatalog } from '../src/core/catalogView.ts';
import { formatMoney, type Product } from '../src/core/catalog.ts';
import { money } from '../src/lib/util.ts';

const market = (x: Partial<MarketView> = {}): MarketView => ({ id: 1, currency: 'USD', rate: 1.0695, percent: 0, rounding: '', shown: new Map(), items: new Map(), ...x });
const product = (x: Partial<Product> = {}): Product => ({ slug: 'mug', name: 'Mug', priceCents: 4900, compareAtCents: null, priceSats: null, compareAtSats: null, minPriceCents: 4900, maxPriceCents: 4900, priceUnit: 'fiat', variants: [], options: [], ...x } as unknown as Product);

test('a price of its own reads back exactly, though the store cents would convert to another', () => {
  // 49.00 USD is 45.82 EUR, and 45.82 EUR converts to 49.00 or 49.01: only the pair says which.
  for (let own = 100; own < 30_000; own += 7) {
    const m = market({ items: new Map([['mug', own]]) });
    const [p] = withMarket(m, () => inMarket([product()]));
    assert.equal(p.priceCents, Math.round(own / 1.0695));
    assert.equal(shownOf(m, p.priceCents), own);
  }
});

test('a price without one is converted, changed by the percentage and tidied', () => {
  const m = market({ percent: 10, rounding: '99' });
  const [p] = withMarket(m, () => inMarket([product({ compareAtCents: 6000 })]));
  assert.equal(shownOf(m, p.priceCents), 5799); // 49.00 × 1.1 × 1.0695 = 57.65
  assert.equal(shownOf(m, p.compareAtCents!), 7099); // 70.59
  assert.equal(p.minPriceCents, p.priceCents);
});

test('gift cards, pay what you want and a company’s catalog keep their value; BTC prices move in sats', () => {
  const m = market({ percent: 50, items: new Map([['mug', 100]]) });
  for (const x of [{ giftCard: true }, { pwyw: { unit: 'fiat', min: 100, suggested: null, max: 9900 } }]) assert.equal(withMarket(m, () => inMarket([product(x as Partial<Product>)]))[0].priceCents, 4900);
  const view = { id: 1, title: '', slugs: null, percent: 0, minOrderCents: 0, allowDiscounts: false, items: new Map() };
  assert.equal(withCatalog(view, () => withMarket(m, () => inMarket([product()])))[0].priceCents, 4900);
  const [btc] = withMarket(m, () => inMarket([product({ priceUnit: 'btc', priceSats: 1000, priceCents: 90 })]));
  assert.deepEqual([btc.priceSats, btc.priceCents], [1500, 135]);
});

test('an own price hides the "was" price, which is about the normal price', () => {
  const [p] = withMarket(market({ items: new Map([['mug', 3000]]) }), () => inMarket([product({ compareAtCents: 6000 })]));
  assert.equal(p.compareAtCents, null);
});

test('variants have their own prices, and the range follows', () => {
  const v = (key: string, priceCents: number) => ({ key, priceCents, compareAtCents: null, priceSats: null, compareAtSats: null });
  const m = market({ items: new Map([['mug:l', 9900]]) });
  const [p] = withMarket(m, () => inMarket([product({ variants: [v('mug:s', 1000), v('mug:l', 2000)] as unknown as Product['variants'] })]));
  assert.equal(shownOf(m, p.minPriceCents), 1070);
  assert.equal(shownOf(m, p.maxPriceCents), 9900);
});

test('rounding: to the nearest such price, in both kinds of currency, never to nothing', () => {
  const at = (n: number, rule: Parameters<typeof roundPrice>[1], c = 'USD') => roundPrice(n, rule, c);
  assert.deepEqual([at(1049, 'whole'), at(1050, 'whole'), at(1048, '99'), at(1051, '99'), at(1045, '95'), at(1249, 'five'), at(1250, 'five'), at(1499, 'ten')], [1000, 1100, 999, 1099, 1095, 1000, 1500, 1000]);
  assert.deepEqual([at(123_456, '', 'JPY'), at(123_456, '99', 'JPY'), at(123_456, '95', 'JPY')], [123_500, 123_900, 123_500]);
  for (const rule of ['', 'whole', '99', '95', 'five', 'ten'] as const) for (const c of ['USD', 'JPY']) for (const n of [1, 30, 49]) assert.ok(at(n, rule, c) > 0, `${rule} ${c} ${n}`);
});

test('the parts of an order add up to its total as shown', () => {
  let odd = 0;
  for (let i = 0; i < 400; i++) {
    const m = market({ rate: 1.0695 });
    const a = 333 + i * 7, b = 1201 + i * 3;
    sumsShown(m, { lines: [{ unitCents: a, quantity: 3, extras: [{ unitCents: 155, units: 2 }] }, { unitCents: b, quantity: 1 }], discountCents: 217, reliefCents: 0, tipCents: 101, dutyCents: 57, shippingCents: 999, addedCents: 333 });
    const goods = a * 3 + 310 + b, total = goods - 217 + 101 + 57 + 999 + 333;
    const s = (n: number) => shownOf(m, n);
    assert.equal(s(a) * 3 + s(155) * 2, s(a * 3 + 310));
    assert.equal(s(goods), s(a * 3 + 310) + s(b));
    assert.equal(s(total), s(goods) - s(217) + s(101) + s(57) + s(999) + s(333));
    if (s(total) !== Math.round(total * 1.0695)) odd++;
    partShown(m, total, 1000);
    assert.equal(s(1000) + s(total - 1000), s(total));
  }
  assert.ok(odd > 50, 'the plain conversion of the total would often be a cent off');
});

test('an order keeps what its buyer saw, and only what the conversion would get wrong', () => {
  const m = market({ items: new Map([['mug', 4901]]) });
  const [p] = withMarket(m, () => inMarket([product()]));
  sumsShown(m, { lines: [{ unitCents: p.priceCents, quantity: 2 }], discountCents: 0, reliefCents: 0, tipCents: 0, dutyCents: 0, shippingCents: 500, addedCents: 0 });
  const kept = orderMoney(m), back = moneyOfOrder({ buyer_currency: kept.currency, buyer_rate: kept.rate, buyer_shown: kept.shown })!;
  assert.equal(shownOf(back, p.priceCents), 4901);
  assert.equal(shownOf(back, p.priceCents * 2 + 500), 9802 + shownOf(m, 500));
  assert.ok(pairsOf(m).length <= m.shown.size);
  assert.equal(moneyOfOrder({ buyer_currency: null, buyer_rate: null, buyer_shown: null }), null);
  assert.equal(shownOf(moneyOfOrder({ buyer_currency: 'USD', buyer_rate: 2, buyer_shown: 'broken' })!, 100), 200);
});

test('money() and formatMoney() read in the buyer’s currency only inside inMoney, and never when a currency is named', () => {
  const m = market({ rate: 2 });
  assert.equal(money(1000), '€10.00');
  assert.equal(inMoney(m, () => money(1000)), 'US$20.00');
  assert.equal(inMoney(m, () => money(1000, 'EUR')), '€10.00');
  assert.match(inMoney(m, () => formatMoney(1000)), /20\.00/);
  assert.equal(inMoney(m, () => inMoney(null, () => money(1000))), '€10.00');
  assert.equal(formatIn({ currency: 'JPY', rate: 173.21, shown: new Map() }, 1000, 'en-US'), '¥1,732');
  assert.ok(isWhole('JPY') && !isWhole('USD'));
  assert.equal(shownOf(m, -1000), -2000);
});

test('a typed amount goes back to store cents, and stays inside the limits it was shown', () => {
  const m = market({ rate: 1.0695 });
  assert.equal(storeOf(m, shownOf(m, 500), 500, 9900), 500);
  assert.equal(storeOf(m, shownOf(m, 9900), 500, 9900), 9900);
  assert.equal(storeOf(m, 2000), 1870);
});

test('the market a page showed: the same, another rate, none, or nonsense', () => {
  const m = market();
  assert.ok(sameMarket(parseSeenMarket({ id: 1, rate: 1.0695, currency: 'USD' }) as never, m));
  assert.ok(!sameMarket({ id: 1, rate: 1.07, currency: 'USD' }, m));
  assert.ok(!sameMarket(null, m) && !sameMarket({ id: 1, rate: 1, currency: 'USD' }, null) && sameMarket(null, null));
  assert.equal(parseSeenMarket(undefined), undefined);
  assert.equal(parseSeenMarket(null), null);
  for (const x of ['x', 5, {}, { id: 'a', rate: 1, currency: 'USD' }, { id: 1, rate: 0, currency: 'USD' }, { id: 1, rate: 1, currency: 'usd' }]) assert.equal(parseSeenMarket(x), 'bad');
});

test('an order that was changed still adds up for its buyer', () => {
  const stored = { buyer_currency: 'USD', buyer_rate: 1.0695, buyer_shown: '[[4683,5009]]' };
  for (let ship = 0; ship < 300; ship += 7) {
    const o = { ...stored, discount_cents: 211, tip_cents: 97, duty_cents: 333, shipping_cents: ship, deposit_cents: 1501, tender_cents: 250 };
    const v = moneyOfLines(o, [{ unit_price_cents: 4683, quantity: 3 }, { unit_price_cents: 1207, quantity: 2, addons: [{ units: 2, unitCents: 155 }] }])!, s = (n: number) => shownOf(v, n);
    const goods = 4683 * 3 + 1207 * 2 + 310, total = goods - 211 + 97 + 333 + ship;
    assert.equal(s(4683 * 3), 15_027);
    assert.equal(s(goods), 15_027 + s(1207) * 2 + s(155) * 2);
    assert.equal(s(total), s(goods) - s(211) + s(97) + s(333) + s(ship));
    assert.equal(s(1501) + s(total - 1501), s(total));
    assert.equal(s(250) + s(1501 - 250), s(1501));
  }
  assert.equal(moneyOfLines({ buyer_currency: null }, []), null);
});

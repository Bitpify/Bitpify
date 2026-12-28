// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Markets: prices, and the currency they show in, by country (migrations/0088, lib/markets.ts).
 *
 * Every amount in the shop is worked out, stored, invoiced and reported in the store currency. A market does two things
 * on top, each set for a piece of work and never passed around:
 *
 * - withMarket: the product loaders (core/catalog.ts) return the market's prices, still in the store currency. Pages, the
 *   cart, checkout and the order use the same loaders, so they agree.
 * - inMoney: money() and formatMoney() show store amounts in the buyer's currency. It is set only around what a buyer
 *   reads (a page, an email), never around work that writes a timeline or alerts the owner.
 *
 * A price of $49.00 is 45.82 in a euro shop, and converting that back can give $49.01. So the amounts a market prices in
 * its own currency are remembered as pairs (`shown`), and so are sums of them. A pair always wins over the conversion.
 * An order keeps its rate and its pairs, and reads the same for good.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Product } from './catalog.ts';
import { currentCatalog } from './catalogView.ts';

/** How store amounts read in a currency. Amounts in it are hundredths, also where it has no smaller coins. */
export type MoneyView = { currency: string; /** Units of it for 1 of the store currency. */ rate: number; /** Store cents → hundredths, as shown. */ shown: Map<number, number> };
export type Rounding = '' | 'whole' | '99' | '95' | 'five' | 'ten';
export const ROUNDINGS: readonly Rounding[] = ['', 'whole', '99', '95', 'five', 'ten'];
export type MarketView = MoneyView & { id: number; percent: number; rounding: Rounding; /** Own prices, in hundredths of `currency`. */ items: ReadonlyMap<string, number> };

/** Prices in these have no decimals in daily use. */
const WHOLE = new Set(['BIF', 'CLP', 'COP', 'CRC', 'DJF', 'GNF', 'HUF', 'IDR', 'ISK', 'JPY', 'KMF', 'KRW', 'KZT', 'NGN', 'PYG', 'RWF', 'UAH', 'UGX', 'UZS', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
export const isWhole = (currency: string) => WHOLE.has(currency);

const prices = new AsyncLocalStorage<MarketView | null>();
const reading = new AsyncLocalStorage<MoneyView | null>();
/** Runs `fn` with the prices of this market; null: the shop's own. */
export const withMarket = <T>(m: MarketView | null, fn: () => T): T => prices.run(m, fn);
export const currentMarket = (): MarketView | null => prices.getStore() ?? null;
/** Runs `fn` with amounts shown in this currency; null: the store currency. */
export const inMoney = <T>(v: MoneyView | null, fn: () => T): T => reading.run(v, fn);
export const currentMoney = (): MoneyView | null => reading.getStore() ?? null;

const tidy = (hundredths: number, currency: string) => (isWhole(currency) ? Math.round(hundredths / 100) * 100 : Math.round(hundredths));
/** A store amount as it reads in `v`. */
export function shownOf(v: MoneyView, cents: number): number {
  if (cents < 0) return -shownOf(v, -cents);
  return v.shown.get(cents) ?? tidy(cents * v.rate, v.currency);
}
/** An amount a buyer typed in their currency, in store cents. Stays inside `lo`..`hi` when it reads the same as one of them. */
export function storeOf(v: MoneyView, hundredths: number, lo?: number, hi?: number): number {
  for (const edge of [lo, hi]) if (edge !== undefined && shownOf(v, edge) === hundredths) return edge;
  return Math.round(hundredths / v.rate);
}
/** The pairs the plain conversion would get wrong: all that has to be kept or sent. */
export const pairsOf = (v: MoneyView): [number, number][] => [...v.shown].filter(([c, s]) => tidy(c * v.rate, v.currency) !== s);

export function formatIn(v: MoneyView, cents: number, locale: string): string {
  const digits = isWhole(v.currency) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {};
  return new Intl.NumberFormat(locale, { style: 'currency', currency: v.currency, ...digits }).format(shownOf(v, cents) / 100);
}

/** Tidies a price: up or down to the nearest such price, never to nothing. */
export function roundPrice(hundredths: number, rule: Rounding, currency: string): number {
  const near = (step: number, less = 0) => Math.max(step - less, Math.round((hundredths + less) / step) * step - less);
  switch (rule) {
    case 'whole': return near(100);
    case '99': return isWhole(currency) ? near(1000, 100) : near(100, 1);
    case '95': return isWhole(currency) ? near(1000, 500) : near(100, 5);
    case 'five': return near(500);
    case 'ten': return near(1000);
    default: return Math.max(isWhole(currency) ? 100 : 1, tidy(hundredths, currency));
  }
}

/**
 * The products at this market's prices. After BTC prices are converted, so every price has a value in the store currency.
 * - An item with a price of its own costs that. Every other price moves by the market's percentage and is tidied.
 * - A product priced in BTC moves by the percentage, in sats, and its value is only converted.
 * - Gift cards and pay what you want keep their value, and a company with a catalog keeps the catalog's prices: for these
 *   the market only changes the currency they show in.
 */
export function inMarket(products: Product[]): Product[] {
  const m = currentMarket();
  if (!m) return products;
  const catalog = currentCatalog(), fixed = !!catalog;
  const more = (n: number) => Math.round((n * (100 + m.percent)) / 100);
  const keep = (hundredths: number) => { const cents = Math.max(1, Math.round(hundredths / m.rate)); m.shown.set(cents, hundredths); return cents; };
  for (const p of products) {
    if (fixed || p.giftCard || p.pwyw) continue;
    const btc = p.priceUnit === 'btc';
    const set = (x: { priceCents: number; priceSats: number | null; compareAtCents: number | null; compareAtSats: number | null }, key: string) => {
      if (btc) {
        if (!m.percent) return;
        if (x.priceSats !== null) x.priceSats = Math.max(1, more(x.priceSats));
        if (x.compareAtSats !== null) x.compareAtSats = more(x.compareAtSats);
        x.priceCents = more(x.priceCents);
        if (x.compareAtCents !== null) x.compareAtCents = more(x.compareAtCents);
        return;
      }
      const own = m.items.get(key);
      if (own !== undefined) {
        x.priceCents = keep(own);
        // "Was" is about the normal price; next to a price set for this market it would claim a saving nobody made.
        x.compareAtCents = null;
        return;
      }
      const local = (cents: number) => keep(roundPrice(more(cents) * m.rate, m.rounding, m.currency));
      x.priceCents = local(x.priceCents);
      if (x.compareAtCents !== null) x.compareAtCents = local(x.compareAtCents);
    };
    set(p, p.slug);
    for (const v of p.variants) set(v, v.key);
    const all = p.variants.length ? p.variants.map((v) => v.priceCents) : [p.priceCents];
    p.minPriceCents = Math.min(...all);
    p.maxPriceCents = Math.max(...all);
  }
  return products;
}

export type Basket = {
  /** One entry per item: what one costs, how many, and what was added to how many of them (core/addons.ts). */
  lines: readonly { unitCents: number; quantity: number; extras?: readonly { unitCents: number; units: number }[] }[];
  discountCents: number; reliefCents: number; tipCents: number; /** Import duties and taxes collected at checkout (core/duties.ts). */ dutyCents: number; shippingCents: number;
  /** VAT and other charges on top of the prices. */
  addedCents: number;
};
/**
 * Remembers how the sums of an order read: each line is its shown price times the quantity, and each total the sum of
 * what stands above it. The same for the cart, checkout and the order, so the buyer's receipt adds up.
 */
export function sumsShown(v: MoneyView, b: Basket): void {
  const s = (n: number) => shownOf(v, n);
  let goods = 0, goodsCents = 0;
  for (const l of b.lines) {
    const line = s(l.unitCents) * l.quantity, cents = l.unitCents * l.quantity;
    const extras = l.extras ?? [], extra = extras.reduce((n, x) => n + s(x.unitCents) * x.units, 0), extraCents = extras.reduce((n, x) => n + x.unitCents * x.units, 0);
    v.shown.set(cents, line);
    if (extraCents) { v.shown.set(extraCents, extra); v.shown.set(cents + extraCents, line + extra); }
    goods += line + extra; goodsCents += cents + extraCents;
  }
  v.shown.set(goodsCents, goods);
  const after = goodsCents - b.discountCents, afterShown = goods - s(b.discountCents);
  v.shown.set(after, afterShown);
  const total = after - b.reliefCents + b.tipCents + b.dutyCents, totalShown = afterShown - s(b.reliefCents) + s(b.tipCents) + s(b.dutyCents);
  v.shown.set(total, totalShown);
  v.shown.set(total + b.shippingCents, totalShown + s(b.shippingCents));
  v.shown.set(total + b.shippingCents + b.addedCents, totalShown + s(b.shippingCents) + s(b.addedCents));
}
/** `v` with only the prices of these lines remembered: what an order keeps, however many variants its products have. */
export const forLines = (v: MoneyView, lines: Basket['lines']): MoneyView =>
  ({ currency: v.currency, rate: v.rate, shown: new Map(lines.flatMap((l) => [l.unitCents, ...(l.extras ?? []).map((x) => x.unitCents)]).map((c) => [c, shownOf(v, c)])) });
/** Two parts of an amount add up to it as shown too: a deposit and the rest, a balance and what is left to pay. */
export function partShown(v: MoneyView, wholeCents: number, partCents: number): void {
  if (partCents > 0 && partCents < wholeCents) v.shown.set(wholeCents - partCents, shownOf(v, wholeCents) - shownOf(v, partCents));
}

/** What the browser needs to show amounts the same way (public/js/shop.js). */
export type MoneyJson = { currency: string; rate: number; whole: boolean; shown: [number, number][] };
export const moneyJson = (v: MoneyView): MoneyJson => ({ currency: v.currency, rate: v.rate, whole: isWhole(v.currency), shown: pairsOf(v) });
export type MarketJson = MoneyJson & { id: number };
export const marketJson = (m: MarketView): MarketJson => ({ id: m.id, ...moneyJson(m) });
/** The market a page showed its prices in, as it sends it back. */
export type SeenMarket = { id: number; rate: number; currency: string } | null;
export const sameMarket = (seen: SeenMarket, now: MarketView | null) => (seen && now ? seen.id === now.id && seen.rate === now.rate && seen.currency === now.currency : !seen && !now);
/** undefined: the page said nothing about it. 'bad': not something a page of this shop sends. */
export function parseSeenMarket(x: unknown): SeenMarket | undefined | 'bad' {
  if (x === undefined) return undefined;
  if (x === null) return null;
  const { id, rate, currency } = x as Record<string, unknown>;
  return Number.isSafeInteger(id) && typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? { id: id as number, rate, currency } : 'bad';
}

/** What an order keeps of it; null in the store currency. */
export type OrderMoney = { currency: string; rate: number; shown: string };
export const orderMoney = (v: MoneyView): OrderMoney => ({ currency: v.currency, rate: v.rate, shown: JSON.stringify(pairsOf(v)) });
/** How an order's amounts read to its buyer; null: in the store currency. */
export function moneyOfOrder(o: { buyer_currency?: string | null; buyer_rate?: number | null; buyer_shown?: string | null }): MoneyView | null {
  if (!o.buyer_currency || !o.buyer_rate) return null;
  let pairs: [number, number][] = [];
  try { pairs = JSON.parse(o.buyer_shown || '[]'); } catch { /* the conversion is close enough */ }
  return { currency: o.buyer_currency, rate: o.buyer_rate, shown: new Map(pairs) };
}

type MoneyOrder = NonNullable<Parameters<typeof moneyOfOrder>[0]> & {
  discount_cents?: number | null; vat_relief_cents?: number | null; tip_cents?: number | null; duty_cents?: number | null; vat_mode?: string | null; vat_cents?: number | null;
  shipping_cents?: number | null; shipping_quote_cents?: number | null; deposit_cents?: number | null; tender_cents?: number | null; owed_less_cents?: number | null;
};
/**
 * The same with the order's sums worked out from its lines as they are now: an order that was changed, or invoiced with
 * another shipping price, still adds up for its buyer.
 */
export function moneyOfLines(o: MoneyOrder, lines: readonly { unit_price_cents: number; quantity: number; addons?: readonly { units: number; unitCents: number }[] | null }[]): MoneyView | null {
  const v = moneyOfOrder(o);
  if (!v) return null;
  const shippingCents = o.shipping_cents ?? o.shipping_quote_cents ?? 0, addedCents = o.vat_mode === 'exclusive' ? o.vat_cents ?? 0 : 0;
  const cost = { discountCents: o.discount_cents ?? 0, reliefCents: o.vat_relief_cents ?? 0, tipCents: o.tip_cents ?? 0, dutyCents: o.duty_cents ?? 0, shippingCents, addedCents };
  sumsShown(v, { lines: lines.map((l) => ({ unitCents: l.unit_price_cents, quantity: l.quantity, extras: l.addons ?? [] })), ...cost });
  const whole = lines.reduce((n, l) => n + l.unit_price_cents * l.quantity + (l.addons ?? []).reduce((m, a) => m + a.units * a.unitCents, 0), 0)
    - cost.discountCents - cost.reliefCents + cost.tipCents + cost.dutyCents + shippingCents + addedCents;
  if (o.deposit_cents != null) partShown(v, whole, o.deposit_cents);
  if (o.owed_less_cents) partShown(v, whole, o.owed_less_cents);
  partShown(v, o.deposit_cents ?? whole, o.tender_cents ?? 0);
  return v;
}

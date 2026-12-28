// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * How many of an item a buyer can order: from `min` up, in multiples of `step` (the case size), up to `max`.
 *
 * A rule counts one item, a product or one of its variants, over all its cart lines (the same item with other add-ons
 * is another line). It binds buyers: the product page, the cart, checkout and "Buy again". Staff orders and the
 * counter may sell any number.
 */
import { LIMITS } from './orderLimits.ts';

/** The most of one item an order can hold, whatever the rules say. */
export const MAX_ORDER_QTY = 10_000;
/** The same for items that get a code for each one sold (gift cards, license keys). */
export const MAX_CODED_QTY = 200;
/** Subscriptions (migrations/0044). */
export const MAX_PLAN_QTY = 1000;

export type QuantityRule = { min: number; step: number; max: number };
/** As set on a product. `maxQty` null: the shop's own limit. */
export type QuantitySetting = { minQty: number; qtyStep: number; maxQty: number | null };
type Coded = { giftCard?: boolean; licenseKeys?: boolean };

export const NO_RULE: QuantitySetting = { minQty: 1, qtyStep: 1, maxQty: null };
export const hasQuantityRule = (p: QuantitySetting) => p.minQty > 1 || p.qtyStep > 1 || p.maxQty !== null;
export const mostOf = (p: Coded) => (p.giftCard || p.licenseKeys ? MAX_CODED_QTY : MAX_ORDER_QTY);

/** What buyers are held to. Every number is a multiple of `step`, and at least one quantity can always be ordered. */
export function quantityRule(p: QuantitySetting & Coded): QuantityRule {
  const most = mostOf(p), step = Math.min(most, Math.max(1, p.qtyStep));
  // License keys turned on after a large minimum was set: what an order can hold is the most it can ask for.
  const min = Math.min(Math.floor(most / step), Math.ceil(Math.max(1, p.minQty) / step)) * step;
  const top = Math.min(most, p.maxQty ?? LIMITS.maxPerPiece);
  // A shop limit below the smallest order (lowered later, say) does not make the item impossible to buy.
  return { min, step, max: Math.max(min, Math.floor(top / step) * step) };
}

export const fitsRule = (r: QuantityRule, qty: number) => Number.isInteger(qty) && qty >= r.min && qty <= r.max && qty % r.step === 0;

/** Stock as the shop shows it: fewer than the smallest order is none a buyer can get. */
export const buyableStock = (p: Partial<QuantitySetting> & Coded, stock: number | null) =>
  stock !== null && stock < quantityRule({ ...NO_RULE, ...p }).min ? Math.min(0, stock) : stock;

/** The nearest quantity from `qty` up that can be ordered, or 0 when `left` (stock; null: no limit) is under the smallest order. */
export function fitQuantity(r: QuantityRule, qty: number, left: number | null = null): number {
  const top = left === null ? r.max : Math.min(r.max, Math.floor(left / r.step) * r.step);
  if (top < r.min) return 0;
  return Math.min(top, Math.max(r.min, Math.ceil(qty / r.step) * r.step));
}

/** Why a quantity is refused, in English (the shop's pages word it in the buyer's language from the rule itself). */
export function quantityError(r: QuantityRule, qty: number): string {
  if (qty > r.max) return `You can order at most ${r.max} of this item.`;
  if (qty % r.step) return `This item is sold in cases of ${r.step}.${qty < r.min ? ` The smallest order is ${r.min}.` : ''}`;
  return `The smallest order of this item is ${r.min}.`;
}

/** A setting in short, for the activity log. */
export const quantityText = (p: QuantitySetting) => `min ${p.minQty}, case ${p.qtyStep}, max ${p.maxQty ?? 'shop limit'}`;

/** What is wrong with a setting staff typed, or null. */
export function settingError(s: QuantitySetting, p: Coded): string | null {
  const most = mostOf(p);
  const whole = (n: number) => Number.isInteger(n) && n >= 1 && n <= most;
  const range = `a whole number from 1 to ${most}`;
  if (!whole(s.minQty)) return `The minimum quantity is ${range}, or empty.`;
  if (!whole(s.qtyStep)) return `The case size is ${range}, or empty.`;
  if (s.maxQty !== null && !whole(s.maxQty)) return `The maximum quantity is ${range}, or empty.`;
  if (s.minQty > 1 && s.minQty % s.qtyStep) return `The minimum quantity must be a multiple of the case size (${s.qtyStep}).`;
  if (s.maxQty !== null && s.maxQty % s.qtyStep) return `The maximum quantity must be a multiple of the case size (${s.qtyStep}).`;
  if (s.maxQty !== null && s.maxQty < Math.max(s.minQty, s.qtyStep)) return 'The maximum quantity is below the smallest order.';
  return null;
}

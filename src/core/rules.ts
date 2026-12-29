// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Rules that run by themselves: "when an order is paid, and it comes from Germany, tag it". The parts that need no
 * database; lib/rules.ts does the work.
 *
 * A rule only looks and notes: it emails staff, or tags. It never holds, cancels, refunds or hides anything.
 */
import { countryName } from './countries.ts';
import { parseOrderTags } from './orderTags.ts';

export const RULE_EVENTS = {
  'order.created': 'An order is placed',
  'order.paid': 'An order is paid',
  'order.shipped': 'An order is shipped or handed over',
  'order.cancelled': 'An order is cancelled',
  'order.expired': 'An unpaid order expires',
  'order.refunded': 'A refund is made',
  'return.requested': 'A buyer asks for a return or an exchange',
  'payment_issue.opened': 'A payment needs someone',
  'stock.low': 'An item runs low',
} as const;
export type RuleEvent = keyof typeof RULE_EVENTS;
export const isRuleEvent = (v: unknown): v is RuleEvent => typeof v === 'string' && Object.hasOwn(RULE_EVENTS, v);
export const ORDER_EVENTS = (Object.keys(RULE_EVENTS) as RuleEvent[]).filter((e) => e !== 'stock.low');

export const DELIVERIES = { ship: 'Shipped to an address', local: 'Local delivery', pickup: 'Pickup', locker: 'Locker or parcel shop', counter: 'Sold at the counter' } as const;
export type Delivery = keyof typeof DELIVERIES;

/** Every one that is set has to hold. */
export type RuleIf = {
  /** Cents, on what the order comes to, shipping included. */
  min?: number; max?: number;
  countries?: string[];
  /** Product handles: the order has one of them, or the item is one of them. */
  products?: string[];
  /** Paid orders of the same buyer: none before this one, or at least one. */
  buyer?: 'first' | 'returning';
  /** Paid orders of the buyer, this one included once it is paid. */
  orders?: number;
  /** What the buyer paid in all, in cents, this order included once it is paid. */
  spent?: number;
  company?: 'yes' | 'no';
  delivery?: Delivery[];
  /** A discount code used on the order. */
  code?: string;
};
export type RuleThen = {
  /** The addresses that get the shop's alerts (Settings → Notifications). */
  owner?: boolean;
  /** Staff accounts, by id. */
  staff?: string[];
  /** Added to the email. */
  note?: string;
  orderTags?: string[];
  customerTags?: string[];
};
export type Rule = { id: number; name: string; event: RuleEvent; if: RuleIf; then: RuleThen; stockAt: number | null; enabled: boolean; runs: number; lastRunAt: number | null; lastError: string };

export const RULE_LIMITS = { rules: 50, products: 100, staff: 20, note: 500, stockAt: 100_000 } as const;

export type OrderFacts = {
  totalCents: number; country: string | null; products: ReadonlySet<string>; company: boolean; delivery: Delivery; codes: readonly string[];
  /** Null: the buyer can't be told apart (no email, or erased). */
  buyer: { before: number; orders: number; spentCents: number } | null;
};

export function matches(x: RuleIf, o: OrderFacts): boolean {
  const buyer = x.buyer !== undefined || x.orders !== undefined || x.spent !== undefined;
  if (buyer && !o.buyer) return false;
  return (x.min === undefined || o.totalCents >= x.min)
    && (x.max === undefined || o.totalCents <= x.max)
    && (!x.countries?.length || (o.country !== null && x.countries.includes(o.country)))
    && (!x.products?.length || x.products.some((p) => o.products.has(p)))
    && (x.buyer === undefined || (x.buyer === 'first' ? o.buyer!.before === 0 : o.buyer!.before > 0))
    && (x.orders === undefined || o.buyer!.orders >= x.orders)
    && (x.spent === undefined || o.buyer!.spentCents >= x.spent)
    && (x.company === undefined || o.company === (x.company === 'yes'))
    && (!x.delivery?.length || x.delivery.includes(o.delivery))
    && (x.code === undefined || o.codes.some((c) => c.toUpperCase() === x.code!.toUpperCase()));
}

/** Tags of a customer, "collector, vip" as staff type them, with these added. Null when nothing changes or they no longer fit. */
export function withTags(tags: string, add: readonly string[], max = 200): string | null {
  const have = tags.split(',').map((x) => x.trim()).filter(Boolean), seen = new Set(have.map((x) => x.toLowerCase()));
  const fresh = add.filter((x) => !seen.has(x.toLowerCase()));
  const next = [...have, ...fresh].join(', ');
  return fresh.length && next.length <= max ? next : null;
}

const list = (l: readonly string[], or = 'or') => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} ${or} ${l[l.length - 1]}`);

/** The rule in one sentence, for the list and the page. */
export function ruleText(r: Pick<Rule, 'event' | 'if' | 'then' | 'stockAt'>, o: { money: (cents: number) => string; product: (slug: string) => string; staff: (id: string) => string | null }): { when: string; conditions: string[]; actions: string[] } {
  const x = r.if, some = (l: string[], n = 3) => list([...l.slice(0, n), ...(l.length > n ? [`${l.length - n} more`] : [])]);
  const to = [...(r.then.owner ? ['the shop’s alert addresses'] : []), ...(r.then.staff ?? []).map(o.staff).filter((s): s is string => !!s)];
  return {
    when: r.event === 'stock.low' ? `An item falls to ${r.stockAt} or fewer` : RULE_EVENTS[r.event],
    conditions: [
      ...(x.min !== undefined ? [`the total is at least ${o.money(x.min)}`] : []),
      ...(x.max !== undefined ? [`the total is at most ${o.money(x.max)}`] : []),
      ...(x.countries?.length ? [`the buyer is in ${some(x.countries.map((c) => countryName(c)))}`] : []),
      ...(x.products?.length ? [r.event === 'stock.low' ? `it is ${some(x.products.map(o.product))}` : `it has ${some(x.products.map(o.product))}`] : []),
      ...(x.buyer ? [x.buyer === 'first' ? 'it is the buyer’s first order' : 'the buyer paid for an order before'] : []),
      ...(x.orders !== undefined ? [`the buyer has ${x.orders} or more paid orders`] : []),
      ...(x.spent !== undefined ? [`the buyer paid ${o.money(x.spent)} or more in all`] : []),
      ...(x.company ? [x.company === 'yes' ? 'it is for a company account' : 'it is not for a company account'] : []),
      ...(x.delivery?.length ? [`the delivery is ${list(x.delivery.map((d) => DELIVERIES[d].toLowerCase()))}`] : []),
      ...(x.code ? [`the code ${x.code} was used`] : []),
    ],
    actions: [
      ...(to.length ? [`email ${list(to, 'and')}`] : []),
      ...(r.then.orderTags?.length ? [`tag the order ${list(r.then.orderTags, 'and')}`] : []),
      ...(r.then.customerTags?.length ? [`tag the customer ${list(r.then.customerTags, 'and')}`] : []),
    ],
  };
}

export type RuleDraft = { name: string; event: RuleEvent; if: RuleIf; then: RuleThen; stockAt: number | null };

/** What the form sent, checked. `money` reads an amount in the shop's currency. */
export function parseRule(f: {
  name: string; event: string; stockAt: string; min: string; max: string; countries: string[]; products: string[]; buyer: string; orders: string; spent: string; company: string; delivery: string[]; code: string;
  owner: boolean; staff: string[]; note: string; orderTags: string; customerTags: string;
}, known: { money: (v: string) => number | null; countries: ReadonlySet<string>; products: ReadonlySet<string>; staff: ReadonlySet<string> }): { ok: true; rule: RuleDraft } | { ok: false; error: string; field?: string } {
  const bad = (error: string, field?: string) => ({ ok: false as const, error, field });
  const name = f.name.replace(/\s+/g, ' ').trim();
  if (!name || name.length > 80) return bad('Give the rule a name (up to 80 characters).', 'name');
  if (!isRuleEvent(f.event)) return bad('Pick what starts the rule.', 'event');
  const stock = f.event === 'stock.low', x: RuleIf = {}, then: RuleThen = {};
  const products = [...new Set(f.products)].filter((p) => known.products.has(p));
  if (products.length > RULE_LIMITS.products) return bad(`A rule can name up to ${RULE_LIMITS.products} products.`, 'products');
  if (products.length) x.products = products;
  let stockAt: number | null = null;
  if (stock) {
    if (!/^\d{1,6}$/.test(f.stockAt.trim()) || Number(f.stockAt) > RULE_LIMITS.stockAt) return bad('Enter how many are left when the rule starts, such as 5. 0 is sold out.', 'stock_at');
    stockAt = Number(f.stockAt);
  } else {
    for (const [k, v, label] of [['min', f.min, 'the smallest total'], ['max', f.max, 'the largest total'], ['spent', f.spent, 'what the buyer paid in all']] as const) {
      if (!v.trim()) continue;
      const cents = known.money(v);
      if (cents === null || cents < 1) return bad(`Enter ${label} as an amount, such as 250.`, k);
      x[k] = cents;
    }
    if (x.min !== undefined && x.max !== undefined && x.min > x.max) return bad('The smallest total is above the largest.', 'min');
    const countries = [...new Set(f.countries)].filter((c) => known.countries.has(c));
    if (countries.length) x.countries = countries;
    if (f.buyer === 'first' || f.buyer === 'returning') x.buyer = f.buyer;
    if (f.orders.trim()) {
      if (!/^\d{1,4}$/.test(f.orders.trim()) || Number(f.orders) < 1) return bad('Paid orders is a whole number, 1 or more.', 'orders');
      x.orders = Number(f.orders);
    }
    if (f.company === 'yes' || f.company === 'no') x.company = f.company;
    const delivery = (Object.keys(DELIVERIES) as Delivery[]).filter((d) => f.delivery.includes(d));
    if (delivery.length && delivery.length < Object.keys(DELIVERIES).length) x.delivery = delivery;
    if (f.code.trim()) {
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(f.code.trim())) return bad('A discount code has letters, digits, - and _ only.', 'code');
      x.code = f.code.trim().toUpperCase();
    }
    const orderTags = parseOrderTags(f.orderTags), customerTags = parseOrderTags(f.customerTags);
    if (orderTags.length) then.orderTags = orderTags;
    if (customerTags.length) then.customerTags = customerTags;
  }
  if (f.owner) then.owner = true;
  const staff = [...new Set(f.staff)].filter((s) => known.staff.has(s)).slice(0, RULE_LIMITS.staff);
  if (staff.length) then.staff = staff;
  const note = f.note.replace(/\r\n?/g, '\n').trim();
  if (note.length > RULE_LIMITS.note) return bad(`The text for the email is up to ${RULE_LIMITS.note} characters.`, 'note');
  if (note && (then.owner || then.staff)) then.note = note;
  if (!then.owner && !then.staff && !then.orderTags && !then.customerTags) return bad(stock ? 'Pick who gets the email.' : 'Pick at least one thing the rule does.');
  return { ok: true, rule: { name, event: f.event, if: x, then, stockAt } };
}

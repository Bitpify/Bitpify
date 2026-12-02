// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Discounts (migrations/0010_discounts.sql), Shopify's four kinds:
 *
 * - order: a percent or fixed amount off the whole order
 * - products: a percent off, or a fixed amount off once, for some products
 * - bxgy: buy X items, get Y items at a percent off (100 = free)
 * - shipping: free shipping (the quote on the invoice becomes 0)
 *
 * One order gets at most one amount discount (the code, or the best
 * automatic one, whichever saves more) and, on top, free shipping.
 * Everything is computed on the server from the products table; the
 * browser only ever sends a code.
 */
import { formatMoney, splitKey, type Product } from './catalog.ts';
import { collectionProducts, loadCollections } from './collections.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;

export type DiscountType = 'order' | 'products' | 'bxgy' | 'shipping';
export type Target = { kind: 'all' | 'collections' | 'products'; ids: string[] };
export type Discount = {
  id: number;
  method: 'code' | 'automatic';
  code: string | null;
  title: string;
  type: DiscountType;
  valueKind: 'percent' | 'fixed';
  /** Percent 1–100, or cents. */
  value: number;
  targets: Target;
  buyTargets: Target;
  buyQty: number;
  getQty: number;
  maxUsesPerOrder: number | null;
  minKind: 'none' | 'amount' | 'quantity';
  minValue: number;
  usageLimit: number | null;
  oncePerCustomer: boolean;
  startsAt: number;
  endsAt: number | null;
  active: boolean;
};

export type CartLine = { key: string; slug: string; quantity: number; unitCents: number; collections: string[] };
export type Applied = { discount: Discount; amountCents: number; freeShipping: boolean };
export type Usage = { total: number; byEmail: boolean };

export const CODE_RE = /^[A-Z0-9_-]{3,40}$/;
export const normalizeCode = (v: unknown) => (typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, '') : '');

const parseTarget = (text: string): Target => {
  try {
    const t = JSON.parse(text);
    const kind = ['all', 'collections', 'products'].includes(t?.kind) ? t.kind : 'all';
    const ids = Array.isArray(t?.ids) ? t.ids.filter((x: unknown): x is string => typeof x === 'string').slice(0, 100) : [];
    return { kind, ids: kind === 'all' ? [] : ids };
  } catch { return { kind: 'all', ids: [] }; }
};

export function rowToDiscount(r: any): Discount {
  return {
    id: r.id, method: r.method, code: r.code, title: r.title, type: r.type, valueKind: r.value_kind, value: r.value,
    targets: parseTarget(r.targets), buyTargets: parseTarget(r.buy_targets), buyQty: r.buy_qty, getQty: r.get_qty,
    maxUsesPerOrder: r.max_uses_per_order, minKind: r.min_kind, minValue: r.min_value, usageLimit: r.usage_limit,
    oncePerCustomer: !!r.once_per_customer, startsAt: r.starts_at, endsAt: r.ends_at, active: !!r.active,
  };
}

export type Status = 'active' | 'scheduled' | 'expired' | 'disabled';
export const discountStatus = (d: Pick<Discount, 'active' | 'startsAt' | 'endsAt'>, now = Date.now()): Status =>
  !d.active ? 'disabled' : now < d.startsAt ? 'scheduled' : d.endsAt !== null && now >= d.endsAt ? 'expired' : 'active';

const inTarget = (line: CartLine, t: Target) =>
  t.kind === 'all' || (t.kind === 'products' ? t.ids.includes(line.slug) : line.collections.some((h) => t.ids.includes(h)));

/** A one-line summary for lists: "20% off the order", "Buy 2, get 1 free". */
export function describe(d: Discount): string {
  const amount = d.valueKind === 'percent' ? `${d.value}% off` : `${formatMoney(d.value)} off`;
  if (d.type === 'order') return `${amount} the order`;
  if (d.type === 'products') return `${amount} ${d.targets.kind === 'all' ? 'every product' : 'selected products'}`;
  if (d.type === 'shipping') return 'Free shipping';
  return `Buy ${d.buyQty}, get ${d.getQty} ${d.value >= 100 ? 'free' : `at ${d.value}% off`}`;
}

/**
 * What a discount does to these lines, or why it doesn't apply. Usage limits
 * use `usage` (orders so far, and whether this buyer already used it).
 */
export function evaluate(d: Discount, lines: CartLine[], now: number, usage?: Usage): { ok: true; amountCents: number; freeShipping: boolean } | { ok: false; reason: string } {
  const st = discountStatus(d, now);
  if (st === 'scheduled') return { ok: false, reason: 'This discount isn’t active yet.' };
  if (st !== 'active') return { ok: false, reason: 'This discount has ended.' };
  if (usage && d.usageLimit !== null && usage.total >= d.usageLimit) return { ok: false, reason: 'This discount has been used up.' };
  if (usage && d.oncePerCustomer && usage.byEmail) return { ok: false, reason: 'You’ve already used this discount.' };
  const subtotal = lines.reduce((n, l) => n + l.unitCents * l.quantity, 0);
  const qty = lines.reduce((n, l) => n + l.quantity, 0);
  if (d.minKind === 'amount' && subtotal < d.minValue) return { ok: false, reason: `Spend ${formatMoney(d.minValue)} or more to use this discount.` };
  if (d.minKind === 'quantity' && qty < d.minValue) return { ok: false, reason: `Add ${d.minValue} or more items to use this discount.` };

  if (d.type === 'shipping') return { ok: true, amountCents: 0, freeShipping: true };
  if (d.type === 'order') {
    const amount = d.valueKind === 'percent' ? Math.floor((subtotal * d.value) / 100) : d.value;
    return { ok: true, amountCents: Math.min(subtotal, amount), freeShipping: false };
  }
  if (d.type === 'products') {
    const eligible = lines.filter((l) => inTarget(l, d.targets));
    const base = eligible.reduce((n, l) => n + l.unitCents * l.quantity, 0);
    if (!base) return { ok: false, reason: 'This discount doesn’t apply to anything in your cart.' };
    const amount = d.valueKind === 'percent' ? eligible.reduce((n, l) => n + Math.floor((l.unitCents * l.quantity * d.value) / 100), 0) : Math.min(base, d.value);
    return { ok: true, amountCents: amount, freeShipping: false };
  }
  // Buy X get Y: per application, the most expensive qualifying units pay, the
  // cheapest qualifying units are discounted (as Shopify does).
  const units = lines.flatMap((l) => Array.from({ length: l.quantity }, () => l)).sort((a, b) => b.unitCents - a.unitCents);
  const used = new Array(units.length).fill(false);
  const maxUses = d.maxUsesPerOrder ?? 1;
  let amount = 0;
  let uses = 0;
  while (uses < maxUses) {
    const buy: number[] = [];
    for (let i = 0; i < units.length && buy.length < d.buyQty; i++) if (!used[i] && inTarget(units[i], d.buyTargets)) buy.push(i);
    if (buy.length < d.buyQty) break;
    buy.forEach((i) => (used[i] = true));
    const get: number[] = [];
    for (let i = units.length - 1; i >= 0 && get.length < d.getQty; i--) if (!used[i] && inTarget(units[i], d.targets)) get.push(i);
    if (!get.length) { buy.forEach((i) => (used[i] = false)); break; }
    get.forEach((i) => { used[i] = true; amount += Math.floor((units[i].unitCents * Math.min(100, d.value)) / 100); });
    uses++;
  }
  if (!uses) return { ok: false, reason: `Add ${d.buyQty + d.getQty} qualifying items to use this discount.` };
  return { ok: true, amountCents: Math.min(subtotal, amount), freeShipping: false };
}

/**
 * The discounts an order gets: the code (if any, and if it applies) and every
 * automatic discount compete; the largest amount wins. Free shipping from the
 * code or an automatic discount is added on top.
 */
export function chooseDiscounts(all: Discount[], code: string | null, lines: CartLine[], now: number, usage: Record<number, Usage> = {}):
  { amount: Applied | null; shipping: Applied | null; codeError: string | null } {
  let codeError: string | null = null;
  const candidates: Discount[] = all.filter((d) => d.method === 'automatic');
  if (code) {
    const d = all.find((x) => x.method === 'code' && x.code === code);
    if (!d) codeError = 'This code isn’t valid.';
    else {
      const r = evaluate(d, lines, now, usage[d.id]);
      if (r.ok) candidates.push(d); else codeError = r.reason;
    }
  }
  let amount: Applied | null = null;
  let shipping: Applied | null = null;
  for (const d of candidates) {
    const r = evaluate(d, lines, now, usage[d.id]);
    if (!r.ok) continue;
    if (r.freeShipping) { if (!shipping || d.method === 'code') shipping = { discount: d, amountCents: 0, freeShipping: true }; continue; }
    if (r.amountCents > 0 && (!amount || r.amountCents > amount.amountCents || (r.amountCents === amount.amountCents && d.method === 'code'))) {
      amount = { discount: d, amountCents: r.amountCents, freeShipping: false };
    }
  }
  // A valid code that lost to a bigger automatic discount isn't used: say so,
  // rather than showing a code that changes nothing.
  if (code && !codeError && amount?.discount.code !== code && shipping?.discount.code !== code) {
    codeError = amount ? `This code can’t be combined with ${amount.discount.title}, which saves more.` : 'This code doesn’t apply to your cart.';
  }
  return { amount, shipping, codeError };
}

/** Discounts that could apply now (active, in their dates). */
export async function loadLiveDiscounts(db: D1Database, now = Date.now()): Promise<Discount[]> {
  const { results } = await db.prepare('SELECT * FROM discounts WHERE active = 1 AND starts_at <= ?1 AND (ends_at IS NULL OR ends_at > ?1)').bind(now).all();
  return (results ?? []).map(rowToDiscount);
}

/** Uses so far (orders not cancelled or expired), and whether this email used each one. */
export async function loadUsage(db: D1Database, ids: number[], emailIdx: string | null): Promise<Record<number, Usage>> {
  if (!ids.length) return {};
  const marks = ids.map((_, i) => `?${i + 2}`).join(', ');
  const { results } = await db.prepare(
    `SELECT r.discount_id AS id, COUNT(*) AS n, SUM(CASE WHEN ?1 IS NOT NULL AND r.email_idx = ?1 THEN 1 ELSE 0 END) AS mine
     FROM discount_redemptions r JOIN orders o ON o.id = r.order_id
     WHERE o.status NOT IN ('cancelled', 'expired') AND r.discount_id IN (${marks}) GROUP BY r.discount_id`,
  ).bind(emailIdx, ...ids).all<{ id: number; n: number; mine: number }>();
  const out: Record<number, Usage> = {};
  for (const id of ids) out[id] = { total: 0, byEmail: false };
  for (const r of results ?? []) out[r.id] = { total: r.n, byEmail: r.mine > 0 };
  return out;
}

/** Cart lines with prices and collection membership, for discount evaluation. */
export async function cartLines(db: D1Database, priced: { slug: string; quantity: number; unitPriceCents: number }[], products: Product[], discounts: Discount[], stock: Record<string, number | null> = {}): Promise<CartLine[]> {
  const needCollections = discounts.some((d) => d.targets.kind === 'collections' || d.buyTargets.kind === 'collections');
  const member = new Map<string, string[]>();
  if (needCollections) {
    const cols = await loadCollections(db, { status: 'active' });
    for (const col of cols) for (const p of collectionProducts(col, products, stock)) member.set(p.slug, [...(member.get(p.slug) ?? []), col.handle]);
  }
  return priced.map((l) => {
    const slug = splitKey(l.slug).slug;
    return { key: l.slug, slug, quantity: l.quantity, unitCents: l.unitPriceCents, collections: member.get(slug) ?? [] };
  });
}

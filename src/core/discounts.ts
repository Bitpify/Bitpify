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
 * Combining (migrations/0058_discount_combinations.sql): each discount belongs
 * to a class (product: products and bxgy; order; shipping) and says which
 * classes it may combine with. Two discounts apply together only when each
 * allows the other's class. Product discounts come first, at most one per cart
 * line; order discounts are computed on what is left; at most one free
 * shipping. The buyer gets the allowed set that saves the most.
 * Everything is computed on the server from the products table; the
 * browser only ever sends codes.
 */
import { formatMoney, splitKey, type Product } from './catalog.ts';
import { collectionProducts, loadCollections } from './collections.ts';

type D1Database = import('@cloudflare/workers-types').D1Database;

export type DiscountType = 'order' | 'products' | 'bxgy' | 'shipping';
export type Target = { kind: 'all' | 'collections' | 'products'; ids: string[] };
export type DiscountClass = 'product' | 'order' | 'shipping';
export const classOf = (type: DiscountType): DiscountClass => (type === 'order' || type === 'shipping' ? type : 'product');
export type Combines = Record<DiscountClass, boolean>;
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
  /** The classes it may combine with. */
  combines: Combines;
};

/** Codes one order can carry. */
export const MAX_CODES = 5;
/** Discounts the search for the best combination looks at (2^10 sets at most, to stay within a Worker's CPU time). */
const MAX_CANDIDATES = 10;

export type CartLine = { key: string; slug: string; quantity: number; unitCents: number; collections: string[] };
export type Applied = { discount: Discount; amountCents: number; freeShipping: boolean };
export type CodeError = { code: string; message: string };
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
    combines: { product: !!r.combines_product, order: !!r.combines_order, shipping: !!r.combines_shipping },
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
  if (d.type === 'order') return { ok: true, amountCents: orderAmount(d, subtotal), freeShipping: false };
  const hit = productHit(d, lines, []);
  if (hit.reason) return { ok: false, reason: hit.reason };
  return { ok: true, amountCents: Math.min(subtotal, hit.cents), freeShipping: false };
}

/** An order discount on this subtotal. */
const orderAmount = (d: Discount, subtotal: number) => Math.min(subtotal, d.valueKind === 'percent' ? Math.floor((subtotal * d.value) / 100) : d.value);

/**
 * What a product discount takes off, and the lines (by index) it takes it
 * from. Lines already `claimed` by another product discount get nothing more.
 */
function productHit(d: Discount, lines: CartLine[], claimed: boolean[]): { cents: number; lines: number[]; reason?: string } {
  const none = (reason: string) => ({ cents: 0, lines: [], reason });
  const total = (i: number) => lines[i].unitCents * lines[i].quantity;
  if (d.type === 'products') {
    const eligible = lines.map((_, i) => i).filter((i) => !claimed[i] && total(i) > 0 && inTarget(lines[i], d.targets));
    if (!eligible.length) return none('This discount doesn’t apply to anything in your cart.');
    if (d.valueKind === 'percent') return { cents: eligible.reduce((n, i) => n + Math.floor((total(i) * d.value) / 100), 0), lines: eligible };
    // A fixed amount comes off once: it claims only as many lines, dearest first, as it needs.
    const used: number[] = [];
    let base = 0;
    for (const i of [...eligible].sort((x, y) => total(y) - total(x))) {
      if (base >= d.value) break;
      used.push(i);
      base += total(i);
    }
    return { cents: Math.min(base, d.value), lines: used };
  }
  // Buy X get Y: per application, the most expensive qualifying units pay, the
  // cheapest qualifying units are discounted (as Shopify does).
  const units = lines.flatMap((l, at) => Array.from({ length: l.quantity }, () => ({ ...l, at }))).sort((a, b) => b.unitCents - a.unitCents);
  const used = new Array(units.length).fill(false);
  const hit = new Set<number>();
  const maxUses = d.maxUsesPerOrder ?? 1;
  let amount = 0;
  let uses = 0;
  let buyFrom = 0;
  let getFrom = units.length - 1;
  while (uses < maxUses) {
    const buy: number[] = [];
    for (; buyFrom < units.length && buy.length < d.buyQty; buyFrom++) if (!used[buyFrom] && inTarget(units[buyFrom], d.buyTargets)) buy.push(buyFrom);
    if (buy.length < d.buyQty) break;
    buy.forEach((i) => (used[i] = true));
    const get: number[] = [];
    for (; getFrom >= 0 && get.length < d.getQty; getFrom--) if (!used[getFrom] && !claimed[units[getFrom].at] && inTarget(units[getFrom], d.targets)) get.push(getFrom);
    if (!get.length) { buy.forEach((i) => (used[i] = false)); break; }
    get.forEach((i) => { used[i] = true; hit.add(units[i].at); amount += Math.floor((units[i].unitCents * Math.min(100, d.value)) / 100); });
    uses++;
  }
  if (!uses) return none(`Add ${d.buyQty + d.getQty} qualifying items to use this discount.`);
  return { cents: amount, lines: [...hit] };
}

/** Both sides must allow it. There is only ever one free shipping. */
export const canCombine = (a: Discount, b: Discount) => {
  const x = classOf(a.type), y = classOf(b.type);
  return !(x === 'shipping' && y === 'shipping') && a.combines[y] && b.combines[x];
};

/**
 * What each discount of a set takes off together, or null when one of them
 * would take off nothing (free shipping is always kept).
 */
function solver(lines: CartLine[], subtotal: number) {
  const memo = new Map<string, ReturnType<typeof productHit>>();
  const hitOf = (d: Discount, claimed: boolean[]) => {
    // One digit for every line. `claimed` has holes, which map() skips, so different sets of lines shared a key.
    const key = `${d.id}:${lines.map((_, i) => (claimed[i] ? 1 : 0)).join('')}`;
    let h = memo.get(key);
    if (!h) memo.set(key, (h = productHit(d, lines, claimed)));
    return h;
  };
  // Alone: the share it takes off the lines it uses, and how many those are.
  const rate = (d: Discount) => {
    const h = hitOf(d, []);
    const base = h.lines.reduce((n, i) => n + lines[i].unitCents * lines[i].quantity, 0);
    return { rate: base ? h.cents / base : 0, count: h.lines.length };
  };
  return (set: Discount[]): Map<number, number> | null => {
    const products = set.filter((d) => classOf(d.type) === 'product').map((d) => ({ d, ...rate(d) }));
    let best: Map<number, number> | null = null;
    let bestTotal = -1;
    // The deepest discount takes its lines first (optimal for percentages); the narrowest first is tried too.
    const orders = [
      [...products].sort((a, b) => b.rate - a.rate || a.d.id - b.d.id),
      ...(products.length > 1 ? [[...products].sort((a, b) => a.count - b.count || b.rate - a.rate || a.d.id - b.d.id)] : []),
    ];
    for (const order of orders) {
      const out = new Map<number, number>();
      const claimed: boolean[] = [];
      let total = 0;
      for (const { d } of order) {
        const h = hitOf(d, claimed);
        const cents = Math.min(subtotal - total, h.cents);
        if (cents <= 0) break;
        h.lines.forEach((i) => (claimed[i] = true));
        out.set(d.id, cents);
        total += cents;
      }
      if (out.size === order.length && total > bestTotal) { best = out; bestTotal = total; }
    }
    if (!best) return null;
    // Order discounts: each on what the product discounts left, together never more than that.
    const left = subtotal - bestTotal;
    let taken = 0;
    for (const d of set.filter((x) => x.type === 'order').sort((a, b) => orderAmount(b, left) - orderAmount(a, left) || a.id - b.id)) {
      const cents = Math.min(left - taken, orderAmount(d, left));
      if (cents <= 0) return null;
      best.set(d.id, cents);
      taken += cents;
    }
    for (const d of set) if (d.type === 'shipping') best.set(d.id, 0);
    return best;
  };
}

/**
 * The discounts an order gets. The entered codes and every automatic discount
 * compete; of all sets whose members may combine, the one saving the most
 * wins. `shippingCents` is what free shipping would save (null: not known yet,
 * before a country is picked). Ties: more of the buyer's codes, then free
 * shipping included, then fewer discounts, then the oldest.
 *
 * Every entered code is either applied, waiting (`waiting`: a free-shipping
 * code that can't be weighed until the shipping price is known) or in `errors`.
 */
export function chooseDiscounts(all: Discount[], codes: string[], lines: CartLine[], now: number, usage: Record<number, Usage> = {}, shippingCents: number | null = null):
  { applied: Applied[]; waiting: string[]; errors: CodeError[] } {
  const subtotal = lines.reduce((n, l) => n + l.unitCents * l.quantity, 0);
  const errors: CodeError[] = [];
  const usable = (d: Discount) => {
    const r = evaluate(d, lines, now, usage[d.id]);
    return r.ok && (r.freeShipping || r.amountCents > 0) ? { d, value: r.freeShipping ? shippingCents ?? 0 : r.amountCents } : null;
  };
  const entered: Discount[] = [];
  const candidates: { d: Discount; value: number }[] = [];
  for (const code of [...new Set(codes)]) {
    const d = all.find((x) => x.method === 'code' && x.code === code);
    if (!d) { errors.push({ code, message: 'This code isn’t valid.' }); continue; }
    const r = evaluate(d, lines, now, usage[d.id]);
    if (!r.ok) { errors.push({ code, message: r.reason }); continue; }
    entered.push(d);
    const u = usable(d);
    if (u) candidates.push(u);
  }
  // Automatic discounts: the best of each class in turn, so a shop with very many still gets a quick answer.
  const byClass = (['product', 'order', 'shipping'] as const).map((k) =>
    all.filter((d) => d.method === 'automatic' && classOf(d.type) === k).flatMap((d) => usable(d) ?? []).sort((a, b) => b.value - a.value || a.d.id - b.d.id));
  while (candidates.length < MAX_CANDIDATES && byClass.some((q) => q.length)) {
    for (const q of byClass) if (q.length && candidates.length < MAX_CANDIDATES) candidates.push(q.shift()!);
  }
  const pool = candidates.map((c) => c.d).sort((a, b) => a.id - b.id);

  const solve = solver(lines, subtotal);
  let chosen: { set: Discount[]; amounts: Map<number, number>; score: number[] } | null = null;
  const beats = (a: number[], b: number[]) => { const i = a.findIndex((v, n) => v !== b[n]); return i >= 0 && a[i] > b[i]; };
  const visit = (from: number, set: Discount[]) => {
    for (let i = from; i < pool.length; i++) {
      if (!set.every((d) => canCombine(d, pool[i]))) continue;
      const next = [...set, pool[i]];
      const amounts = solve(next);
      if (amounts) {
        const free = next.some((d) => d.type === 'shipping');
        const saved = [...amounts.values()].reduce((n, v) => n + v, 0) + (free ? shippingCents ?? 0 : 0);
        const score = [saved, next.filter((d) => d.method === 'code').length, free ? 1 : 0, -next.length];
        // Sets are visited oldest first, so a full tie keeps the earlier one.
        if (!chosen || beats(score, chosen.score)) chosen = { set: next, amounts, score };
      }
      visit(i + 1, next);
    }
  };
  visit(0, []);
  const best = chosen as { set: Discount[]; amounts: Map<number, number> } | null;
  const applied: Applied[] = (best?.set ?? []).map((discount) => ({ discount, amountCents: best!.amounts.get(discount.id) ?? 0, freeShipping: discount.type === 'shipping' }));

  // A valid code that isn't used: say so, rather than showing a code that changes nothing.
  const waiting: string[] = [];
  for (const d of entered) {
    if (applied.some((a) => a.discount.id === d.id)) continue;
    if (d.type === 'shipping' && shippingCents === null) { waiting.push(d.code!); continue; }
    const winner = applied.find((a) => !canCombine(a.discount, d)) ?? applied.find((a) => classOf(a.discount.type) === classOf(d.type));
    errors.push({ code: d.code!, message: winner ? `This code can’t be combined with ${winner.discount.title}, which saves more.` : 'This code doesn’t apply to your cart.' });
  }
  return { applied, waiting, errors };
}

/** One discount as an order keeps it (orders.discount_lines). `id` is null for a saving that is not a discount record. */
export type OrderDiscount = { id: number | null; title: string; code: string | null; amountCents: number; freeShipping: boolean };

/** Cut the amounts, in order, so that together they are never more than `capCents`. Lines left with nothing are dropped. */
export function capDiscounts(rows: OrderDiscount[], capCents: number): OrderDiscount[] {
  let left = Math.max(0, capCents);
  return rows.map((row) => {
    const amountCents = Math.min(left, Math.max(0, Math.floor(row.amountCents)));
    left -= amountCents;
    return { ...row, amountCents };
  }).filter((row) => row.amountCents > 0 || row.freeShipping);
}

/** The discounts stored on an order, or null for an order from before they were kept. */
export function parseOrderDiscounts(text: string | null | undefined): OrderDiscount[] | null {
  if (!text) return null;
  try {
    const rows = JSON.parse(text);
    return Array.isArray(rows) ? rows.filter((r): r is OrderDiscount => typeof r?.title === 'string' && Number.isSafeInteger(r?.amountCents)) : null;
  } catch { return null; }
}

/** The discount rows to show for an order: one per discount it got. */
export function orderDiscounts(o: { discount_lines?: string | null; discount_cents?: number | null; discount_title?: string | null }): { title: string | null; amountCents: number; freeShipping: boolean }[] {
  return parseOrderDiscounts(o.discount_lines) ?? (o.discount_cents ? [{ title: o.discount_title ?? null, amountCents: o.discount_cents, freeShipping: false }] : []);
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
export async function cartLines(db: D1Database, priced: { slug: string; quantity: number; unitPriceCents: number }[], products: Product[], discounts: Array<{ targets: Target; buyTargets?: Target }>, stock: Record<string, number | null> = {}): Promise<CartLine[]> {
  const needCollections = discounts.some((d) => d.targets.kind === 'collections' || d.buyTargets?.kind === 'collections');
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

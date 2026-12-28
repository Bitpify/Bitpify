// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Quantity price breaks and wholesale prices. A rule lowers the unit price of
 * the products it targets, for everyone or for one saved customer segment, from
 * a quantity up (`tiers`). The shop takes the lowest price any one rule gives a
 * line (rules never stack) and records the saving on the order like a discount.
 *
 * `applyPriceRules` is pure. Cart, checkout and the product page all use it, so
 * the buyer sees what the order gets.
 */
import { PERSON } from "../lib/people.ts";
import { currentCatalog } from "./catalogView.ts";
import { parseStored, segmentWhere } from "./segments.ts";
import type { CartLine, Target } from "./discounts.ts";

export type Tier = { qty: number; value: number };

export type PriceRule = {
  id: number;
  title: string;
  segmentId: string | null;
  /** Only for buyers of this catalog (core/catalogView.ts), in place of a segment. */
  catalogId: number | null;
  targets: Target;
  /** percent: `value` is the percent off. fixed: `value` is the unit price in cents. */
  valueKind: "percent" | "fixed";
  /** Ascending by quantity. */
  tiers: Tier[];
  minOrderCents: number;
  allowDiscounts: boolean;
  active: boolean;
};

export const MAX_TIERS = 10;
/** Each segment named by a rule costs a query on the people list for a signed-in buyer. */
export const MAX_RULE_SEGMENTS = 5;

export type PriceRuleRow = {
  id: number; title: string; segment_id: string | null; catalog_id?: number | null; targets: string; value_kind: string; tiers: string;
  min_order_cents: number; allow_discounts: number; active: number;
};

function parseJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}

export function rowToRule(r: PriceRuleRow): PriceRule {
  const t = parseJson(r.targets) as Partial<Target> | null;
  const tiers = parseJson(r.tiers);
  return {
    id: r.id,
    title: r.title,
    segmentId: r.segment_id,
    catalogId: r.catalog_id ?? null,
    // Unreadable targets match nothing, never everything.
    targets: t && (t.kind === "all" || t.kind === "products" || t.kind === "collections")
      ? { kind: t.kind, ids: Array.isArray(t.ids) ? t.ids.map(String) : [] }
      : { kind: "products", ids: [] },
    valueKind: r.value_kind === "fixed" ? "fixed" : "percent",
    tiers: (Array.isArray(tiers) ? (tiers as Tier[]) : [])
      .filter((x) => Number.isInteger(x?.qty) && x.qty >= 1 && Number.isInteger(x.value) && x.value >= 1)
      .sort((a, b) => a.qty - b.qty),
    minOrderCents: r.min_order_cents,
    allowDiscounts: r.allow_discounts === 1,
    active: r.active === 1,
  };
}

export function ruleTargets(rule: PriceRule, line: { slug: string; collections: string[] }): boolean {
  if (rule.targets.kind === "all") return true;
  if (rule.targets.kind === "products") return rule.targets.ids.includes(line.slug);
  return line.collections.some((c) => rule.targets.ids.includes(c));
}

/** The unit price a tier gives. Never above the normal price. */
export function tierPrice(rule: Pick<PriceRule, "valueKind">, tier: Tier, unitCents: number): number {
  if (rule.valueKind === "fixed") return Math.min(unitCents, tier.value);
  return unitCents - Math.floor((unitCents * Math.min(100, tier.value)) / 100);
}

export type Break = { id: number; title: string; amountCents: number };

export type Priced = {
  /** The same lines, in order, at the unit price they are sold for. */
  lines: CartLine[];
  /** One entry per rule that saved something. */
  breaks: Break[];
  breakCents: number;
  /** What came off each line, by stock key. */
  lineBreaks: Record<string, number>;
  /** Keys of lines priced by a rule that discounts may not be used on. */
  noDiscount: Set<string>;
};

/**
 * Prices these lines. `segments` are the segments the buyer belongs to (empty
 * for a guest). Quantity counts per product, so variants of one product add up.
 * A rule's minimum order is measured on these lines at their normal prices.
 */
export function applyPriceRules(lines: CartLine[], rules: PriceRule[], segments: ReadonlySet<string>): Priced {
  const qty = new Map<string, number>();
  for (const l of lines) qty.set(l.slug, (qty.get(l.slug) ?? 0) + l.quantity);
  const goods = lines.reduce((n, l) => n + l.unitCents * l.quantity, 0);
  const usable = rules.filter((r) => r.active && (r.segmentId === null || segments.has(r.segmentId)) && goods >= r.minOrderCents);
  const saved = new Map<number, Break>();
  const noDiscount = new Set<string>();
  const lineBreaks: Record<string, number> = {};
  const out = lines.map((line) => {
    let best: { rule: PriceRule; unit: number } | null = null;
    for (const rule of usable) {
      if (!ruleTargets(rule, line)) continue;
      const tier = rule.tiers.filter((t) => t.qty <= (qty.get(line.slug) ?? 0)).at(-1);
      if (!tier) continue;
      const unit = tierPrice(rule, tier, line.unitCents);
      if (unit < line.unitCents && (!best || unit < best.unit)) best = { rule, unit };
    }
    if (!best) return line;
    const entry = saved.get(best.rule.id) ?? { id: best.rule.id, title: best.rule.title, amountCents: 0 };
    entry.amountCents += (line.unitCents - best.unit) * line.quantity;
    saved.set(best.rule.id, entry);
    lineBreaks[line.key] = (line.unitCents - best.unit) * line.quantity;
    if (!best.rule.allowDiscounts) noDiscount.add(line.key);
    return { ...line, unitCents: best.unit };
  });
  const breaks = [...saved.values()];
  return { lines: out, breaks, breakCents: breaks.reduce((n, b) => n + b.amountCents, 0), lineBreaks, noDiscount };
}

export type Offer = { title: string; minOrderCents: number; tiers: Array<{ qty: number; percent: number } | { qty: number; cents: number }> };

/** What the product page lists: the rules this visitor can get on this product. */
export function productOffers(product: { slug: string; collections: string[] }, rules: PriceRule[], segments: ReadonlySet<string>): Offer[] {
  return rules
    .filter((r) => r.active && r.tiers.length && (r.segmentId === null || segments.has(r.segmentId)) && ruleTargets(r, product))
    .map((r) => ({
      title: r.title,
      minOrderCents: r.minOrderCents,
      tiers: r.tiers.map((t) => (r.valueKind === "percent" ? { qty: t.qty, percent: Math.min(100, t.value) } : { qty: t.qty, cents: t.value })),
    }));
}

/**
 * The rules this visitor can get, by who they are for. A catalog's own rules are for its buyers alone; rules for everyone
 * or for a segment reach them only when their catalog lets discounts in.
 */
export async function loadPriceRules(db: D1Database): Promise<PriceRule[]> {
  const { results } = await db.prepare("SELECT * FROM price_rules WHERE active = 1 ORDER BY id").all<PriceRuleRow>();
  const catalog = currentCatalog();
  return (results ?? []).map(rowToRule).filter((r) => (r.catalogId !== null ? r.catalogId === catalog?.id : !catalog || catalog.allowDiscounts));
}

/**
 * Which of the segments these rules name the customer is in. Only a signed-in
 * customer with a verified email counts: a typed email proves nothing.
 */
export async function customerSegments(db: D1Database, customerId: string | null | undefined, rules: PriceRule[]): Promise<Set<string>> {
  const wanted = [...new Set(rules.flatMap((r) => (r.segmentId ? [r.segmentId] : [])))];
  const out = new Set<string>();
  if (!customerId || !wanted.length) return out;
  // cms_customers.email is the blind index orders are filed under.
  const me = await db.prepare("SELECT email FROM cms_customers WHERE id = ?1 AND email_verified_at IS NOT NULL").bind(customerId).first<{ email: string }>();
  if (!me) return out;
  for (const id of wanted) {
    const segment = await db.prepare("SELECT filters FROM customer_segments WHERE id = ?1").bind(id).first<{ filters: string }>();
    if (!segment) continue;
    const where = segmentWhere(parseStored(segment.filters));
    const hit = await db
      .prepare(`SELECT 1 AS n FROM (${PERSON}) WHERE ${where.sql} LIMIT 1`)
      .bind(me.email, ...where.binds)
      .first();
    if (hit) out.add(id);
  }
  return out;
}

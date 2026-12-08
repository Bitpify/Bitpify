// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Subscription plans: the pure parts (no database), shared by checkout, the
 * storefront and the renewal job (lib/subscriptions.ts). Unit-tested in
 * test/subscriptions.test.ts.
 */

export type Interval = "week" | "month";

export type Plan = {
  id: number;
  product_slug: string;
  interval: Interval;
  interval_count: number;
  discount_pct: number;
  active: number;
};

/** What the storefront needs to show a plan. */
export type PublicPlan = { id: number; label: string; discountPct: number };

export const MAX_INTERVAL_COUNT = 12;
export const MAX_DISCOUNT_PCT = 50;
export const MAX_PLANS_PER_PRODUCT = 6;
/** Shopper must pay a renewal within this long, or the subscription pauses. */
export const RENEWAL_GRACE_MS = 7 * 86400_000;
/** One reminder, this long after the renewal invoice went out. */
export const RENEWAL_REMINDER_MS = 3 * 86400_000;

export const SUB_ID_RE = /^SUB-[A-Z2-7]{10}$/;

export function createSubscriptionId(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `SUB-${[...bytes].map((b) => alphabet[b & 31]).join("")}`;
}

export function isInterval(v: unknown): v is Interval {
  return v === "week" || v === "month";
}

/** "Every week", "Every 2 months". */
export function intervalLabel(interval: Interval, count: number): string {
  if (count === 1) return `Every ${interval}`;
  return `Every ${count} ${interval}s`;
}

/** "Every 2 months, save 10%". */
export function planLabel(p: Pick<Plan, "interval" | "interval_count" | "discount_pct">): string {
  const every = intervalLabel(p.interval, p.interval_count);
  return p.discount_pct > 0 ? `${every}, save ${p.discount_pct}%` : every;
}

/**
 * The next renewal after `fromMs`. Months are calendar months, clamped to the
 * month's last day (31 Jan + 1 month = 28/29 Feb), in UTC.
 */
export function addInterval(fromMs: number, interval: Interval, count: number): number {
  const n = Math.max(1, Math.min(MAX_INTERVAL_COUNT, Math.floor(count)));
  if (interval === "week") return fromMs + n * 7 * 86400_000;
  const d = new Date(fromMs);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.getTime();
}

/** The subscription saving on one line, in cents, rounded down. */
export function planDiscountCents(lineCents: number, pct: number): number {
  const p = Math.max(0, Math.min(MAX_DISCOUNT_PCT, Math.floor(pct)));
  return Math.floor((Math.max(0, lineCents) * p) / 100);
}

/** Reads a plan form; returns an error message or the clean values. */
export function parsePlanForm(f: Record<string, unknown>): { error: string; field: string } | { interval: Interval; count: number; pct: number } {
  const interval = String(f.interval ?? "");
  if (!isInterval(interval)) return { error: "Choose weeks or months.", field: "interval" };
  const count = Number(f.interval_count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_INTERVAL_COUNT) return { error: `Enter a number of ${interval}s from 1 to ${MAX_INTERVAL_COUNT}.`, field: "interval_count" };
  const raw = String(f.discount_pct ?? "").trim();
  const pct = raw === "" ? 0 : Number(raw);
  if (!Number.isInteger(pct) || pct < 0 || pct > MAX_DISCOUNT_PCT) return { error: `Enter a discount from 0 to ${MAX_DISCOUNT_PCT}%.`, field: "discount_pct" };
  return { interval, count, pct };
}

export type SubStatus = "pending" | "active" | "paused" | "cancelled";
export type PauseReason = "" | "customer" | "unpaid" | "stock" | "shipping" | "staff";

/** Plain-language status for shoppers and staff. */
/** Single-quoted texts: they are translation keys (test/i18n.test.ts looks for them quoted this way). */
export function statusText(status: SubStatus, reason: PauseReason): string {
  if (status === "pending") return 'Waiting for the first payment';
  if (status === "active") return 'Active';
  if (status === "cancelled") return 'Cancelled';
  switch (reason) {
    case "unpaid": return 'Paused: a renewal wasn’t paid';
    case "stock": return 'Paused: the item is out of stock';
    case "shipping": return 'Paused: no shipping to this address';
    case "staff": return 'Paused by the shop';
    default: return 'Paused';
  }
}

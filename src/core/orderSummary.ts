// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { linesIn } from './lineText.ts';
import { contentLang, contentShowsMachine } from '../i18n/index.ts';
import { dutyOnDelivery } from './duties.ts';
import { moneyJson, type MoneyJson, moneyOfOrder } from './market.ts';
import { orderAddons, type OrderAddons } from './addons.ts';
import { keySlugSql } from "./catalog.ts";
import type { D1Database } from "@cloudflare/workers-types";
import { receiptTokenMatches } from "./receipt.ts";
import { isOrderId } from "./stock.ts";
import { parseOrderDiscounts } from "./discounts.ts";
import { parseBands, taxJson, type TaxJson } from "./orderTax.ts";

export type OrderSummaryLine = {
  slug: string;
  name: string;
  qty: number;
  /** Line total in minor units of `currency`, not the unit price. */
  lineCents: number;
  /** What was added to it, in words. Never what the buyer typed. */
  addons?: string[];
};

export type OrderSummary = {
  orderId: string;
  status: string;
  createdAt: string;
  currency: string;
  /** How the buyer read it, when that is another currency (core/market.ts): amounts stay in minor units of `currency`. */
  market?: MoneyJson;
  /** After discounts, with the tip. */
  totalCents: number;
  discountCents: number;
  /** A tip at checkout (core/pwyw.ts); 0 for none. */
  tipCents: number;
  /** Import duties and taxes collected with the order; only when there are any. */
  dutyCents?: number;
  /** The buyer pays import duties and taxes on delivery. */
  dutyOnDelivery?: true;
  /** Paid with store credit; only present when some was used. */
  tenderCents?: number;
  /** What is paid first; only present on an order paid in two whose rest is still open. */
  depositCents?: number;
  discountTitle: string | null;
  /** One row per discount; absent on orders from before they were kept. */
  discounts?: { title: string; amountCents: number; freeShipping: boolean }[];
  /** The VAT this order carries (tax-inclusive prices), when its country has a rate. */
  tax: TaxJson | null;
  lines: OrderSummaryLine[];
};

const SUMMARY_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
};

type SummaryRow = {
  id: string;
  status: string;
  created_at: string;
  currency: string;
  total_cents: number;
  discount_cents: number | null;
  discount_title: string | null;
  discount_lines: string | null;
  tip_cents: number | null;
  duty_cents?: number;
  duty_terms?: string | null;
  tender_cents?: number;
  deposit_cents?: number | null;
  balance_open?: number;
  vat_rate_bps: number | null;
  vat_cents: number | null;
  vat_mode: string | null;
  vat_reverse?: number;
  vat_relief_cents?: number;
  vat_bands?: string | null;
  buyer_currency?: string | null;
  buyer_rate?: number | null;
  buyer_shown?: string | null;
  receipt_sha256: string | null;
  receipt_expires_at: string | null;
};

type LineRow = {
  slug: string;
  quantity: number;
  line_cents: number;
  addon_cents: number;
  name: string | null;
  backorder_qty: number;
  backorder_date: string | null;
  variant_title: string | null;
};

function summaryResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: SUMMARY_HEADERS });
}

/** Same status, body, and headers for every refusal. */
export function orderSummaryNotFound(): Response {
  return summaryResponse(404, { error: "not_found" });
}

function expired(expiresAt: string | null, now: number): boolean {
  if (!expiresAt) return true;
  const time = Date.parse(expiresAt);
  return !Number.isFinite(time) || time <= now;
}

/**
 * Public order summary. The token is the query value `t`. Failures are
 * indistinguishable and the token is not logged.
 */
export async function readOrderSummary(db: D1Database | null, id: string, token: string): Promise<Response> {
  const presented = token.length > 0 && token.length <= 128 ? token : "invalid";
  if (!db || !isOrderId(id)) {
    await receiptTokenMatches(presented, null);
    return orderSummaryNotFound();
  }

  let row: SummaryRow | null = null;
  let lineRows: LineRow[] = [];
  let addons: OrderAddons[] = [];
  try {
    row = await db
      .prepare(
        `SELECT id, status, created_at, currency, total_cents, discount_cents, discount_title, discount_lines, tip_cents, duty_cents, duty_terms, tender_cents, deposit_cents, balance_open, vat_rate_bps, vat_cents, vat_mode, vat_reverse, vat_relief_cents, vat_bands, buyer_currency, buyer_rate, buyer_shown, receipt_sha256, receipt_expires_at
         FROM orders WHERE id = ?1`,
      )
      .bind(id)
      .first<SummaryRow>();
    const lines = await db
      .prepare(`SELECT l.slug, l.quantity, l.line_cents, l.addon_cents, l.backorder_qty, l.backorder_date, l.variant_title, CASE WHEN l.variant_title IS NOT NULL THEN p.name || ' — ' || l.variant_title ELSE p.name END AS name
                FROM order_lines l LEFT JOIN products p ON p.slug = ${keySlugSql('l.slug')} WHERE l.order_id = ?1 ORDER BY l.slug`)
      .bind(id)
      .all<LineRow>();
    lineRows = lines.results ?? [];
    addons = (await orderAddons(db, [id])).get(id) ?? [];
  } catch {
    await receiptTokenMatches(presented, null);
    return orderSummaryNotFound();
  }

  const matches = await receiptTokenMatches(presented, row?.receipt_sha256 ?? null);
  if (!row || !matches || expired(row.receipt_expires_at, Date.now())) {
    return orderSummaryNotFound();
  }

  const named = await linesIn(db, lineRows.map((l) => ({ ...l, name: l.name ?? l.slug, addons: addons.filter((a) => a.line_slug === l.slug) })), contentLang(), !contentShowsMachine());

  const money = moneyOfOrder(row);
  const summary: OrderSummary = {
    orderId: row.id,
    status: row.status,
    createdAt: row.created_at,
    currency: row.currency,
    ...(money ? { market: moneyJson(money) } : {}),
    totalCents: row.total_cents,
    discountCents: row.discount_cents ?? 0,
    discountTitle: row.discount_title ?? null,
    ...(parseOrderDiscounts(row.discount_lines) ? { discounts: parseOrderDiscounts(row.discount_lines)!.map(({ title, amountCents, freeShipping }) => ({ title, amountCents, freeShipping })) } : {}),
    tipCents: row.tip_cents ?? 0,
    ...(row.duty_cents ? { dutyCents: row.duty_cents } : {}),
    ...(dutyOnDelivery(row) ? { dutyOnDelivery: true } : {}),
    // Only when a balance paid towards the order.
    ...(row.tender_cents ? { tenderCents: row.tender_cents } : {}),
    ...(row.deposit_cents != null && row.balance_open ? { depositCents: row.deposit_cents } : {}),
    tax: taxJson({
      rateBps: row.vat_rate_bps ?? 0, vatCents: row.vat_cents ?? 0, added: row.vat_mode === 'exclusive',
      reverse: row.vat_reverse === 1, reliefCents: row.vat_relief_cents ?? 0, bands: parseBands(row.vat_bands),
    }),
    lines: named.map((line) => ({
      slug: line.slug,
      name: line.name,
      qty: line.quantity,
      lineCents: line.line_cents + line.addon_cents,
      ...(line.addons.length ? {
        addons: line.addons.map((a) => `${a.units === line.quantity ? '' : `${a.units} × `}${a.items.map((i) => (i.choice ? `${i.name}: ${i.choice}` : i.name)).join(', ')}`),
      } : {}),
      ...(line.backorder_qty && line.backorder_date ? { backorderQty: line.backorder_qty, backorderDate: line.backorder_date } : {}),
    })),
  };
  return summaryResponse(200, summary);
}

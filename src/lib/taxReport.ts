// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Settings → Taxes → Report: what paid orders carried in VAT, per country and rate.
 *
 * - An order counts on the day it was paid, in the shop's time zone, while it is paid or shipped. An order cancelled
 *   after payment leaves the report.
 * - Net and VAT come from the split stored on the order (core/orderTax.ts). Orders from before that was stored have one
 *   rate and are worked out from their total. Tips and gift cards sold carry no VAT and are left out.
 * - A pre-order paid with a deposit counts on the day the rest is paid. Deposits that came in during the period on orders
 *   it does not count are listed apart: in many countries VAT is due when they arrive, and the owner has to know of them.
 * - An order on payment terms counts on the day it is paid too. Those accepted in the period and not paid in it are listed
 *   apart, with their VAT: unless a shop accounts for VAT when it is paid, it is due earlier.
 * - Refunds are listed per country but NOT taken off: a refund does not say which lines or rates it is for.
 * - Buyer details are opened only for the reverse-charge list. Once an order's details are erased, its country, amounts
 *   and consultation number stay in the report; the VAT number and company are gone.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { countryCode, countryName } from '../core/countries';
import { parseCheck, type VatCheck } from './vies';
import { openRow, type OrderPii } from './pii';
import { fromTzInput, toTzInput } from './util';

export type Period = { from: string; to: string; fromMs: number; toMs: number };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Whole days in the shop's time zone, both included; anything unreadable is the current month. */
export function parsePeriod(from: unknown, to: unknown, now = Date.now()): Period {
  const today = toTzInput(now).slice(0, 10);
  const ok = (d: unknown): d is string => typeof d === 'string' && DAY_RE.test(d) && new Date(`${d}T00:00:00Z`).toString() !== 'Invalid Date' && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
  const a = ok(from) && ok(to) && from <= to ? from : `${today.slice(0, 8)}01`;
  const b = ok(from) && ok(to) && from <= to ? to : today;
  return { from: a, to: b, fromMs: fromTzInput(`${a}T00:00`)!, toMs: fromTzInput(`${nextDay(b)}T00:00`)! };
}

/** This and last month, quarter and year, for the links above the report. */
export function presets(now = Date.now()): { label: string; from: string; to: string }[] {
  const [y, m] = toTzInput(now).slice(0, 7).split('-').map(Number);
  const range = (year: number, month: number, months: number) => {
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    return { from: iso(new Date(Date.UTC(year, month - 1, 1))), to: iso(new Date(Date.UTC(year, month - 1 + months, 0))) };
  };
  const q = Math.floor((m - 1) / 3) * 3 + 1;
  return [
    { label: 'This month', ...range(y, m, 1) }, { label: 'Last month', ...range(y, m - 1, 1) },
    { label: 'This quarter', ...range(y, q, 3) }, { label: 'Last quarter', ...range(y, q - 3, 3) },
    { label: 'This year', ...range(y, 1, 12) }, { label: 'Last year', ...range(y - 1, 1, 12) },
  ];
}

/** `rateBps` null: sold without VAT (VAT off, or a country without a rate). `reverse`: no VAT because of reverse charge. */
export type VatLine = { country: string; currency: string; rateBps: number | null; reverse: boolean; orders: number; netCents: number; vatCents: number };
export type ReverseLine = {
  id: string; paidAt: number; country: string; currency: string; netCents: number;
  /** '' once the buyer's details were erased. */
  vatId: string; company: string; erased: boolean; check: VatCheck | null;
};
export type RefundLine = { country: string; currency: string; refunds: number; cents: number };
export type DepositLine = { country: string; currency: string; orders: number; cents: number };
export type TaxReport = { period: Period; lines: VatLine[]; reverse: ReverseLine[]; moreReverse: boolean; refunds: RefundLine[]; deposits: DepositLine[]; /** Sold on payment terms in the period and not paid in it. */ onTerms: TermsLine[] };
export type TermsLine = { country: string; currency: string; orders: number; cents: number; vatCents: number };

export const reportCountry = (code: string) => countryName(code) ?? code;

const PAID = `o.status IN ('paid', 'shipped') AND o.balance_open = 0 AND COALESCE(m.paid_at, CAST(strftime('%s', o.created_at) AS INTEGER) * 1000) >= ?1
  AND COALESCE(m.paid_at, CAST(strftime('%s', o.created_at) AS INTEGER) * 1000) < ?2`;
/** What an order is worth (lib/orders.ts orderValue), without its tip, its import duties and the gift cards it bought. */
const WORTH = `COALESCE((SELECT e.value_cents FROM order_edits e WHERE e.order_id = o.id AND e.status = 'applied' ORDER BY e.rowid DESC LIMIT 1),
    CASE WHEN m.invoice_total_cents IS NOT NULL THEN m.invoice_total_cents + COALESCE(o.tender_cents, 0)
         ELSE o.total_cents + COALESCE(m.shipping_cents, 0) + CASE WHEN o.vat_mode = 'exclusive' THEN COALESCE(o.vat_cents, 0) ELSE 0 END END)
  - COALESCE(o.tip_cents, 0) - o.duty_cents - COALESCE((SELECT SUM(g.line_cents) FROM order_lines g WHERE g.order_id = o.id AND g.gift_card = 1), 0)`;

export async function loadTaxReport(db: D1Database, period: Period, opts: { reverseLimit?: number } = {}): Promise<TaxReport> {
  const limit = opts.reverseLimit ?? 200;
  const [split, whole, refunds, reverse, deposits, terms] = await db.batch<any>([
    db.prepare(
      `SELECT o.currency, COALESCE(NULLIF(o.vat_country, ''), o.buyer_country) AS country, o.vat_reverse AS reverse, COALESCE(o.vat_std_bps, 0) AS std,
          json_extract(b.value, '$.rate') AS rate, COUNT(DISTINCT o.id) AS orders, SUM(json_extract(b.value, '$.net')) AS net, SUM(json_extract(b.value, '$.vat')) AS vat
         FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id, json_each(o.vat_bands) b
        WHERE o.vat_bands IS NOT NULL AND ${PAID} GROUP BY 1, 2, 3, 4, 5`,
    ).bind(period.fromMs, period.toMs),
    db.prepare(
      `SELECT x.currency, x.country, x.rate, COUNT(*) AS orders, SUM(x.worth - x.vat) AS net, SUM(x.vat) AS vat FROM (
         SELECT o.currency, o.buyer_country AS country, COALESCE(o.vat_rate_bps, 0) AS rate, COALESCE(o.vat_cents, 0) AS vat, ${WORTH} AS worth
           FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id WHERE o.vat_bands IS NULL AND ${PAID}) x GROUP BY 1, 2, 3`,
    ).bind(period.fromMs, period.toMs),
    db.prepare(
      `SELECT r.currency, COALESCE(NULLIF(o.vat_country, ''), o.buyer_country) AS country, COUNT(*) AS refunds, SUM(r.amount_cents) AS cents
         FROM order_refunds r JOIN orders o ON o.id = r.order_id WHERE r.created_at >= ?1 AND r.created_at < ?2 GROUP BY 1, 2`,
    ).bind(period.fromMs, period.toMs),
    db.prepare(
      `SELECT o.id, o.currency, o.vat_country AS country, o.vat_bands, o.vat_check, o.buyer_pii, m.pii_erased_at,
          COALESCE(m.paid_at, CAST(strftime('%s', o.created_at) AS INTEGER) * 1000) AS paid_at
         FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id WHERE o.vat_reverse = 1 AND ${PAID} ORDER BY paid_at, o.id LIMIT ?3`,
    ).bind(period.fromMs, period.toMs, limit + 1),
    db.prepare(
      `SELECT o.currency, COALESCE(NULLIF(o.vat_country, ''), o.buyer_country) AS country, COUNT(*) AS orders, SUM(o.deposit_cents) AS cents
         FROM order_balances b JOIN orders o ON o.id = b.order_id LEFT JOIN cms_order_meta m ON m.order_id = o.id
        WHERE b.deposit_paid_at >= ?1 AND b.deposit_paid_at < ?2
          AND NOT (o.status IN ('paid', 'shipped') AND o.balance_open = 0 AND m.paid_at >= ?1 AND m.paid_at < ?2) GROUP BY 1, 2`,
    ).bind(period.fromMs, period.toMs),
    db.prepare(
      `SELECT o.currency, COALESCE(NULLIF(o.vat_country, ''), o.buyer_country) AS country, COUNT(*) AS orders, SUM(COALESCE(o.vat_cents, 0)) AS vat,
          SUM(o.total_cents + COALESCE(m.shipping_cents, 0) + CASE WHEN o.vat_mode = 'exclusive' THEN COALESCE(o.vat_cents, 0) ELSE 0 END) AS cents
         FROM order_balances b JOIN orders o ON o.id = b.order_id LEFT JOIN cms_order_meta m ON m.order_id = o.id
        WHERE o.terms_days IS NOT NULL AND o.status IN ('paid', 'shipped') AND b.requested_at >= ?1 AND b.requested_at < ?2
          AND NOT (o.balance_open = 0 AND m.paid_at >= ?1 AND m.paid_at < ?2) GROUP BY 1, 2`,
    ).bind(period.fromMs, period.toMs),
  ]);

  // Older orders keep the country as it was typed, so the same country can come back under several names.
  const code = (c: unknown) => countryCode(String(c ?? '')) ?? String(c ?? '');
  const lines = new Map<string, VatLine>();
  const add = (r: { currency: string; country: string; orders: number; net: number; vat: number }, rateBps: number | null, isReverse: boolean) => {
    if (!r.net && !r.vat) return;
    const country = code(r.country);
    const key = JSON.stringify([r.currency, country, rateBps, isReverse]);
    const l = lines.get(key) ?? { country, currency: r.currency, rateBps, reverse: isReverse, orders: 0, netCents: 0, vatCents: 0 };
    l.orders += r.orders; l.netCents += r.net; l.vatCents += r.vat;
    lines.set(key, l);
  };
  for (const r of split.results) add(r, r.reverse ? 0 : r.std || r.rate ? r.rate : null, !!r.reverse);
  for (const r of whole.results) add(r, r.rate || null, false);

  const back = new Map<string, RefundLine>();
  for (const r of refunds.results as { currency: string; country: string; refunds: number; cents: number }[]) {
    const country = code(r.country);
    const l = back.get(r.currency + country) ?? { country, currency: r.currency, refunds: 0, cents: 0 };
    l.refunds += r.refunds; l.cents += r.cents;
    back.set(r.currency + country, l);
  }

  const early = new Map<string, DepositLine>();
  for (const r of deposits.results as { currency: string; country: string; orders: number; cents: number }[]) {
    const country = code(r.country);
    const l = early.get(r.currency + country) ?? { country, currency: r.currency, orders: 0, cents: 0 };
    l.orders += r.orders; l.cents += r.cents;
    early.set(r.currency + country, l);
  }

  const later = new Map<string, TermsLine>();
  for (const r of terms.results as { currency: string; country: string; orders: number; cents: number; vat: number }[]) {
    const country = code(r.country);
    const l = later.get(r.currency + country) ?? { country, currency: r.currency, orders: 0, cents: 0, vatCents: 0 };
    l.orders += r.orders; l.cents += r.cents; l.vatCents += r.vat;
    later.set(r.currency + country, l);
  }

  const list: ReverseLine[] = [];
  for (const r of (reverse.results as any[]).slice(0, limit)) {
    const p = r.buyer_pii ? await openRow<OrderPii>('orders', r.id, r.buyer_pii).catch(() => null) : null;
    const bands = JSON.parse(r.vat_bands ?? '[]') as { net: number }[];
    list.push({
      id: r.id, paidAt: r.paid_at, country: r.country, currency: r.currency, netCents: bands.reduce((n, b) => n + b.net, 0),
      vatId: p?.vatId ?? '', company: p?.company ?? '', erased: !!r.pii_erased_at, check: parseCheck(r.vat_check),
    });
  }
  const byCountry = (a: { country: string }, b: { country: string }) => reportCountry(a.country).localeCompare(reportCountry(b.country));
  return {
    period, reverse: list, moreReverse: reverse.results.length > limit,
    lines: [...lines.values()].sort((a, b) => byCountry(a, b) || Number(a.reverse) - Number(b.reverse) || (b.rateBps ?? -1) - (a.rateBps ?? -1)),
    refunds: [...back.values()].sort(byCountry), deposits: [...early.values()].sort(byCountry), onTerms: [...later.values()].sort(byCountry),
  };
}

const cell = (v: unknown) => {
  let s = String(v ?? '');
  // A company name is typed by the buyer: never let a spreadsheet read it as a formula.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const amount = (cents: number) => (cents / 100).toFixed(2);

/** One file: a row per country and rate, a row per reverse-charge order, and the refunds that were not taken off. */
export function taxReportCsv(r: TaxReport): string {
  const cols = ['section', 'from', 'to', 'country', 'rate_percent', 'currency', 'orders', 'net', 'vat', 'gross', 'order', 'paid_on', 'vat_number', 'company', 'vies_checked', 'consultation_number'];
  const { from, to } = r.period;
  const rows: unknown[][] = [
    ...r.lines.map((l) => [l.reverse ? 'Reverse charge' : 'VAT', from, to, l.country, l.reverse ? 0 : l.rateBps === null ? 'none' : l.rateBps / 100, l.currency, l.orders, amount(l.netCents), amount(l.vatCents), amount(l.netCents + l.vatCents)]),
    ...r.reverse.map((l) => ['Reverse charge order', from, to, l.country, 0, l.currency, 1, amount(l.netCents), amount(0), amount(l.netCents), l.id, toTzInput(l.paidAt).slice(0, 10),
      l.vatId || (l.erased ? 'erased' : ''), l.company, l.check ? l.check.date || new Date(l.check.at).toISOString() : '', l.check?.id ?? '']),
    ...r.deposits.map((l) => ['Deposits (not included)', from, to, l.country, '', l.currency, l.orders, '', '', amount(l.cents)]),
    ...r.onTerms.map((l) => ['Payment terms (not included)', from, to, l.country, '', l.currency, l.orders, amount(l.cents - l.vatCents), amount(l.vatCents), amount(l.cents)]),
    ...r.refunds.map((l) => ['Refunds (not deducted)', from, to, l.country, '', l.currency, l.refunds, '', '', amount(l.cents)]),
  ];
  return [cols.join(','), ...rows.map((x) => cols.map((_, i) => cell(x[i])).join(','))].join('\n');
}

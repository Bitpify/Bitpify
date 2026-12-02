// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Sale display and margin maths (pure). The price in `priceCents` is always what is charged. */

export type Sale = { wasCents: number; percentOff: number };

/** A compare-at price counts only when it is higher than the price: the shop then shows it struck through. */
export function saleOf(priceCents: number, compareAtCents: number | null | undefined): Sale | null {
  if (!compareAtCents || compareAtCents <= priceCents || priceCents < 0) return null;
  return { wasCents: compareAtCents, percentOff: Math.max(1, Math.round((1 - priceCents / compareAtCents) * 100)) };
}

export type Margin = { profitCents: number; marginPercent: number };

/** Profit and margin of selling at `priceCents` something that costs `costCents`. Null without a cost or a price. */
export function marginOf(priceCents: number, costCents: number | null | undefined): Margin | null {
  if (costCents === null || costCents === undefined || priceCents <= 0) return null;
  return { profitCents: priceCents - costCents, marginPercent: Math.round(((priceCents - costCents) / priceCents) * 1000) / 10 };
}

/** A barcode is digits only (UPC, EAN, ISBN, GTIN): 8, 12, 13 or 14 of them make a GTIN for structured data. */
export const isGtin = (code: string): boolean => /^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code);

/** Barcode as typed: trimmed, spaces and dashes removed, at most 32 characters. */
export const cleanBarcode = (raw: string): string => raw.replace(/[\s-]+/g, '').slice(0, 32);

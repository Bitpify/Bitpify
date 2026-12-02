// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Refund arithmetic: what can still be refunded on an order, and whether an amount is acceptable. Pure. */
export const refundable = (totalCents: number, refundedCents: number) => Math.max(0, totalCents - refundedCents);

export function checkRefund(amountCents: number | null, totalCents: number, refundedCents: number): { ok: true; cents: number } | { ok: false; error: string } {
  const left = refundable(totalCents, refundedCents);
  if (amountCents === null || !Number.isInteger(amountCents) || amountCents <= 0) return { ok: false, error: 'Enter an amount above 0, like 12.50.' };
  if (left === 0) return { ok: false, error: 'This order has already been refunded in full.' };
  if (amountCents > left) return { ok: false, error: 'That is more than is left to refund.' };
  return { ok: true, cents: amountCents };
}

/** Greenfield wants a decimal string in the invoice currency ("12.50"). */
export const refundAmountString = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

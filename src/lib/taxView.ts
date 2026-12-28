// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The VAT part of an order's totals, for the order page, the admin, printed invoices and emails. */
import type { OrderView } from '../types';
import { parseBands } from '../core/orderTax';
import { formatRate } from '../core/vat';
import { t } from '../i18n/index.ts';
import { orderValue } from './orders';
import { money } from './util';
import { parseCheck } from './vies';

export type VatRow = { label: string; cents: number; minus?: boolean };

/**
 * The rows between shipping and the total. An order with one rate shows what it always did; one with several shows
 * each rate with the net amount it is for; one sold under reverse charge shows the VAT that came off and 0 VAT.
 * `addedLabel` is the wording for VAT added on top, where a page has its own.
 */
export function vatRows(o: OrderView, addedLabel = (rate: string) => t('VAT ({rate})', { rate })): VatRow[] {
  const added = o.vat_mode === 'exclusive';
  if (o.vat_reverse) {
    return [
      ...(o.vat_relief_cents ? [{ label: t('VAT taken off (reverse charge)'), cents: o.vat_relief_cents, minus: true }] : []),
      { label: t('VAT (reverse charge)'), cents: 0 },
    ];
  }
  const bands = parseBands(o.vat_bands) ?? [];
  const net = { label: o.duty_cents ? t('Goods and shipping excl. VAT') : o.tip_cents ? t('Net excl. VAT and tip') : t('Net excl. VAT'), cents: orderValue(o) - (o.vat_cents ?? 0) - (o.tip_cents ?? 0) - (o.duty_cents ?? 0) };
  if (bands.length > 1) {
    const rows = bands.map((b) => ({
      label: added ? t('VAT ({rate}) on {net}', { rate: formatRate(b.rate), net: money(b.net) }) : t('VAT included ({rate}), net {net}', { rate: formatRate(b.rate), net: money(b.net) }),
      cents: b.vat,
    }));
    return added ? rows : [net, ...rows];
  }
  // A zero-rated order in a country that has VAT says so; an untaxed one shows no VAT at all.
  if (!o.vat_rate_bps && !(bands.length === 1 && (o.vat_std_bps ?? 0) > 0)) return [];
  const rate = formatRate(o.vat_rate_bps ?? 0);
  return added ? [{ label: addedLabel(rate), cents: o.vat_cents ?? 0 }] : [net, { label: t('VAT included ({rate})', { rate }), cents: o.vat_cents ?? 0 }];
}

/** The sentence an invoice without VAT must carry, or ''. */
export const reverseNote = (o: Pick<OrderView, 'vat_reverse'>): string => (o.vat_reverse ? t('Reverse charge: the recipient accounts for the VAT.') : '');

/** For staff: what the check of the buyer's VAT number said, or null when none was made. */
export function checkLine(o: Pick<OrderView, 'vat_check'>, date: (ms: number) => string): string | null {
  const c = parseCheck(o.vat_check);
  if (!c) return null;
  if (c.status === 'unavailable') return `VIES could not be reached on ${date(c.at)}, so VAT was charged.`;
  return `${c.status === 'valid' ? 'Confirmed' : 'Not confirmed'} by VIES on ${date(c.at)}${c.id ? `, consultation number ${c.id}` : ''} (asked as ${c.requester}).`;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * EU VAT identification numbers (pure): member states, number formats, and when a sale to a business can be made
 * under reverse charge. The formats are the ones the European Commission publishes for VIES.
 *
 * Greece writes its numbers with EL, while its country code is GR. Northern Ireland (XI) is not supported: it is in
 * the EU VAT area for goods only, and a delivery there has the country code GB, so an XI number is treated like any
 * other number from outside the EU and VAT is charged as usual.
 */
import { countryCode } from './countries.ts';

/** What follows the country prefix, by ISO country code. */
const FORMATS: Record<string, RegExp> = {
  AT: /^U\d{8}$/, BE: /^[01]\d{9}$/, BG: /^\d{9,10}$/, CY: /^\d{8}[A-Z]$/, CZ: /^\d{8,10}$/, DE: /^\d{9}$/, DK: /^\d{8}$/,
  EE: /^\d{9}$/, ES: /^[A-Z0-9]\d{7}[A-Z0-9]$/, FI: /^\d{8}$/, FR: /^[A-Z0-9]{2}\d{9}$/, GR: /^\d{9}$/, HR: /^\d{11}$/, HU: /^\d{8}$/,
  IE: /^(\d[A-Z0-9+*]\d{5}[A-Z]|\d{7}[A-Z]{2})$/, IT: /^\d{11}$/, LT: /^(\d{9}|\d{12})$/, LU: /^\d{8}$/, LV: /^\d{11}$/, MT: /^\d{8}$/,
  NL: /^[A-Z0-9+*]{12}$/, PL: /^\d{10}$/, PT: /^\d{9}$/, RO: /^\d{2,10}$/, SE: /^\d{12}$/, SI: /^\d{8}$/, SK: /^\d{10}$/,
};

/** The EU member states, as ISO country codes. */
export const EU_COUNTRIES: readonly string[] = Object.keys(FORMATS);
export const isEuCountry = (code: string | null | undefined): boolean => !!code && Object.hasOwn(FORMATS, code);

/** The prefix a country's VAT numbers carry. */
export const vatPrefix = (country: string): string => (country === 'GR' ? 'EL' : country);

export type EuVatNumber = { /** ISO code, so GR for an EL number. */ country: string; /** Without the prefix. */ number: string; /** As written on documents: prefix and number. */ full: string };

/** Spaces, dots, dashes and slashes out, letters up. */
export const cleanVatNumber = (raw: unknown): string => String(raw ?? '').toUpperCase().replace(/[\s.\-/_]+/g, '').slice(0, 40);

/** An EU VAT number with its prefix, or null when it does not have the format of its country. */
export function parseEuVat(raw: unknown): EuVatNumber | null {
  const v = cleanVatNumber(raw);
  const prefix = v.slice(0, 2);
  const country = prefix === 'EL' ? 'GR' : prefix === 'GR' ? '' : prefix;
  const number = v.slice(2);
  return isEuCountry(country) && FORMATS[country].test(number) ? { country, number, full: `${prefix}${number}` } : null;
}

/**
 * The same, for a buyer in `country`: a number typed without its prefix gets that country's. One that starts with two
 * other letters keeps them: it is a number from somewhere else (GB, CH), not a French one without its prefix.
 */
export function parseBuyerVat(raw: unknown, country: string | null | undefined): EuVatNumber | null {
  const code = countryCode(country), typed = cleanVatNumber(raw);
  return parseEuVat(typed) ?? (code && isEuCountry(code) && !/^[A-Z]{2}/.test(typed) ? parseEuVat(vatPrefix(code) + typed) : null);
}

/**
 * Why a sale to a buyer with this VAT number is not under reverse charge, before VIES is asked. Null: everything but
 * the VIES answer is there.
 */
export type NoReverse = 'off' | 'no_number' | 'no_shop_number' | 'outside_eu' | 'same_country' | 'other_country' | 'pickup';

export function reverseBlocked(input: {
  /** VAT is worked out at all (Settings → Taxes). */
  taxed: boolean;
  shop: EuVatNumber | null;
  /** Where the order is delivered, as typed or as a code. */
  buyerCountry: string | null | undefined;
  buyer: EuVatNumber | null;
  /** The buyer collects the order: the goods do not leave the shop's country with this sale. */
  pickup?: boolean;
}): NoReverse | null {
  if (!input.taxed) return 'off';
  if (!input.buyer) return 'no_number';
  if (!input.shop) return 'no_shop_number';
  const to = countryCode(input.buyerCountry);
  if (!isEuCountry(to)) return 'outside_eu';
  if (input.shop.country === to) return 'same_country';
  if (input.buyer.country !== to) return 'other_country';
  if (input.pickup) return 'pickup';
  return null;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Settings → Shipping → Carriers: one JSON value in cms_settings (`carrier_settings`), empty until the shop sets a
 * carrier up. It holds the shop's own sender details, never a buyer's and never a key (lib/secrets.ts holds those).
 */
export interface CarrierSettings {
  /** The address worldwide carriers collect from and print on the label. Country and state are codes. */
  sender: { company: string; name: string; phone: string; email: string; line1: string; line2: string; city: string; state: string; postalCode: string; country: string };
  /** `test`: the carrier's test environment, whose labels are not real. */
  fedex: { enabled: boolean; test: boolean; account: string; handover: 'dropoff' | 'pickup'; format: 'label' | 'a4' };
  ups: { enabled: boolean; test: boolean; account: string };
  dhlExpress: { enabled: boolean; test: boolean; account: string; format: 'label' | 'a4' };
  /** `account`: the customer number (EKP). `part…`: the participation (Teilnahme) per product, usually 01. */
  dhlPaket: { enabled: boolean; test: boolean; account: string; format: 'label' | 'a4'; part: string; partAbroad: string; partSmall: string; partGoods: string };
  parcel: { itemWeightG: number; lengthCm: number; widthCm: number; heightCm: number; description: string };
  novaPoshta: {
    enabled: boolean; city: string; region: string; branch: string; phone: string; senderName: string; payment: 'Cash' | 'NonCash'; format: 'a4' | '100x100';
    /** Looked up at Nova Poshta when the form is saved. */
    cityRef: string; branchRef: string; branchText: string; senderRef: string; senderText: string; contactRef: string; contactText: string;
  };
  inpost: {
    enabled: boolean; organization: string; company: string; email: string; phone: string; street: string; building: string; city: string; postalCode: string;
    /** A locker used only to ask for a price; the price depends on the parcel, not on which locker. */
    quoteLocker: string; sending: '' | 'dispatch_order' | 'parcel_locker'; dropoff: string; format: 'A6' | 'normal';
  };
}

export const CARRIER_DEFAULTS: CarrierSettings = {
  sender: { company: '', name: '', phone: '', email: '', line1: '', line2: '', city: '', state: '', postalCode: '', country: '' },
  fedex: { enabled: false, test: false, account: '', handover: 'dropoff', format: 'label' },
  ups: { enabled: false, test: false, account: '' },
  dhlExpress: { enabled: false, test: false, account: '', format: 'label' },
  dhlPaket: { enabled: false, test: false, account: '', format: 'label', part: '01', partAbroad: '01', partSmall: '01', partGoods: '01' },
  parcel: { itemWeightG: 500, lengthCm: 20, widthCm: 15, heightCm: 8, description: '' },
  novaPoshta: { enabled: false, city: '', region: '', branch: '', phone: '', senderName: '', payment: 'Cash', format: '100x100', cityRef: '', branchRef: '', branchText: '', senderRef: '', senderText: '', contactRef: '', contactText: '' },
  inpost: { enabled: false, organization: '', company: '', email: '', phone: '', street: '', building: '', city: '', postalCode: '', quoteLocker: '', sending: '', dropoff: '', format: 'A6' },
};

/** Keeps only known fields of the right type, so a hand-edited value can't surprise the code that uses it. */
export function parseCarrierSettings(raw: string | null | undefined): CarrierSettings {
  let v: any = {};
  try { v = raw ? JSON.parse(raw) : {}; } catch { /* unreadable: the defaults, everything off */ }
  const pick = <T extends object>(d: T, x: any): T => Object.fromEntries(Object.entries(d).map(([k, def]) => [k, typeof x?.[k] === typeof def ? x[k] : def])) as T;
  return Object.fromEntries(Object.entries(CARRIER_DEFAULTS).map(([k, d]) => [k, pick(d, v?.[k])])) as unknown as CarrierSettings;
}

/** Whole numbers inside what a parcel can be. */
export const PARCEL_RANGES = { itemWeightG: [1, 30_000], sizeCm: [1, 200], weightG: [1, 1_000_000] } as const;
export const inParcelRange = (v: number, [lo, hi]: readonly [number, number]) => Number.isInteger(v) && v >= lo && v <= hi;

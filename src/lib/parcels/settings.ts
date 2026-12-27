// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Settings → Shipping → Carriers: one JSON value in cms_settings (`carrier_settings`), empty until the shop sets a
 * carrier up. It holds the shop's own sender details, never a buyer's and never a key (lib/secrets.ts holds those).
 */
export interface CarrierSettings {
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
  parcel: { itemWeightG: 500, lengthCm: 20, widthCm: 15, heightCm: 8, description: '' },
  novaPoshta: { enabled: false, city: '', region: '', branch: '', phone: '', senderName: '', payment: 'Cash', format: '100x100', cityRef: '', branchRef: '', branchText: '', senderRef: '', senderText: '', contactRef: '', contactText: '' },
  inpost: { enabled: false, organization: '', company: '', email: '', phone: '', street: '', building: '', city: '', postalCode: '', quoteLocker: '', sending: '', dropoff: '', format: 'A6' },
};

/** Keeps only known fields of the right type, so a hand-edited value can't surprise the code that uses it. */
export function parseCarrierSettings(raw: string | null | undefined): CarrierSettings {
  let v: any = {};
  try { v = raw ? JSON.parse(raw) : {}; } catch { /* unreadable: the defaults, everything off */ }
  const pick = <T extends object>(d: T, x: any): T => Object.fromEntries(Object.entries(d).map(([k, def]) => [k, typeof x?.[k] === typeof def ? x[k] : def])) as T;
  return { parcel: pick(CARRIER_DEFAULTS.parcel, v?.parcel), novaPoshta: pick(CARRIER_DEFAULTS.novaPoshta, v?.novaPoshta), inpost: pick(CARRIER_DEFAULTS.inpost, v?.inpost) };
}

/** Whole numbers inside what a parcel can be. */
export const PARCEL_RANGES = { itemWeightG: [1, 30_000], sizeCm: [1, 200], weightG: [1, 1_000_000] } as const;
export const inParcelRange = (v: number, [lo, hi]: readonly [number, number]) => Number.isInteger(v) && v >= lo && v <= hi;

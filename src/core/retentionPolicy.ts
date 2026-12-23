// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * How long buyer details are kept (src/lib/retention.ts runs it, SECURITY.md describes it).
 * The defaults are the privacy plan; Admin → Settings → Privacy & data can change each one, for example
 * for a business that must keep order records longer for its accounts. Values outside a field's range
 * (a hand-edited row) fall back to the default.
 */
export type RetentionPolicy = {
  /** Days after the delivery scan. 0 = keep until erased by hand. */
  afterDeliveryDays: number;
  /** Days after shipping when there is no delivery scan. 0 = keep until erased by hand. */
  afterShippingNoScanDays: number;
  /** Days the name and email stay after an unpaid order closes. 0 = erased with the shipping details. */
  contactAfterCloseDays: number;
  /** Days an invoice that ran out unpaid waits before the order is closed. */
  expiredInvoiceDays: number;
  /** Days the access and activity logs are kept. */
  accessLogDays: number;
};

export const RETENTION_DEFAULTS: RetentionPolicy = {
  afterDeliveryDays: 30,
  afterShippingNoScanDays: 60,
  contactAfterCloseDays: 30,
  expiredInvoiceDays: 7,
  accessLogDays: 365,
};

/** Ten years: long enough for any bookkeeping rule we know of. */
export const RETENTION_MAX_DAYS = 3650;

/** Setting key → [policy field, min, max]. */
export const RETENTION_SETTINGS = {
  retain_delivered_days: ['afterDeliveryDays', 0, RETENTION_MAX_DAYS],
  retain_shipped_days: ['afterShippingNoScanDays', 0, RETENTION_MAX_DAYS],
  retain_closed_contact_days: ['contactAfterCloseDays', 0, RETENTION_MAX_DAYS],
  retain_expired_invoice_days: ['expiredInvoiceDays', 1, 90],
  retain_log_days: ['accessLogDays', 30, RETENTION_MAX_DAYS],
} as const satisfies Record<string, readonly [keyof RetentionPolicy, number, number]>;

export type RetentionSettingKey = keyof typeof RETENTION_SETTINGS;

export function retentionPolicy(s: Partial<Record<RetentionSettingKey, unknown>>): RetentionPolicy {
  const p = { ...RETENTION_DEFAULTS };
  for (const [key, [field, min, max]] of Object.entries(RETENTION_SETTINGS) as [RetentionSettingKey, (typeof RETENTION_SETTINGS)[RetentionSettingKey]][]) {
    const v = s[key];
    if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) p[field] = v;
  }
  return p;
}

/** The live policy, for text that has no settings at hand (the storefront). Set by applySettings. */
export const LIVE_RETENTION: RetentionPolicy = { ...RETENTION_DEFAULTS };
export function applyRetentionSettings(s: Partial<Record<RetentionSettingKey, unknown>>) {
  Object.assign(LIVE_RETENTION, retentionPolicy(s));
}

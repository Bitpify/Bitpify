// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Settings } from '../types';
import storeConfig from 'bitpify-store-config';
import { applyStoreSettings, FILE_SHOP_TZ, FILE_STORE_DESCRIPTION } from '../core/store';
import { LIMITS, LIMIT_RANGES } from '../core/orderLimits';
import { applyPaymentSettings, paymentDefaults } from '../core/paymentPolicy';
import { MAIL, validMailFrom } from '../core/liveMail';
import { DEFAULT_TIP_MAX_PERCENT } from '../core/pwyw';
import { applyRetentionSettings, RETENTION_DEFAULTS } from '../core/retentionPolicy';

/**
 * Unpaid order requests (never invoiced) release their stock after this many
 * hours. 0 turns it off. 48 sits in the 24–48 hour window: long enough to send
 * an invoice by hand when BTCPay was down, short enough that a reserved drop
 * cannot be held indefinitely. Admin → Settings → Privacy can change it.
 */
export const DEFAULT_RESERVED_EXPIRY_HOURS = 48;

export const DEFAULT_SETTINGS: Settings = {
  store_name: storeConfig.store.name,
  contact_email: storeConfig.store.contactEmail,
  ship_domestic_cents: storeConfig.shipping.domesticCents,
  ship_intl_cents: storeConfig.shipping.internationalCents,
  carrier_settings: '',
  carrier_list: '',
  low_stock_threshold: 5,
  announcement: '',
  reserved_expiry_hours: DEFAULT_RESERVED_EXPIRY_HOURS,
  retain_delivered_days: RETENTION_DEFAULTS.afterDeliveryDays,
  retain_shipped_days: RETENTION_DEFAULTS.afterShippingNoScanDays,
  retain_closed_contact_days: RETENTION_DEFAULTS.contactAfterCloseDays,
  retain_expired_invoice_days: RETENTION_DEFAULTS.expiredInvoiceDays,
  retain_log_days: RETENTION_DEFAULTS.accessLogDays,
  require_staff_2fa: 0,
  tax_mode: 'inclusive',
  tax_business: 0,
  tax_vat_number: '',
  email_templates: '',
  email_logo: '',
  email_style: 'light',
  time_zone: FILE_SHOP_TZ,
  store_description: FILE_STORE_DESCRIPTION,
  max_per_piece: LIMITS.maxPerPiece,
  max_open_orders: LIMITS.maxOpenOrdersPerEmail,
  orders_per_ip_hour: LIMITS.maxOrdersPerIpPerHour,
  mail_from: '',
  checkout_ack: '',
  reassurance: '',
  txid_explorer: '',
  storefront_lock: 0,
  storefront_message: '',
  html_cache: 0,
  html_cache_ttl: 60,
  html_cache_version: '',
  ucp_catalog: 0,
  ucp_checkout: 0,
  product_feed: 0,
  storefront_api: 0,
  storefront_origins: '',
  default_language: 'en',
  languages: '',
  language_switcher: 1,
  machine_translation_approval: 0,
  machine_translation_monthly_chars: 500_000,
  abandoned_checkouts: 1,
  phone_policy: 'required',
  tips_enabled: 0,
  store_credit: 0,
  gift_cards: 0,
  api_enabled: 0,
  pos_enabled: 0,
  pos_country: '',
  pos_exchange_days: 0,
  tip_percents: '5,10,15',
  tip_custom: 1,
  tip_max_percent: DEFAULT_TIP_MAX_PERCENT,
  reviews_enabled: 0,
  review_request_days: 7,
  ...paymentDefaults(),
  payment_app: '',
  setup_cards: 0,
  sells: '',
  markets_on: 0,
};

const NUMERIC: (keyof Settings)[] = ['ship_domestic_cents', 'ship_intl_cents', 'low_stock_threshold', 'reserved_expiry_hours', 'retain_delivered_days', 'retain_shipped_days', 'retain_closed_contact_days', 'retain_expired_invoice_days', 'retain_log_days', 'require_staff_2fa', 'max_per_piece', 'max_open_orders', 'orders_per_ip_hour', 'pay_signed_off', 'pay_confirmations', 'pay_invoice_hours', 'pay_overpay_cents', 'pay_auto_invoice', 'pay_grace_minutes', 'pay_reminder_hours', 'storefront_lock', 'abandoned_checkouts', 'reviews_enabled', 'review_request_days', 'html_cache', 'html_cache_ttl', 'ucp_catalog', 'ucp_checkout', 'product_feed', 'storefront_api', 'api_enabled', 'pos_enabled', 'pos_exchange_days', 'language_switcher', 'machine_translation_approval', 'machine_translation_monthly_chars', 'tips_enabled', 'tip_custom', 'tip_max_percent', 'store_credit', 'gift_cards', 'setup_cards', 'tax_business', 'markets_on'];

export async function loadSettings(db: D1Database): Promise<Settings> {
  const s: any = { ...DEFAULT_SETTINGS };
  try {
    const { results } = await db.prepare('SELECT key, value FROM cms_settings').all<{ key: string; value: string }>();
    for (const r of results) {
      if (!(r.key in DEFAULT_SETTINGS)) continue;
      s[r.key] = NUMERIC.includes(r.key as keyof Settings) ? Number(r.value) : r.value;
    }
  } catch (e) {
    console.error('settings unavailable (migrations applied?)', e);
  }
  applySettings(s as Settings);
  return s as Settings;
}

const inRange = (v: number, [lo, hi]: readonly [number, number]) => Number.isInteger(v) && v >= lo && v <= hi;

/**
 * Pushes the saved values that the shared code reads as live values (time zone, SEO description, order limits).
 * A value outside its range, such as from a hand-edited row, is ignored: the file default stays.
 */
export function applySettings(s: Settings) {
  applyStoreSettings(s);
  applyPaymentSettings(s);
  applyRetentionSettings(s);
  MAIL.from = validMailFrom(s.mail_from) ? s.mail_from : '';
  LIMITS.maxPerPiece = inRange(s.max_per_piece, LIMIT_RANGES.maxPerPiece) ? s.max_per_piece : storeConfig.limits.maxPerPiece;
  LIMITS.maxOpenOrdersPerEmail = inRange(s.max_open_orders, LIMIT_RANGES.maxOpenOrdersPerEmail) ? s.max_open_orders : storeConfig.limits.maxOpenOrdersPerEmail;
  LIMITS.maxOrdersPerIpPerHour = inRange(s.orders_per_ip_hour, LIMIT_RANGES.maxOrdersPerIpPerHour) ? s.orders_per_ip_hour : (storeConfig.limits.maxOrdersPerIpPerHour ?? 10);
}


export async function saveSettings(db: D1Database, patch: Partial<Settings>): Promise<void> {
  const stmts = Object.entries(patch)
    .filter(([k]) => k in DEFAULT_SETTINGS)
    .map(([k, v]) =>
      db.prepare('INSERT INTO cms_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, String(v)),
    );
  if (stmts.length) await db.batch(stmts);
}

const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
const DOMESTIC = new Set(storeConfig.shipping.domesticCountries.map(norm));

/** Checkout stores the country as the buyer typed or picked it ("US", "United States"…); match it against the config list. */
export const isDomestic = (country: string | null | undefined) => DOMESTIC.has(norm(country || ''));

export const defaultShipping = (s: Settings, country: string) => (isDomestic(country) ? s.ship_domestic_cents : s.ship_intl_cents);

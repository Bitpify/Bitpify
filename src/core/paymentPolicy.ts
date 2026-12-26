// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Bitcoin payment terms from store.config.ts.
 *
 * The shop uses these numbers for invoices and the pages that explain them.
 * `signedOff` records that the operator reviewed them. The example config
 * leaves it false, so a new shop does not claim the sample terms were
 * approved. `requireSignedPaymentPolicy()` throws until it is true.
 */
import config from 'bitpify-store-config';
import { formatMoney } from './catalog.ts';

export type PaymentPolicy = typeof config.payment;
/** The terms from store.config.ts, as live values: Admin → Settings → Payments saves new ones and loadSettings applies them at the start of each request. */
export const FILE_PAYMENT: Readonly<PaymentPolicy> = { ...config.payment };
export const paymentPolicy: PaymentPolicy = { ...config.payment };

/**
 * The counts the payment app can wait for; every page must say what it really does. BTCPay Server is told a speed policy
 * with each invoice: 0, 1, 2 or 6, and anything from 3 up waits for 6. Bitpify Payments ignores that and waits for the
 * count set in the app itself (1 or more), so there the owner enters the same number here.
 */
export const CONFIRMATION_CHOICES = [0, 1, 2, 6] as const;
const PAYMENTS_CONFIRMATION_CHOICES = [1, 2, 3, 4, 5, 6] as const;
const setsItsOwn = (app: string | undefined) => app === 'opentill';
export const confirmationChoices = (app?: string): readonly number[] => (setsItsOwn(app) ? PAYMENTS_CONFIRMATION_CHOICES : CONFIRMATION_CHOICES);
export const supportedConfirmations = (n: number, app?: string) => (setsItsOwn(app) ? Math.min(6, Math.max(1, n)) : n <= 0 ? 0 : n <= 2 ? n : 6);
paymentPolicy.confirmationsBeforeShipment = supportedConfirmations(paymentPolicy.confirmationsBeforeShipment);

/** Accepted ranges (also the form's min/max). A saved value outside one is ignored and the file value stays. */
export const PAYMENT_RANGES = {
  confirmations: [0, 6],
  invoiceHours: [1, 168],
  overpayCents: [0, 100_000_00],
  graceMinutes: [0, 1440],
  reminderHours: [0, 168],
} as const;

export type SavedPayment = {
  pay_signed_off: number; pay_confirmations: number; pay_invoice_hours: number; pay_overpay_cents: number;
  pay_auto_invoice: number; pay_expiry_stock: string; pay_grace_minutes: number; pay_reminder_hours: number;
};
const within = (v: number, [lo, hi]: readonly [number, number]) => Number.isInteger(v) && v >= lo && v <= hi;

/** Defaults for the admin form: the file's values with the documented defaults for what it leaves out. */
export const paymentDefaults = (): SavedPayment => ({
  pay_signed_off: FILE_PAYMENT.signedOff ? 1 : 0,
  pay_confirmations: supportedConfirmations(FILE_PAYMENT.confirmationsBeforeShipment),
  pay_invoice_hours: FILE_PAYMENT.invoiceExpiryHours,
  pay_overpay_cents: FILE_PAYMENT.overpaymentReturnThresholdCents,
  pay_auto_invoice: FILE_PAYMENT.autoInvoice === false ? 0 : 1,
  pay_expiry_stock: FILE_PAYMENT.expiryStock === 'hold' ? 'hold' : 'release',
  pay_grace_minutes: FILE_PAYMENT.expiryGraceMinutes ?? 60,
  pay_reminder_hours: FILE_PAYMENT.invoiceReminderHours ?? 3,
});

/** `payment_app`: the app the owner chose; '' (not chosen here) is read as BTCPay Server's counts, the stricter ones. */
export function applyPaymentSettings(s: SavedPayment & { payment_app?: string }) {
  const R = PAYMENT_RANGES;
  const f = FILE_PAYMENT;
  paymentPolicy.signedOff = s.pay_signed_off === 1;
  paymentPolicy.confirmationsBeforeShipment = supportedConfirmations(within(s.pay_confirmations, R.confirmations) ? s.pay_confirmations : f.confirmationsBeforeShipment, s.payment_app);
  paymentPolicy.invoiceExpiryHours = within(s.pay_invoice_hours, R.invoiceHours) ? s.pay_invoice_hours : f.invoiceExpiryHours;
  paymentPolicy.overpaymentReturnThresholdCents = within(s.pay_overpay_cents, R.overpayCents) ? s.pay_overpay_cents : f.overpaymentReturnThresholdCents;
  paymentPolicy.autoInvoice = s.pay_auto_invoice !== 0;
  paymentPolicy.expiryStock = s.pay_expiry_stock === 'hold' ? 'hold' : 'release';
  paymentPolicy.expiryGraceMinutes = within(s.pay_grace_minutes, R.graceMinutes) ? s.pay_grace_minutes : (f.expiryGraceMinutes ?? 60);
  paymentPolicy.invoiceReminderHours = within(s.pay_reminder_hours, R.reminderHours) ? s.pay_reminder_hours : (f.invoiceReminderHours ?? 3);
}

export function requireSignedPaymentPolicy(policy: PaymentPolicy = paymentPolicy): PaymentPolicy {
  if (!policy.signedOff) throw new Error('payment.signedOff is false in store.config.ts: sign off the payment terms first.');
  return policy;
}

export function invoiceExpiryMs(policy: PaymentPolicy = paymentPolicy): number {
  return policy.invoiceExpiryHours * 3600_000;
}

/** Omitted `autoInvoice` stays on: checkout creates the BTCPay invoice. */
export function autoInvoiceEnabled(policy: PaymentPolicy = paymentPolicy): boolean {
  return policy.autoInvoice !== false;
}

/** Milliseconds after the invoice at which one reminder goes out, or 0 for none. */
export function invoiceReminderMs(policy: PaymentPolicy = paymentPolicy): number {
  const h = policy.invoiceReminderHours ?? 3;
  if (!Number.isFinite(h) || h <= 0 || h >= policy.invoiceExpiryHours) return 0;
  return Math.round(h * 3600_000);
}

export type ExpiryRelease = { release: boolean; graceMs: number };

/**
 * What to do when BTCPay reports an unpaid invoice Expired or Invalid.
 * Omitted `expiryStock` releases stock. Omitted grace waits 60 minutes,
 * so a payment that lands as the invoice expires can still complete the order.
 */
export function expiryReleasePolicy(policy: PaymentPolicy = paymentPolicy): ExpiryRelease {
  const minutes = policy.expiryGraceMinutes;
  const graceMinutes = minutes == null || !Number.isFinite(minutes) || minutes < 0 ? 60 : Math.floor(minutes);
  return { release: policy.expiryStock !== 'hold', graceMs: graceMinutes * 60_000 };
}

export const policyCountLabel = (count: number, singular: string, plural: string) => `${count} ${count === 1 ? singular : plural}`;

export const overpaymentThresholdLabel = (policy: PaymentPolicy = paymentPolicy) => formatMoney(policy.overpaymentReturnThresholdCents);

/** The invoiced BTC amount does not move during the payment window. */
export function invoiceRateHoldSentence(policy: PaymentPolicy = paymentPolicy): string {
  const window = policyCountLabel(policy.invoiceExpiryHours, 'hour', 'hours');
  return `The BTC amount in that invoice is fixed for ${window}.`;
}

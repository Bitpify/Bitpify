// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPaymentSettings, confirmationChoices, FILE_PAYMENT, paymentDefaults, paymentPolicy, invoiceReminderMs, expiryReleasePolicy, autoInvoiceEnabled } from '../src/core/paymentPolicy.ts';
import { validMailFrom } from '../src/core/liveMail.ts';
import { parseReassurance } from '../src/core/store.ts';

test('saved payment terms become the live policy', () => {
  applyPaymentSettings({ ...paymentDefaults(), pay_confirmations: 2, pay_invoice_hours: 24, pay_auto_invoice: 0, pay_expiry_stock: 'hold', pay_grace_minutes: 5, pay_reminder_hours: 6, pay_overpay_cents: 700, pay_signed_off: 1 });
  assert.equal(paymentPolicy.confirmationsBeforeShipment, 2);
  // 3 to 5 cannot be asked of the payment app, which waits for 6: the shop must say 6.
  for (const n of [3, 5]) { applyPaymentSettings({ ...paymentDefaults(), pay_confirmations: n }); assert.equal(paymentPolicy.confirmationsBeforeShipment, 6); }
  applyPaymentSettings({ ...paymentDefaults(), pay_confirmations: 2, pay_invoice_hours: 24, pay_auto_invoice: 0, pay_expiry_stock: 'hold', pay_grace_minutes: 5, pay_reminder_hours: 6, pay_overpay_cents: 700, pay_signed_off: 1 });
  assert.equal(paymentPolicy.invoiceExpiryHours, 24);
  assert.equal(autoInvoiceEnabled(), false);
  assert.equal(expiryReleasePolicy().release, false);
  assert.equal(invoiceReminderMs(), 6 * 3600_000);
  assert.equal(paymentPolicy.overpaymentReturnThresholdCents, 700);
});

test('confirmations: Bitpify Payments waits for the exact number, BTCPay Server only for 0, 1, 2 or 6', () => {
  const shown = (n: number, app?: string) => { applyPaymentSettings({ ...paymentDefaults(), pay_confirmations: n, payment_app: app }); return paymentPolicy.confirmationsBeforeShipment; };
  assert.deepEqual([0, 1, 2, 3, 5, 6].map((n) => shown(n, 'opentill')), [1, 1, 2, 3, 5, 6]);
  for (const app of ['btcpay', '', undefined]) assert.deepEqual([0, 1, 2, 3, 5, 6].map((n) => shown(n, app)), [0, 1, 2, 6, 6, 6]);
  assert.deepEqual(confirmationChoices('btcpay'), [0, 1, 2, 6]);
  assert.deepEqual(confirmationChoices('opentill'), [1, 2, 3, 4, 5, 6]);
  applyPaymentSettings(paymentDefaults());
});

test('out-of-range payment values keep the file default', () => {
  applyPaymentSettings({ ...paymentDefaults(), pay_confirmations: 99, pay_invoice_hours: 0, pay_overpay_cents: -1, pay_grace_minutes: 99999, pay_reminder_hours: 1000 });
  assert.equal(paymentPolicy.confirmationsBeforeShipment, FILE_PAYMENT.confirmationsBeforeShipment);
  assert.equal(paymentPolicy.invoiceExpiryHours, FILE_PAYMENT.invoiceExpiryHours);
  assert.equal(paymentPolicy.overpaymentReturnThresholdCents, FILE_PAYMENT.overpaymentReturnThresholdCents);
  applyPaymentSettings(paymentDefaults());
  assert.equal(paymentPolicy.signedOff, !!FILE_PAYMENT.signedOff);
});

test('sender addresses: plain or named, never a header injection or a second recipient', () => {
  for (const ok of ['orders@example.com', 'Example Shop <orders@example.com>']) assert.equal(validMailFrom(ok), true, ok);
  for (const bad of ['', 'a@example.com, b@example.com', 'x <a@example.com>\r\nBcc: z@example.com', '<a@example.com>', 'no-at-sign', 'Shop <a@b>']) assert.equal(validMailFrom(bad), false, JSON.stringify(bad));
});

test('"Why shop with us" points: bounded, and links must be on-site or https', () => {
  assert.equal(parseReassurance(''), null);
  assert.deepEqual(parseReassurance('[{"title":"A","text":"B"}]'), [{ title: 'A', text: 'B' }]);
  assert.deepEqual(parseReassurance('[{"title":"A","text":"B","link":{"href":"/pay-with-bitcoin","label":"How"}}]')?.[0].link, { href: '/pay-with-bitcoin', label: 'How' });
  for (const bad of ['not json', '[]', '[{"title":"A"}]', '[{"title":"A","text":"B","link":{"href":"javascript:alert(1)","label":"x"}}]', '[{"title":"A","text":"B","link":{"href":"//evil.com","label":"x"}}]', JSON.stringify(Array.from({ length: 5 }, () => ({ title: 'a', text: 'b' })))]) assert.equal(parseReassurance(bad), null, bad);
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { RETENTION_DEFAULTS, RETENTION_MAX_DAYS, RETENTION_SETTINGS, retentionPolicy } from "../src/core/retentionPolicy.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";

test("the default settings are the privacy plan", () => {
  assert.deepEqual(retentionPolicy(DEFAULT_SETTINGS), RETENTION_DEFAULTS);
  assert.deepEqual(RETENTION_DEFAULTS, { afterDeliveryDays: 30, afterShippingNoScanDays: 60, contactAfterCloseDays: 30, expiredInvoiceDays: 7, accessLogDays: 365 });
  for (const key of Object.keys(RETENTION_SETTINGS)) assert.ok(key in DEFAULT_SETTINGS, key);
});

test("a shop can keep records longer, up to ten years, or until erased by hand", () => {
  const p = retentionPolicy({ retain_delivered_days: 0, retain_shipped_days: RETENTION_MAX_DAYS, retain_closed_contact_days: 90, retain_log_days: 3650 });
  assert.equal(p.afterDeliveryDays, 0);
  assert.equal(p.afterShippingNoScanDays, 3650);
  assert.equal(p.contactAfterCloseDays, 90);
  assert.equal(p.accessLogDays, 3650);
});

test("values outside a field's range fall back to the default", () => {
  const p = retentionPolicy({ retain_delivered_days: 3651, retain_shipped_days: -1, retain_expired_invoice_days: 0, retain_log_days: 7, retain_closed_contact_days: 1.5 });
  assert.deepEqual(p, RETENTION_DEFAULTS);
});

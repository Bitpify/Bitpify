// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanBarcode, isGtin, marginOf, saleOf } from "../src/core/pricing.ts";

test("saleOf only reports a real discount", () => {
  assert.deepEqual(saleOf(8000, 10000), { wasCents: 10000, percentOff: 20 });
  assert.equal(saleOf(10000, 10000), null);
  assert.equal(saleOf(10000, 9000), null);
  assert.equal(saleOf(10000, null), null);
  assert.equal(saleOf(10000, undefined), null);
});

test("marginOf computes profit and margin", () => {
  assert.deepEqual(marginOf(10000, 6000), { profitCents: 4000, marginPercent: 40 });
  assert.equal(marginOf(10000, null), null);
  assert.equal(marginOf(0, 100), null);
});

test("barcodes are cleaned and GTINs recognised", () => {
  assert.equal(cleanBarcode(" 4006-381 333931 "), "4006381333931");
  assert.equal(isGtin("4006381333931"), true);
  assert.equal(isGtin("12345678"), true);
  assert.equal(isGtin("123"), false);
  assert.equal(isGtin("ABC-1"), false);
});

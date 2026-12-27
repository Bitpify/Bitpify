// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import test from "node:test";
import { resolveKey, rowToProduct, satsToCents, withBtcPrices } from "../src/core/catalog.ts";
import { btcScale, formatBtc, formatBtcShort, parseBtc, satsToInput } from "../src/lib/btcRate.ts";

const row = (over: Record<string, unknown> = {}) => ({
  slug: "coin", name: "Coin", price_cents: 100_000_000, description: "", status: "active" as const, sort_key: 0, mintage: null, weight_g: null,
  specs: "[]", images: "[]", created_at: 0, updated_at: 0, ...over,
});

test("BTC amounts: parsed to sats, shown without trailing zeros", () => {
  assert.equal(parseBtc("1"), 100_000_000);
  assert.equal(parseBtc("0.0042"), 420_000);
  assert.equal(parseBtc("0,00000001"), 1);
  for (const bad of ["", "abc", "0.000000001", "-1", "21000001", "1e3"]) assert.equal(parseBtc(bad), null, bad);
  assert.equal(formatBtc(100_000_000), "1 BTC");
  assert.equal(formatBtc(420_000), "0.0042 BTC");
  assert.equal(formatBtc(329_481), "0.00329481 BTC");
  assert.equal(satsToInput(100_000_000), "1");
  assert.equal(satsToInput(420_000), "0.0042");
});

test("short BTC amounts: at most 4 decimals, and a small amount never reads as zero", () => {
  assert.equal(formatBtcShort(1_240_460), "0.0124 BTC");
  assert.equal(formatBtcShort(413_480), "0.0041 BTC");
  assert.equal(formatBtcShort(100_000_000), "1 BTC");
  assert.equal(formatBtcShort(123_456_789_000), "1,234.5679 BTC");
  assert.equal(formatBtcShort(0), "0 BTC");
  assert.equal(formatBtcShort(10_000), "0.0001 BTC");
  assert.equal(formatBtcShort(9_999), "<0.0001 BTC");
  assert.equal(formatBtcShort(-413_480), "−0.0041 BTC");
});

test("a BTC chart scale never repeats a label: tiny amounts are in sats", () => {
  for (const step of [10, 2_500, 9_999, 10_000, 12_500, 429_969]) {
    const f = btcScale(step * 3);
    assert.equal(new Set([0, 1, 2, 3].map((i) => f(step * i))).size, 4, String(step));
  }
  assert.equal(btcScale(15_000)(5_000), "5,000 sats");
  assert.equal(btcScale(0)(0), "0 BTC");
});

test("a product priced in BTC keeps its BTC price and gets a store-currency price at the rate", async () => {
  const p = rowToProduct(row({ price_unit: "btc", compare_at_cents: 120_000_000 }));
  assert.equal(p.priceUnit, "btc");
  await withBtcPrices([p], 90_000);
  assert.equal(p.priceSats, 100_000_000);
  assert.equal(p.priceCents, 9_000_000);
  assert.equal(p.compareAtCents, 10_800_000);
  assert.equal(p.minPriceCents, 9_000_000);
  assert.equal(resolveKey(p, "coin")?.priceCents, 9_000_000);
  // The BTC price doesn't move with the rate; the store-currency one does.
  const q = rowToProduct(row({ price_unit: "btc" }));
  await withBtcPrices([q], 45_000);
  assert.equal(q.priceSats, 100_000_000);
  assert.equal(q.priceCents, 4_500_000);
  assert.equal(satsToCents(1, 90_000), 0);
});

test("without a rate a BTC-priced product can't be bought; store-currency products are untouched", async () => {
  const p = rowToProduct(row({ price_unit: "btc" }));
  const f = rowToProduct(row({ slug: "bar", price_cents: 5900 }));
  await withBtcPrices([p, f], null);
  assert.equal(p.unpriced, true);
  assert.equal(p.priceCents, 0);
  assert.equal(resolveKey(p, "coin"), null);
  assert.equal(f.priceUnit, "fiat");
  assert.equal(f.priceCents, 5900);
  assert.equal(resolveKey(f, "bar")?.priceCents, 5900);
});

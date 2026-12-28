// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanRule, collectionProducts, matchesRule, type Collection } from "../src/core/collections.ts";
import type { Product } from "../src/core/catalog.ts";

const product = (slug: string, over: Partial<Product> = {}): Product => ({
  slug, name: slug.replace(/-/g, " "), priceCents: 1000, description: "", status: "active", sortKey: 0, mintage: null, weightG: null, specs: [], images: [], image: null,
  tags: [], productType: "", seoTitle: "", seoDescription: "", preorderNote: "", depositPct: 0, minQty: 1, qtyStep: 1, maxQty: null, companyOnly: false, vendor: "", compareAtCents: null, costCents: null, barcode: "", options: [], variants: [], minPriceCents: 1000, maxPriceCents: 1000, createdAt: 0, updatedAt: 0, priceUnit: "fiat", unpriced: false, priceSats: null, compareAtSats: null, kind: "physical", downloadDays: 30, downloadLimit: 5, licenseKeys: false, pwyw: null, perBtc: null, ...over,
});
const bar = product("silver-bar", { tags: ["silver", "bars"], productType: "Bar", minPriceCents: 5900, mintage: 500, createdAt: 2 });
const chip = product("gold-chip", { tags: ["gold"], productType: "Chip", minPriceCents: 24900, mintage: 100, createdAt: 3 });
const round = product("silver-round", { tags: ["silver"], productType: "Round", minPriceCents: 3900, createdAt: 1 });
const all = [bar, chip, round];
const col = (over: Partial<Collection>): Collection => ({
  handle: "c", title: "C", description: "", image: null, kind: "automated", rules: [], match: "all", sort: "title", status: "active", sortKey: 0, seoTitle: "", seoDescription: "", productSlugs: [], ...over,
});

test("rules that don't fit are refused", () => {
  assert.equal(cleanRule({ field: "price", op: "contains", value: "1" }), null, "text operator on a number");
  assert.equal(cleanRule({ field: "title", op: "gt", value: "a" }), null, "number operator on text");
  assert.equal(cleanRule({ field: "tag", op: "contains", value: "x" }), null, "tags are equal / not equal only");
  assert.equal(cleanRule({ field: "price", op: "gt", value: "abc" }), null, "a number field needs a number");
  assert.equal(cleanRule({ field: "body", op: "equals", value: "x" }), null, "unknown field");
  assert.equal(cleanRule({ field: "title", op: "equals", value: "   " }), null, "empty value");
  assert.deepEqual(cleanRule({ field: "price", op: "lt", value: "99.50" }), { field: "price", op: "lt", value: "99.50" });
});

test("each rule kind matches as Shopify's do", () => {
  assert.equal(matchesRule(bar, { field: "tag", op: "equals", value: "Silver" }, 5), true, "tags ignore case");
  assert.equal(matchesRule(chip, { field: "tag", op: "not_equals", value: "silver" }, 5), true);
  assert.equal(matchesRule(bar, { field: "type", op: "equals", value: "bar" }, 5), true);
  assert.equal(matchesRule(bar, { field: "title", op: "starts_with", value: "silver" }, 5), true);
  assert.equal(matchesRule(round, { field: "title", op: "ends_with", value: "round" }, 5), true);
  assert.equal(matchesRule(chip, { field: "title", op: "not_contains", value: "silver" }, 5), true);
  assert.equal(matchesRule(bar, { field: "price", op: "lt", value: "60" }, 5), true, "price compares in currency units");
  assert.equal(matchesRule(chip, { field: "price", op: "gt", value: "248.99" }, 5), true);
  assert.equal(matchesRule(chip, { field: "price", op: "equals", value: "249" }, 5), true);
  assert.equal(matchesRule(bar, { field: "stock", op: "gt", value: "0" }, 0), false);
  assert.equal(matchesRule(round, { field: "mintage", op: "lt", value: "1000" }, 5), false, "no mintage never matches a comparison");
});

test("automated collections: all or any condition, sorted; manual collections keep their order", () => {
  const silverCheap = col({ rules: [{ field: "tag", op: "equals", value: "silver" }, { field: "price", op: "lt", value: "50" }], sort: "price-asc" });
  assert.deepEqual(collectionProducts(silverCheap, all, {}).map((p) => p.slug), ["silver-round"]);
  assert.deepEqual(collectionProducts({ ...silverCheap, match: "any" }, all, {}).map((p) => p.slug), ["silver-round", "silver-bar"]);
  assert.deepEqual(collectionProducts(col({ rules: [{ field: "tag", op: "equals", value: "silver" }], sort: "newest" }), all, {}).map((p) => p.slug), ["silver-bar", "silver-round"]);
  assert.deepEqual(collectionProducts(col({ rules: [{ field: "type", op: "not_equals", value: "x" }], sort: "best-selling" }), all, {}, { "gold-chip": 9, "silver-round": 3 }).map((p) => p.slug), ["gold-chip", "silver-round", "silver-bar"]);
  assert.deepEqual(collectionProducts(col({ rules: [] }), all, {}), [], "an automated collection without rules is empty");
  const manual = col({ kind: "manual", productSlugs: ["silver-round", "missing", "gold-chip"], sort: "manual" });
  assert.deepEqual(collectionProducts(manual, all, {}).map((p) => p.slug), ["silver-round", "gold-chip"], "hand order; unknown or inactive slugs skipped");
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPriceRules, productOffers, rowToRule, tierPrice, type PriceRule } from "../src/core/priceRules.ts";
import type { CartLine } from "../src/core/discounts.ts";

const rule = (over: Partial<PriceRule> = {}): PriceRule => ({
  id: 1, title: "Bulk", segmentId: null, catalogId: null, targets: { kind: "all", ids: [] }, valueKind: "percent",
  tiers: [{ qty: 5, value: 10 }, { qty: 10, value: 20 }], minOrderCents: 0, allowDiscounts: true, active: true, ...over,
});
const line = (slug: string, unitCents: number, quantity: number, key = slug, collections: string[] = []): CartLine => ({ key, slug, unitCents, quantity, collections });
const NONE = new Set<string>();

test("the highest tier reached applies; below the first nothing changes", () => {
  assert.equal(applyPriceRules([line("a", 1000, 4)], [rule()], NONE).breakCents, 0);
  assert.equal(applyPriceRules([line("a", 1000, 5)], [rule()], NONE).breakCents, 500);
  const r = applyPriceRules([line("a", 1000, 12)], [rule()], NONE);
  assert.equal(r.breakCents, 2400);
  assert.equal(r.lines[0].unitCents, 800);
});

test("variants of one product count together; different products don't", () => {
  assert.equal(applyPriceRules([line("a", 1000, 3, "a:1"), line("a", 2000, 2, "a:2")], [rule()], NONE).breakCents, 300 + 400);
  assert.equal(applyPriceRules([line("a", 1000, 3), line("b", 1000, 2)], [rule()], NONE).breakCents, 0);
});

test("rules don't stack: each line gets the lowest price, and each rule's saving is reported once", () => {
  const rules = [rule(), rule({ id: 2, title: "Silver", valueKind: "fixed", targets: { kind: "products", ids: ["a"] }, tiers: [{ qty: 1, value: 700 }] })];
  const r = applyPriceRules([line("a", 1000, 10), line("b", 1000, 10)], rules, NONE);
  assert.deepEqual(r.breaks.map((b) => [b.title, b.amountCents]), [["Silver", 3000], ["Bulk", 2000]]);
  assert.equal(r.breakCents, 5000);
});

test("a segment rule needs membership; a disabled one never applies", () => {
  const wholesale = rule({ segmentId: "s1", tiers: [{ qty: 1, value: 30 }] });
  assert.equal(applyPriceRules([line("a", 1000, 1)], [wholesale], NONE).breakCents, 0);
  assert.equal(applyPriceRules([line("a", 1000, 1)], [wholesale], new Set(["s1"])).breakCents, 300);
  assert.equal(applyPriceRules([line("a", 1000, 9)], [rule({ active: false })], NONE).breakCents, 0);
});

test("the minimum order is measured at normal prices", () => {
  const r = rule({ minOrderCents: 10_000, tiers: [{ qty: 1, value: 50 }] });
  assert.equal(applyPriceRules([line("a", 1000, 9)], [r], NONE).breakCents, 0);
  assert.equal(applyPriceRules([line("a", 1000, 10)], [r], NONE).breakCents, 5000);
});

test("collections, and lines that discounts may not touch", () => {
  const r = rule({ targets: { kind: "collections", ids: ["silver"] }, allowDiscounts: false });
  const out = applyPriceRules([line("a", 1000, 5, "a", ["silver"]), line("b", 1000, 5)], [r], NONE);
  assert.equal(out.breakCents, 500);
  assert.deepEqual([...out.noDiscount], ["a"]);
});

test("a price is never raised, and percent rounds in the shop's favour", () => {
  assert.equal(tierPrice({ valueKind: "fixed" }, { qty: 1, value: 2000 }, 1500), 1500);
  assert.equal(tierPrice({ valueKind: "percent" }, { qty: 1, value: 15 }, 999), 850);
});

test("unreadable stored targets match nothing, and bad tiers are dropped", () => {
  const r = rowToRule({ id: 1, title: "x", segment_id: null, targets: "{", value_kind: "percent", tiers: '[{"qty":0,"value":5},{"qty":2,"value":5}]', min_order_cents: 0, allow_discounts: 1, active: 1 });
  assert.deepEqual(r.targets, { kind: "products", ids: [] });
  assert.deepEqual(r.tiers, [{ qty: 2, value: 5 }]);
});

test("the product page lists only the rules this visitor can get", () => {
  const rules = [rule(), rule({ id: 2, title: "Members", segmentId: "s1" }), rule({ id: 3, targets: { kind: "products", ids: ["b"] } })];
  assert.deepEqual(productOffers({ slug: "a", collections: [] }, rules, NONE).map((o) => o.title), ["Bulk"]);
  assert.deepEqual(productOffers({ slug: "a", collections: [] }, rules, new Set(["s1"])).map((o) => o.title), ["Bulk", "Members"]);
});

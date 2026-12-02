// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseDiscounts, describe, discountStatus, evaluate, normalizeCode, CODE_RE, type CartLine, type Discount } from "../src/core/discounts.ts";
import { fromTzInput, resolveShopTz, toTzInput } from "../src/core/time.ts";

const NOW = Date.UTC(2026, 10, 22, 12);
const disc = (over: Partial<Discount>): Discount => ({
  id: 1, method: "code", code: "SAVE10", title: "SAVE10", type: "order", valueKind: "percent", value: 10,
  targets: { kind: "all", ids: [] }, buyTargets: { kind: "all", ids: [] }, buyQty: 1, getQty: 1, maxUsesPerOrder: null,
  minKind: "none", minValue: 0, usageLimit: null, oncePerCustomer: false, startsAt: NOW - 1000, endsAt: null, active: true, ...over,
});
const line = (slug: string, unitCents: number, quantity = 1, collections: string[] = []): CartLine => ({ key: slug, slug, quantity, unitCents, collections });
const cart = [line("silver-bar", 5900, 2, ["silver"]), line("gold-chip", 24900, 1, ["gold"])]; // 36700

const amount = (d: Discount, lines = cart) => {
  const r = evaluate(d, lines, NOW);
  return r.ok ? r.amountCents : r.reason;
};

test("codes are normalised and checked", () => {
  assert.equal(normalizeCode("  save 10 "), "SAVE10");
  assert.equal(CODE_RE.test("AB"), false);
  assert.equal(CODE_RE.test("BLACK-FRIDAY_26"), true);
  assert.equal(CODE_RE.test("NO;DROP"), false);
});

test("order discounts: percent rounds down, fixed is capped at the subtotal", () => {
  assert.equal(amount(disc({ value: 10 })), 3670);
  assert.equal(amount(disc({ value: 15 }), [line("a", 999)]), 149, "149.85 → 149");
  assert.equal(amount(disc({ valueKind: "fixed", value: 2000 })), 2000);
  assert.equal(amount(disc({ valueKind: "fixed", value: 999_999 })), 36700);
});

test("product discounts only touch their targets", () => {
  assert.equal(amount(disc({ type: "products", value: 50, targets: { kind: "collections", ids: ["silver"] } })), 5900);
  assert.equal(amount(disc({ type: "products", value: 20, targets: { kind: "products", ids: ["gold-chip"] } })), 4980);
  assert.equal(amount(disc({ type: "products", valueKind: "fixed", value: 1000, targets: { kind: "products", ids: ["silver-bar"] } })), 1000, "fixed comes off once");
  assert.match(String(amount(disc({ type: "products", value: 10, targets: { kind: "products", ids: ["nope"] } }))), /doesn’t apply/);
});

test("buy X get Y: the cheapest qualifying units are discounted", () => {
  const lines = [line("a", 3000, 1), line("b", 2000, 1), line("c", 1000, 1)];
  assert.equal(amount(disc({ type: "bxgy", buyQty: 2, getQty: 1, value: 100 }), lines), 1000, "buy 2 get the 10.00 one free");
  assert.equal(amount(disc({ type: "bxgy", buyQty: 1, getQty: 1, value: 50, maxUsesPerOrder: null }), lines), 500, "one use: the 30.00 one pays, the 10.00 one is half off");
  const four = [line("a", 1000, 4)];
  assert.equal(amount(disc({ type: "bxgy", buyQty: 1, getQty: 1, value: 100, maxUsesPerOrder: 2 }), four), 2000, "two uses");
  assert.match(String(amount(disc({ type: "bxgy", buyQty: 2, getQty: 1 }), [line("a", 1000, 2)])), /Add 3/);
  // Buy from silver, get gold at 25% off.
  const d = disc({ type: "bxgy", buyQty: 2, getQty: 1, value: 25, buyTargets: { kind: "collections", ids: ["silver"] }, targets: { kind: "collections", ids: ["gold"] } });
  assert.equal(amount(d), 6225);
  assert.match(String(amount(d, [line("gold-chip", 24900, 3, ["gold"])])), /qualifying/);
});

test("minimums, dates and limits", () => {
  assert.match(String(amount(disc({ minKind: "amount", minValue: 50_000 }))), /Spend/);
  assert.equal(amount(disc({ minKind: "amount", minValue: 36_700 })), 3670, "exactly the minimum counts");
  assert.match(String(amount(disc({ minKind: "quantity", minValue: 4 }))), /Add 4/);
  assert.equal(amount(disc({ minKind: "quantity", minValue: 3 })), 3670);
  assert.match(String(amount(disc({ startsAt: NOW + 1 }))), /isn’t active yet/);
  assert.match(String(amount(disc({ endsAt: NOW }))), /ended/);
  assert.match(String(amount(disc({ active: false }))), /ended/);
  assert.equal(discountStatus(disc({ startsAt: NOW + 1 }), NOW), "scheduled");
  const r = evaluate(disc({ usageLimit: 3 }), cart, NOW, { total: 3, byEmail: false });
  assert.equal(r.ok, false);
  const once = evaluate(disc({ oncePerCustomer: true }), cart, NOW, { total: 1, byEmail: true });
  assert.equal(once.ok ? "" : once.reason, "You’ve already used this discount.");
});

test("one amount discount wins; free shipping stacks", () => {
  const auto5 = disc({ id: 2, method: "automatic", code: null, title: "Auto 5", value: 5 });
  const code10 = disc({ id: 3 });
  const ship = disc({ id: 4, method: "automatic", code: null, title: "Free ship", type: "shipping" });
  const all = [auto5, code10, ship];
  const none = chooseDiscounts(all, null, cart, NOW);
  assert.equal(none.amount?.discount.id, 2);
  assert.equal(none.shipping?.discount.id, 4);
  const withCode = chooseDiscounts(all, "SAVE10", cart, NOW);
  assert.equal(withCode.amount?.discount.id, 3, "the bigger one");
  assert.equal(withCode.amount?.amountCents, 3670);
  assert.equal(withCode.codeError, null);
  const weak = chooseDiscounts([disc({ id: 5, method: "automatic", code: null, value: 20 }), code10], "SAVE10", cart, NOW);
  assert.equal(weak.amount?.discount.id, 5, "the automatic discount saves more, so it stays");
  assert.match(String(weak.codeError), /can’t be combined with SAVE10|which saves more/, "and the buyer is told the code wasn't used");
  assert.equal(chooseDiscounts(all, "NOPE", cart, NOW).codeError, "This code isn’t valid.");
  assert.match(String(chooseDiscounts([disc({ minKind: "amount", minValue: 99_999_00 })], "SAVE10", cart, NOW).codeError), /Spend/);
});

test("descriptions read like Shopify's", () => {
  assert.equal(describe(disc({})), "10% off the order");
  assert.equal(describe(disc({ type: "bxgy", buyQty: 2, getQty: 1, value: 100 })), "Buy 2, get 1 free");
  assert.equal(describe(disc({ type: "shipping" })), "Free shipping");
});

test("admin dates round-trip in the shop time zone", () => {
  assert.equal(resolveShopTz(""), "UTC");
  assert.equal(resolveShopTz("  UTC  "), "UTC");
  assert.equal(resolveShopTz("Europe/Berlin"), "Europe/Berlin");
  assert.throws(() => resolveShopTz("Not/AZone"), /IANA/);
  const ms = Date.UTC(2026, 6, 1, 9, 30);
  assert.equal(toTzInput(ms), "2026-07-01T09:30", "the default zone is UTC");
  assert.equal(fromTzInput("2026-07-01T09:30"), ms);
  assert.equal(toTzInput(ms, "Europe/Berlin"), "2026-07-01T11:30");
  assert.equal(fromTzInput("2026-07-01T11:30", "Europe/Berlin"), ms);
  assert.equal(fromTzInput("tomorrow"), null);
});

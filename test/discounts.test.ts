// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { canCombine, capDiscounts, chooseDiscounts, describe, discountStatus, evaluate, normalizeCode, orderDiscounts, CODE_RE, type CartLine, type Discount } from "../src/core/discounts.ts";
import { parseCodes } from "../src/core/placeOrder.ts";
import { fromTzInput, resolveShopTz, toTzInput } from "../src/core/time.ts";

const NOW = Date.UTC(2026, 10, 22, 12);
const NONE = { product: false, order: false, shipping: false };
const ALL = { product: true, order: true, shipping: true };
const SHIPS = { ...NONE, shipping: true };
const disc = (over: Partial<Discount>): Discount => ({
  // What the migration gives an existing discount.
  combines: over.type === "shipping" ? { product: true, order: true, shipping: false } : SHIPS,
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

const pick = (all: Discount[], codes: string[], lines = cart, shipping: number | null = null) => {
  const r = chooseDiscounts(all, codes, lines, NOW, {}, shipping);
  return { ...r, got: Object.fromEntries(r.applied.map((a) => [a.discount.id, a.amountCents])), message: r.errors[0]?.message ?? null };
};
const auto = (id: number, over: Partial<Discount>) => disc({ id, method: "automatic", code: null, title: `Auto ${id}`, ...over });
const coded = (id: number, code: string, over: Partial<Discount>) => disc({ id, code, title: code, ...over });

test("without combining, one amount discount wins and free shipping stacks, as before", () => {
  const auto5 = auto(2, { value: 5 });
  const code10 = disc({ id: 3 });
  const ship = auto(4, { type: "shipping" });
  const all = [auto5, code10, ship];
  assert.deepEqual(pick(all, []).got, { 2: 1835, 4: 0 });
  const withCode = pick(all, ["SAVE10"]);
  assert.deepEqual(withCode.got, { 3: 3670, 4: 0 }, "the bigger one");
  assert.equal(withCode.message, null);
  const weak = pick([auto(5, { value: 20 }), code10], ["SAVE10"]);
  assert.deepEqual(weak.got, { 5: 7340 }, "the automatic discount saves more, so it stays");
  assert.match(String(weak.message), /can’t be combined with Auto 5, which saves more/, "and the buyer is told the code wasn't used");
  assert.equal(pick(all, ["NOPE"]).message, "This code isn’t valid.");
  assert.match(String(pick([disc({ minKind: "amount", minValue: 99_999_00 })], ["SAVE10"]).message), /Spend/);
  assert.deepEqual(pick([auto(2, { value: 10 }), coded(3, "TIE", { value: 10 })], ["TIE"]).got, { 3: 3670 }, "a code wins a tie");
  assert.deepEqual(pick([auto(2, { value: 10 }), auto(3, { value: 10 })], []).got, { 2: 3670 }, "else the oldest");
});

test("two discounts combine only when both allow it", () => {
  const a = coded(1, "A", { combines: { ...NONE, order: true } });
  const oneSided = coded(2, "B", { value: 5, combines: NONE });
  assert.equal(canCombine(a, oneSided), false);
  assert.deepEqual(pick([a, oneSided], ["A", "B"]).got, { 1: 3670 });
  assert.match(String(pick([a, oneSided], ["A", "B"]).message), /can’t be combined with A/);
  const both = coded(2, "B", { value: 5, combines: { ...NONE, order: true } });
  assert.deepEqual(pick([a, both], ["A", "B"]).got, { 1: 3670, 2: 1835 }, "order discounts each on the same subtotal, not compounded");
  assert.equal(canCombine(auto(1, { type: "shipping", combines: ALL }), auto(2, { type: "shipping", combines: ALL })), false, "never two free shippings");
});

test("product discounts come first; the order discount is on what is left", () => {
  const product = auto(1, { type: "products", value: 50, targets: { kind: "products", ids: ["silver-bar"] }, combines: ALL }); // 5900 off
  const order = auto(2, { value: 10, combines: ALL });
  assert.deepEqual(pick([order, product], []).got, { 1: 5900, 2: 3080 }, "10% of 36700 - 5900");
  const fixed = auto(2, { valueKind: "fixed", value: 35_000, combines: ALL });
  const r = pick([fixed, product], []);
  assert.deepEqual(r.got, { 1: 5900, 2: 30800 }, "never below zero");
  assert.deepEqual(pick([auto(2, { valueKind: "fixed", value: 999_999, combines: ALL }), product], []).got, { 2: 36700 }, "a discount that adds nothing is not used up");
});

test("at most one product discount per line", () => {
  const all10 = auto(1, { type: "products", value: 10, combines: ALL });
  const gold40 = auto(2, { type: "products", value: 40, targets: { kind: "products", ids: ["gold-chip"] }, combines: ALL });
  // The gold chip takes 40%, not 40% and 10%; the silver bars still get the 10%.
  assert.deepEqual(pick([all10, gold40], []).got, { 1: 1180, 2: 9960 });
  const also = auto(3, { type: "products", value: 30, targets: { kind: "products", ids: ["gold-chip"] }, combines: ALL });
  assert.deepEqual(pick([gold40, also], []).got, { 2: 9960 }, "the same line: only the better one");
  const fixed = auto(1, { type: "products", valueKind: "fixed", value: 1000, combines: ALL });
  assert.deepEqual(pick([fixed, gold40], []).got, { 1: 1000, 2: 9960 }, "a fixed amount claims only the lines it needs");
});

test("buy X get Y does not discount a line another product discount took", () => {
  const lines = [line("a", 3000, 1), line("b", 1000, 1)];
  const free = auto(1, { type: "bxgy", value: 100, buyQty: 1, getQty: 1, combines: ALL });
  const half = auto(2, { type: "products", value: 50, targets: { kind: "products", ids: ["b"] }, combines: ALL });
  assert.deepEqual(pick([free, half], [], lines).got, { 1: 1000 }, "b free beats b half off, never both");
  const halfA = auto(2, { type: "products", value: 50, targets: { kind: "products", ids: ["a"] }, combines: ALL });
  assert.deepEqual(pick([free, halfA], [], lines).got, { 1: 1000, 2: 1500 }, "the bought item may carry its own");
});

test("several codes: the best allowed set, the same whatever the order", () => {
  const all = [
    coded(1, "P", { type: "products", value: 20, combines: ALL }),
    coded(2, "O", { value: 10, combines: ALL }),
    coded(3, "BIG", { value: 25, combines: NONE }),
    auto(4, { type: "shipping", combines: ALL }),
  ];
  const r = pick(all, ["P", "O", "BIG"]);
  // 20% + 10% of the rest = 28% beats 25% alone; BIG is reported.
  assert.deepEqual(r.got, { 1: 7340, 2: 2936, 4: 0 });
  assert.deepEqual(r.errors.map((e) => e.code), ["BIG"]);
  assert.deepEqual(pick([...all].reverse(), ["BIG", "O", "P"]).got, r.got);
});

test("free shipping that doesn't combine is weighed against what it would save", () => {
  const ship = coded(1, "SHIP", { type: "shipping", combines: NONE });
  const ten = auto(2, { value: 10, combines: NONE });
  const cheap = pick([ship, ten], ["SHIP"], cart, 500);
  assert.deepEqual(cheap.got, { 2: 3670 });
  assert.match(String(cheap.message), /can’t be combined with Auto 2/);
  assert.deepEqual(pick([ship, ten], ["SHIP"], cart, 5000).got, { 1: 0 });
  const unknown = pick([ship, ten], ["SHIP"], cart, null);
  assert.deepEqual([unknown.got, unknown.waiting, unknown.errors], [{ 2: 3670 }, ["SHIP"], []], "before a country is picked the code waits");
});

test("very many automatic discounts that all combine still answer", () => {
  const many = Array.from({ length: 200 }, (_, i) => auto(i + 1, { value: 1, combines: ALL }));
  const r = pick(many, []);
  assert.equal(r.applied.length, 10);
  assert.equal(Object.values(r.got).reduce((n, v) => n + v, 0), 10 * 367);
});

test("an order's discount rows are capped to what was taken off", () => {
  const rows = [
    { id: null, title: "Subscribe and save", code: null, amountCents: 500, freeShipping: false },
    { id: 1, title: "A", code: "A", amountCents: 800, freeShipping: false },
    { id: 2, title: "B", code: "B", amountCents: 100, freeShipping: false },
    { id: 3, title: "Ship", code: null, amountCents: 0, freeShipping: true },
  ];
  assert.deepEqual(capDiscounts(rows, 1000).map((r) => [r.title, r.amountCents]), [["Subscribe and save", 500], ["A", 500], ["Ship", 0]]);
  assert.deepEqual(orderDiscounts({ discount_cents: 300, discount_title: "OLD" }), [{ title: "OLD", amountCents: 300, freeShipping: false }], "orders from before");
  assert.deepEqual(orderDiscounts({ discount_cents: 0 }), []);
});

test("a checkout takes up to five codes", () => {
  assert.deepEqual(parseCodes(["a-1", "A-1 ", "b-2"], "c-3"), ["A-1", "B-2", "C-3"]);
  assert.deepEqual(parseCodes(undefined, ""), []);
  assert.deepEqual(parseCodes(["AAA", "BBB", "CCC", "DDD", "EEE"], "AAA")?.length, 5);
  assert.equal(parseCodes(["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"], undefined), null);
  assert.equal(parseCodes(["NO;DROP"], undefined), null);
  assert.equal(parseCodes("AAA", undefined), null);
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

test("several product discounts on different lines never share a line", () => {
  const lines = [line("a", 100), line("b", 1000), line("c", 5000)];
  const on = (id: number, value: number, ids: string[]) => auto(id, { type: "products", value, combines: ALL, targets: ids.length ? { kind: "products", ids } : { kind: "all", ids: [] } });
  const all = [on(1, 90, ["a"]), on(2, 50, ["c"]), on(3, 40, [])];
  const got = pick(all, [], lines).got;
  // a: 90% of 100, c: half of 5000, and the discount on everything gets only b: 400.
  assert.deepEqual(got, { 1: 90, 2: 2500, 3: 400 });
});

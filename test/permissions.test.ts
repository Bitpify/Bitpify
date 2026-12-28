// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { allowed, can, canOpen, parsePermissions, PERMISSIONS, required, serializePermissions } from "../src/lib/permissions.ts";

const owner = { role: "owner" as const, permissions: "" };
const staff = (permissions: string) => ({ role: "staff" as const, permissions });

test("the owner can open everything, including paths nobody mapped", () => {
  for (const p of ["/", "/orders", "/settings/staff/add", "/settings/staff/abc", "/something-new"]) assert.equal(allowed(owner, p), true, p);
});

test("unknown admin paths are owner-only (fail closed)", () => {
  assert.equal(required("/something-new"), "owner");
  assert.equal(required("/settings/staff/add"), "owner");
  assert.equal(required("/settings/staff/abc123"), "owner");
  assert.equal(required("/settings/staff/abc123/delete"), "owner");
  const all = staff(PERMISSIONS.map(([p]) => p).join(","));
  assert.equal(allowed(all, "/something-new"), false);
  assert.equal(allowed(all, "/settings/staff/add"), false);
  assert.equal(required("/settings/custom-fields"), "owner");
  assert.equal(allowed(all, "/settings/custom-fields"), false);
});

test("every staff member opens home, search, the settings index and their own sign-in settings", () => {
  const none = staff("");
  for (const p of ["/", "/search", "/settings", "/settings/staff", "/settings/staff/password", "/settings/passkeys/options", "/settings/passkeys/x/delete"]) {
    assert.equal(allowed(none, p), true, p);
  }
  for (const p of ["/orders", "/customers", "/products", "/settings/general", "/theme/editor", "/analytics"]) assert.equal(allowed(none, p), false, p);
});

test("areas map to their paths, and exports need the area and export", () => {
  assert.deepEqual(required("/orders/EXM-1/edit"), ["orders"]);
  assert.deepEqual([required("/companies"), required("/companies/co_x/delete")], [["customers"], ["customers"]]);
  assert.deepEqual(required("/stock"), ["products"]);
  assert.deepEqual(required("/collections/new"), ["products"]);
  assert.deepEqual(required("/settings/policies"), ["content"]);
  assert.deepEqual(required("/content/preview"), ["content"]);
  assert.deepEqual(required("/settings/shipping/3"), ["shipping"]);
  assert.deepEqual(required("/orders/export.csv"), ["orders", "export"]);
  assert.equal(allowed(staff("orders"), "/orders/export.csv"), false);
  assert.equal(allowed(staff("export"), "/orders/export.csv"), false);
  assert.equal(allowed(staff("orders,export"), "/orders/export.csv"), true);
  assert.equal(allowed(staff("orders,export"), "/customers/export.csv"), false);
  // Store credit is money: it needs its own permission on top of Customers.
  assert.deepEqual(required("/customers/credit"), ["customers", "credit"]);
  assert.equal(allowed(staff("customers"), "/customers/credit", "POST"), false);
  assert.equal(allowed(staff("credit"), "/customers/credit", "POST"), false);
  assert.equal(allowed(staff("customers,credit"), "/customers/credit", "POST"), true);
  assert.equal(required("/settings/store-credit"), "owner");
  assert.deepEqual(required("/gift-cards/abc/void"), ["credit"]);
  assert.equal(allowed(staff("orders"), "/gift-cards", "GET"), false);
  assert.equal(required("/settings/gift-cards"), "owner");
});

test("prefixes match whole segments only", () => {
  assert.equal(required("/ordersx"), "owner");
  assert.equal(required("/settings/generalx"), "owner");
});

test("permissions parse to known names, deduplicated", () => {
  assert.deepEqual(parsePermissions("orders, bogus,orders,,theme"), ["orders", "theme"]);
  assert.deepEqual(parsePermissions(["export", "x"]), ["export"]);
  assert.deepEqual(parsePermissions(undefined), []);
  assert.equal(serializePermissions(["theme", "orders"]), "theme,orders");
  assert.equal(can(staff("orders"), "customers"), false);
  assert.equal(can(null, "orders"), false);
});

test("canOpen reads /admin links, with queries", () => {
  assert.equal(canOpen(staff("orders"), "/admin/orders?tab=to_ship"), true);
  assert.equal(canOpen(staff("orders"), "/admin"), true);
  assert.equal(canOpen(staff(""), "/admin/settings/general"), false);
});

test("refunds are owner-only, even for staff who may open orders", () => {
  assert.equal(required("/orders/BP-1/refund"), "owner");
  const s = staff("orders");
  assert.equal(allowed(s, "/orders/BP-1/refund"), false);
  assert.equal(allowed(s, "/orders/BP-1"), true);
  assert.equal(allowed(owner, "/orders/BP-1/refund"), true);
});

test("the payment-issues screen: refunding and accepting are owner-only, resolving needs Orders", () => {
  const s = staff("orders");
  for (const a of ["refund", "accept"]) {
    assert.equal(required(`/orders/issues/BP-1/${a}`), "owner");
    assert.equal(allowed(s, `/orders/issues/BP-1/${a}`, "POST"), false);
    assert.equal(allowed(owner, `/orders/issues/BP-1/${a}`, "POST"), true);
  }
  assert.equal(allowed(s, "/orders/issues/BP-1/resolve", "POST"), true);
  assert.equal(allowed(s, "/orders/issues/BP-1"), true);
});

test("price rules fall under the Discounts permission", () => {
  assert.deepEqual(required("/discounts/price-rules/1/delete"), ["discounts"]);
  assert.equal(allowed(staff("products"), "/discounts/price-rules"), false);
});

test("markets are the owner's: they change what every buyer of a country pays", () => {
  for (const p of ["/settings/markets", "/settings/markets/new", "/settings/markets/3/items", "/settings/markets/3/delete"]) {
    assert.equal(allowed(staff("settings,products,discounts,shipping"), p), false, p);
    assert.equal(allowed(owner, p), true, p);
  }
});

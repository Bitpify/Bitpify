// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsKeyOf, visibleSettings } from "../src/lib/settingsNav.ts";

const owner = { role: "owner", permissions: "" } as any;
const staff = (p: string) => ({ role: "staff", permissions: p }) as any;
const titles = (a: any) => visibleSettings(a).map((s) => s[1]);

test("owner sees every section in order; staff only what they can open", () => {
  const all = titles(owner);
  assert.deepEqual(all.slice(0, 6), ["Store details", "Users and permissions", "Payments", "Checkout", "Checkout questions and rules", "Order limits"]);
  assert.equal(all.at(-1), "Activity log");
  const s = titles(staff("settings"));
  assert.ok(s.includes("Store details") && s.includes("Users and permissions") && s.includes("Order limits"));
  assert.ok(!s.includes("Webhooks") && !s.includes("Checkout questions and rules") && !s.includes("Shipping and delivery") && !s.includes("Activity log"));
  assert.deepEqual(titles(staff("orders")), ["Users and permissions"]);
});

test("the current section is found from the path; sign-in pages count as Users and permissions", () => {
  assert.equal(settingsKeyOf("/admin/settings/limits"), "limits");
  assert.equal(settingsKeyOf("/admin/settings/shipping/zones/3"), "shipping");
  assert.equal(settingsKeyOf("/admin/settings/totp/setup"), "staff");
  assert.equal(settingsKeyOf("/admin/settings"), "");
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleNav } from "../src/lib/adminNav.ts";

const staff = (permissions: string) => ({ role: "staff", permissions }) as any;
const on = { gift_cards: 1 };
const off = { gift_cards: 0 };
const keys = (l: ReturnType<typeof visibleNav>) => l.map((n) => n.key);
const top = (l: ReturnType<typeof visibleNav>, k: string) => l.find((n) => n.key === k);

test("owner on Home sees only the top level; gift cards need the setting", () => {
  const o = { role: "owner", permissions: "" } as any;
  const l = visibleNav(o, "home", on);
  assert.ok(!keys(l).some((k) => ["drafts", "collections", "pages", "theme", "giftcards"].includes(k)));
  assert.ok(keys(l).includes("content") && keys(l).includes("store"));
  assert.ok(keys(visibleNav(o, "products", on)).includes("giftcards"));
  assert.ok(!keys(visibleNav(o, "products", off)).includes("giftcards"));
  assert.ok(!keys(visibleNav(o, "products")).includes("giftcards"));
});

test("a sub-page opens its parent's section", () => {
  const o = { role: "owner", permissions: "" } as any;
  for (const [active, sibling] of [["subscriptions", "drafts"], ["collections", "stock"], ["pages", "blog"], ["preferences", "theme"]]) {
    const l = visibleNav(o, active, on);
    assert.ok(keys(l).includes(active) && keys(l).includes(sibling), active);
  }
});

test("content-only staff: Content opens their first page; no Online store", () => {
  const l = visibleNav(staff("content"), "home", on);
  assert.equal(top(l, "content")?.href, "/admin/pages");
  assert.ok(!keys(l).includes("store") && !keys(l).includes("theme") && !keys(l).includes("products"));
});

test("theme-only staff: Online store with its sub-items once open", () => {
  const l = visibleNav(staff("theme"), "theme", on);
  assert.deepEqual(keys(l).filter((k) => ["store", "theme", "preferences"].includes(k)), ["store", "theme", "preferences"]);
  assert.equal(top(l, "store")?.sep, "Sales channels");
});

test("credit-only staff: Gift cards is a top-level link with an icon, only when on", () => {
  const l = visibleNav(staff("credit"), "home", on);
  const g = top(l, "giftcards")!;
  assert.ok(g && !g.sub && g.icon);
  assert.ok(!keys(l).includes("products"));
  assert.ok(!keys(visibleNav(staff("credit"), "home", off)).includes("giftcards"));
});

test("read-only staff reach only what they can open; a parent they cannot open promotes its children", () => {
  const l = visibleNav(staff("orders:view"), "home", on);
  assert.ok(keys(l).includes("orders") && !keys(l).includes("products") && !keys(l).includes("giftcards"));
  // Subscriptions needs Orders; without it nothing is shown for it.
  assert.ok(!keys(visibleNav(staff("products"), "home", on)).includes("subscriptions"));
  // Preferences (theme) with Online store unreachable is not possible; both share the permission.
  const p = visibleNav(staff("products"), "home", on);
  assert.ok(keys(p).includes("products") && !keys(p).includes("collections"));
});

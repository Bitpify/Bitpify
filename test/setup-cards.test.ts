// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { setupCardList, sellsOf } from "../src/lib/setupCards.ts";

const ids = (sells: string) => setupCardList(sells).map((c) => c.id);

test("an empty or unknown `sells` means physical", () => {
  assert.deepEqual(sellsOf(""), { physical: true, digital: false, subscriptions: false });
  assert.equal(sellsOf("nonsense").physical, true);
  assert.deepEqual(sellsOf(" Digital , subscriptions "), { physical: false, digital: true, subscriptions: true });
});

test("physical leads with products, payments and shipping; digital drops shipping", () => {
  assert.deepEqual(ids("").slice(0, 3), ["product", "payments", "shipping"]);
  assert.equal(ids("digital").includes("shipping"), false);
  assert.equal(ids("subscriptions").includes("shipping"), false);
  assert.equal(ids("digital,physical").includes("shipping"), true);
});

test("the product card mentions subscriptions only when the shop sells them", () => {
  assert.match(setupCardList("subscriptions")[0].text, /subscribe/);
  assert.doesNotMatch(setupCardList("")[0].text, /subscribe/);
});

import { pendingSetupCards } from "../src/lib/setupCards.ts";
import { STORE_NAME } from "../src/core/store.ts";

const owner = { role: "owner", permissions: "" } as any;
const fakeDb = (rows: { products?: boolean; theme_history?: boolean; shipping_rates?: boolean }) => ({
  prepare: (q: string) => ({ first: async () => (rows[(/FROM (\w+)/.exec(q)![1]) as keyof typeof rows] ? { x: 1 } : null) }),
}) as any;
const settings = (over: Record<string, unknown> = {}) => ({ setup_cards: 1, sells: "", store_name: "Bread & Co", contact_email: "hello@example.com", ...over }) as any;
const ready = { DB: {}, BTCPAY_URL: "https://pay.example.com", BTCPAY_STORE_ID: "s", BTCPAY_API_KEY: "k", ORDER_LINK_SECRET: "x".repeat(32), PUBLIC_URL: "https://shop.example.com", RESEND_API_KEY: "re_x" } as any;
const ids2 = async (db: any, env: any, s: any, a: any = owner) => (await pendingSetupCards(db, env, s, a)).map((c) => c.id);
const all = { products: true, theme_history: true, shipping_rates: true };

test("off: no query runs and no card shows", async () => {
  const db = { prepare: () => { throw new Error("queried"); } } as any;
  assert.deepEqual(await ids2(db, {}, settings({ setup_cards: 0 })), []);
});

test("payments and email are done when configured; details need a changed name and an email", async () => {
  assert.deepEqual(await ids2(fakeDb(all), {}, settings()), ["payments", "email"]);
  assert.deepEqual(await ids2(fakeDb(all), { RESEND_API_KEY: "re_x" }, settings()), ["payments"]);
  assert.deepEqual(await ids2(fakeDb(all), {}, settings({ store_name: STORE_NAME })), ["payments", "email", "details"]);
  assert.deepEqual(await ids2(fakeDb(all), {}, settings({ store_name: ` ${STORE_NAME.toUpperCase()} ` })), ["payments", "email", "details"]);
  assert.deepEqual(await ids2(fakeDb(all), {}, settings({ contact_email: "" })), ["payments", "email", "details"]);
});

test("each query-backed card goes away when its row exists", async () => {
  assert.deepEqual(await ids2(fakeDb({}), {}, settings()), ["product", "payments", "shipping", "design", "email"]);
  assert.deepEqual(await ids2(fakeDb({ products: true }), {}, settings()), ["payments", "shipping", "design", "email"]);
});

test("the section is empty when every card is done", async () => {
  assert.deepEqual(await ids2(fakeDb(all), ready, settings()), []);
  assert.deepEqual(await ids2(fakeDb({ products: true, theme_history: true }), ready, settings({ sells: "digital" })), []);
});

test("a staff member only gets cards for pages they can open", async () => {
  const staff = { role: "staff", permissions: "theme" } as any;
  assert.deepEqual(await ids2(fakeDb({}), {}, settings(), staff), ["design"]);
  assert.deepEqual(await ids2(fakeDb({}), {}, settings(), { role: "staff", permissions: "" } as any), []);
});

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

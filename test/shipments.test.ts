// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { planParcel, remaining } from "../src/core/shipments";

const lines = [{ slug: "a", quantity: 2 }, { slug: "b:1", quantity: 1 }];

test("remaining subtracts what already shipped", () => {
  assert.deepEqual(remaining(lines, {}), { a: 2, "b:1": 1 });
  assert.deepEqual(remaining(lines, { a: 1, "b:1": 1 }), { a: 1, "b:1": 0 });
});

test("no quantities ships everything that is left and completes the order", () => {
  const p = planParcel(lines, { a: 1 }, null);
  assert.deepEqual(p, { ok: true, parcel: [{ slug: "a", quantity: 1 }, { slug: "b:1", quantity: 1 }], completes: true });
});

test("a partial parcel does not complete the order", () => {
  const p = planParcel(lines, {}, { a: 1 });
  assert.deepEqual(p, { ok: true, parcel: [{ slug: "a", quantity: 1 }], completes: false });
});

test("the second parcel completes it", () => {
  const p = planParcel(lines, { a: 1 }, { a: 1, "b:1": 1 });
  assert.equal(p.ok && p.completes, true);
});

test("refuses an empty parcel, too many, fractions and negatives", () => {
  assert.equal(planParcel(lines, {}, { a: 0 }).ok, false);
  assert.equal(planParcel(lines, { a: 2 }, { a: 1 }).ok, false);
  assert.equal(planParcel(lines, {}, { a: 3 }).ok, false);
  assert.equal(planParcel(lines, {}, { a: 1.5 }).ok, false);
  assert.equal(planParcel(lines, {}, { a: -1 }).ok, false);
  assert.equal(planParcel(lines, { a: 2, "b:1": 1 }, null).ok, false);
});

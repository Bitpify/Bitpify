// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { relatedProducts } from "../src/core/related.ts";

const P = (slug: string, o: Partial<{ tags: string[]; productType: string; priceCents: number; status: string; sortKey: number }> = {}) =>
  ({ slug, name: slug, tags: [], productType: "", priceCents: 1000, status: "active", sortKey: 0, variants: [], ...o }) as any;
const yes = () => true;

test("never offers the product itself, drafts or archived items, or unrelated ones", () => {
  const cur = P("a", { tags: ["x"] });
  const all = [cur, P("b", { tags: ["x"] }), P("c", { tags: ["x"], status: "draft" }), P("d", { tags: ["x"], status: "archived" }), P("e", { tags: ["y"], priceCents: 99999 })];
  assert.deepEqual(relatedProducts(cur, all, yes).map((p) => p.slug), ["b"]);
});

test("shared tags and type rank higher; price closeness breaks ties", () => {
  const cur = P("a", { tags: ["x", "y"], productType: "Bar", priceCents: 1000 });
  const all = [P("near", { priceCents: 1200 }), P("type", { productType: "Bar", priceCents: 9000 }), P("tags", { tags: ["x", "y"], priceCents: 9000 }), P("all", { tags: ["x", "y"], productType: "Bar", priceCents: 1100 })];
  assert.deepEqual(relatedProducts(cur, all, yes).map((p) => p.slug), ["all", "tags", "type", "near"]);
});

test("sold-out products go last, the limit applies and order is stable", () => {
  const cur = P("a", { tags: ["x"] });
  const all = ["f", "e", "d", "c", "b"].map((s) => P(s, { tags: ["x"] }));
  assert.deepEqual(relatedProducts(cur, all, (p) => p.slug !== "b").map((p) => p.slug), ["c", "d", "e", "f"]);
  assert.deepEqual(relatedProducts(cur, all, yes, 2).map((p) => p.slug), ["b", "c"]);
  assert.deepEqual(relatedProducts(cur, [], yes), []);
});

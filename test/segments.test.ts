// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { conflicts, describe, normalizeFilters, parseCountries, parseStored, segmentWhere, toCents } from "../src/core/segments.ts";
import { audienceSize, startCampaign } from "../src/lib/newsletter.ts";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const NOW = Date.parse("2026-06-01T00:00:00Z");
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "segments-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  // The same columns the people query exposes, as a plain table.
  await db.prepare("CREATE TABLE people(k TEXT, n_paid INT, spent INT, last_order TEXT, country TEXT, nl TEXT, account_id TEXT, email_verified_at INT)").run();
  const rows: any[][] = [
    ["a", 3, 30000, day(10), "DE", "subscribed", "acc1", 1],
    ["b", 1, 5000, day(200), "fr", "subscribed", null, null],
    ["c", 0, 0, null, null, "subscribed", null, null],
    ["d", 2, 12000, day(60), "DE", null, "acc2", null],
    ["e", 5, 90000, day(400), "UA", "pending", "acc3", 1],
  ];
  for (const r of rows) await db.prepare("INSERT INTO people VALUES (?,?,?,?,?,?,?,?)").bind(...r).run();
});
after(async () => { await mf.dispose(); });

const match = async (input: unknown) => {
  const w = segmentWhere(normalizeFilters(input), NOW);
  const { results } = await db.prepare(`SELECT k FROM people WHERE ${w.sql} ORDER BY k`).bind(...w.binds).all<{ k: string }>();
  return results.map((r) => r.k).join("");
};

test("empty filters match everyone", async () => { assert.equal(await match({}), "abcde"); });
test("order and spend ranges", async () => {
  assert.equal(await match({ min_orders: 2 }), "ade");
  assert.equal(await match({ max_orders: 1 }), "bc");
  assert.equal(await match({ min_spent: 10000, max_spent: 40000 }), "ad");
});
test("recency uses the last order and skips people who never ordered", async () => {
  assert.equal(await match({ last_within_days: 90 }), "ad");
  assert.equal(await match({ last_before_days: 90 }), "be");
});
test("countries are case-insensitive", async () => { assert.equal(await match({ countries: ["fr", "ua"] }), "be"); });
test("newsletter and account filters", async () => {
  assert.equal(await match({ newsletter: "yes" }), "abc");
  assert.equal(await match({ newsletter: "no" }), "de", "pending counts as not subscribed");
  assert.equal(await match({ account: "yes" }), "ade");
  assert.equal(await match({ account: "verified" }), "ae");
  assert.equal(await match({ account: "no" }), "bc");
});
test("filters combine with AND", async () => { assert.equal(await match({ min_orders: 2, newsletter: "yes", account: "yes" }), "a"); });

test("input is validated and nothing but known keys survives", () => {
  const f = normalizeFilters({ min_orders: "-1", max_orders: "x", min_spent: 5, countries: ["DE", "de", "'; DROP TABLE", "DEU"], newsletter: "maybe", account: "verified", evil: "1", last_within_days: "30" });
  assert.deepEqual(f, { min_spent: 5, countries: ["DE"], account: "verified", last_within_days: 30 });
  assert.deepEqual(parseStored("not json"), {});
  assert.deepEqual(parseStored(null), {});
  assert.deepEqual(parseCountries("de, fr;ua  DE"), ["DE", "FR", "UA"]);
  assert.equal(parseCountries(Array.from({ length: 80 }, (_, i) => String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)))).length, 30);
  const w = segmentWhere({ countries: ["DE"] }, NOW);
  assert.ok(!w.sql.includes("DE"), "values are bound, never in the SQL text");
});
test("cents, conflicts and the one-line description", () => {
  assert.equal(toCents("12.50"), 1250);
  assert.equal(toCents("12,5"), 1250);
  assert.equal(toCents(""), undefined);
  assert.equal(toCents("-3"), undefined);
  assert.ok(conflicts({ min_orders: 3, max_orders: 1 }));
  assert.ok(conflicts({ min_spent: 500, max_spent: 100 }));
  assert.ok(conflicts({ last_within_days: 30, last_before_days: 30 }));
  assert.equal(conflicts({ min_orders: 1, last_within_days: 90, last_before_days: 30 }), null);
  assert.equal(describe({}, String), "Everyone");
  assert.equal(describe({ min_orders: 2, newsletter: "yes" }, String), "2+ paid orders · subscribed");
});

test("a segment that a campaign points at cannot be deleted, and unknown campaigns do not start", async () => {
  await db.prepare("INSERT INTO customer_segments(id, name, filters, created_at) VALUES ('s1','Seg','{}',1)").run();
  await db.prepare("INSERT INTO cms_campaigns(id, subject, body, created_at, segment_id) VALUES ('c1','s','b',1,'s1')").run();
  await assert.rejects(db.prepare("DELETE FROM customer_segments WHERE id = 's1'").run(), /FOREIGN KEY/);
  assert.equal(await audienceSize(db as any, "gone"), null);
  assert.equal(await startCampaign({ DB: db } as any, "nope"), false);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM cms_campaign_sends").first<any>()).n, 0);
});

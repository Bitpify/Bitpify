// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { change, cleanHit, dayOf, daysBetween, deviceOf, isBot, pruneAnalytics, recordHit } from "../src/core/analytics.ts";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

test("bots and devices", () => {
  assert.equal(isBot(CHROME), false);
  assert.equal(isBot("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"), true);
  assert.equal(isBot("Mozilla/5.0 HeadlessChrome/130.0 Safari/537.36 xxxxxxxx"), true);
  assert.equal(isBot(""), true);
  assert.equal(deviceOf(CHROME), "desktop");
  assert.equal(deviceOf(IPHONE), "mobile");
  assert.equal(deviceOf("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15"), "tablet");
  assert.equal(deviceOf("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/130 Safari/537.36"), "tablet");
});

test("hits keep no query strings, tokens or other sites' paths", () => {
  const h = cleanHit({ k: "view", p: "/shop/silver-round?ref=x#top", r: "https://www.Google.com/search?q=secret", u: "Newsletter" }, "shop.example");
  assert.deepEqual(h, { kind: "view", path: "/shop/silver-round", product: null, referrer: "google.com", source: "newsletter" });
  assert.equal(cleanHit({ k: "view", p: "/", r: "https://shop.example/cart" }, "shop.example")!.referrer, null, "own site is not a referrer");
  assert.equal(cleanHit({ k: "view", p: "/account/reset/abcdefghijklmnopqrstuvwxyz012345" }, "x")!.path, "/account/reset/…");
  assert.equal(cleanHit({ k: "view", p: "/account/order/BP-1234" }, "x")!.path, "/account/order/…");
  assert.equal(cleanHit({ k: "view", p: "/newsletter/confirm/aaaaaaaaaaaaaaaaaaaaaaaa" }, "x")!.path, "/newsletter/confirm/…");
  assert.equal(cleanHit({ k: "view", p: "/admin/orders" }, "x"), null);
  assert.equal(cleanHit({ k: "view", p: "/api/cms/v" }, "x"), null);
  assert.equal(cleanHit({ k: "view", p: "https://evil.example/" }, "x"), null);
  assert.equal(cleanHit({ k: "view", p: "/<script>" }, "x"), null);
  assert.equal(cleanHit({ k: "purchase", p: "/" }, "x"), null);
  assert.equal(cleanHit({ k: "cart", p: "/shop/a", s: "silver-round" }, "x")!.product, "silver-round");
  assert.equal(cleanHit({ k: "cart", p: "/shop/a", s: "Bad Slug" }, "x")!.product, null);
  assert.equal(cleanHit({ k: "view", p: "/", r: "javascript:alert(1)" }, "x")!.referrer, null);
});

test("days and changes", () => {
  assert.equal(dayOf(Date.UTC(2026, 6, 1, 22, 30)), "2026-07-01", "the default zone is UTC");
  assert.equal(dayOf(Date.UTC(2026, 6, 1, 22, 30), "Pacific/Auckland"), "2026-07-02", "a zone east of UTC can be the next day");
  assert.deepEqual(daysBetween("2026-02-27", "2026-03-02"), ["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
  assert.equal(change(150, 100), 50);
  assert.equal(change(5, 0), null);
});

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "analytics-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
});
after(async () => { await mf.dispose(); });

test("visitors are a daily hash: no IP stored, not linkable across days", async () => {
  const day1 = Date.UTC(2026, 10, 20, 10), day2 = day1 + 86400_000;
  const hit = cleanHit({ k: "view", p: "/" }, "x")!;
  await recordHit(db, hit, { ip: "203.0.113.9", ua: CHROME, country: "DE", now: day1 });
  await recordHit(db, hit, { ip: "203.0.113.9", ua: CHROME, country: "DE", now: day1 + 60_000 });
  await recordHit(db, hit, { ip: "203.0.113.10", ua: CHROME, country: "T1", now: day1 });
  await recordHit(db, hit, { ip: "203.0.113.9", ua: CHROME, country: "DE", now: day2 });
  assert.equal(await recordHit(db, hit, { ip: "203.0.113.9", ua: "Googlebot/2.1 (+http://www.google.com/bot.html)", country: "US", now: day1 }), false);
  const rows = await db.prepare("SELECT day, visitor, country, device FROM analytics_hits ORDER BY id").all<any>();
  assert.equal(rows.results.length, 4);
  assert.equal(rows.results[0].visitor, rows.results[1].visitor, "same visitor the same day");
  assert.notEqual(rows.results[0].visitor, rows.results[2].visitor, "another IP is another visitor");
  assert.notEqual(rows.results[0].visitor, rows.results[3].visitor, "the next day the hash changes");
  assert.equal(rows.results[2].country, null, "Tor / unknown countries are dropped");
  const dump = JSON.stringify((await db.prepare("SELECT * FROM analytics_hits").all()).results);
  assert.ok(!dump.includes("203.0.113"), "no IP anywhere");

  const pruned = await pruneAnalytics(db, day2 + 2 * 86400_000);
  assert.equal(pruned.salts, 2, "salts from before yesterday are deleted");
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM analytics_hits").first<any>()).n, 4, "hits stay within the retention window");
});

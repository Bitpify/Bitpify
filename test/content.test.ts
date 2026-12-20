// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { isLive, loadArticles, loadBlogs, policyByPath, policyLinks, policyTemplate, POLICIES } from "../src/core/content.ts";
import { defaultTheme } from "../src/theme/defaults.ts";
import { normalizeTheme } from "../src/theme/schema.ts";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const NOW = Date.UTC(2026, 10, 22, 12);

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "content-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
});
after(async () => { await mf.dispose(); });

const post = (handle: string, status: string, publishedAt: number | null, tags: string[] = [], blog = "news") =>
  db.prepare(`INSERT INTO articles (blog, handle, title, body, tags, status, published_at, created_at, updated_at) VALUES (?1, ?2, ?3, 'Body', ?4, ?5, ?6, ?7, ?7)`)
    .bind(blog, handle, handle.toUpperCase(), JSON.stringify(tags), status, publishedAt, NOW - 10_000).run();

test("a shop starts with the News blog; handles are checked by the database", async () => {
  assert.deepEqual((await loadBlogs(db)).map((b) => b.handle), ["news"]);
  await assert.rejects(db.prepare("INSERT INTO pages (handle, title, created_at, updated_at) VALUES ('Bad Handle', 'x', 1, 1)").run());
  await assert.rejects(db.prepare("INSERT INTO policies (kind, body, updated_at) VALUES ('cookies', 'x', 1)").run());
  await assert.rejects(post("orphan", "published", NOW, [], "no-such-blog"), "posts belong to an existing blog");
});

test("only published posts whose date has passed are live", async () => {
  await post("old", "published", NOW - 5000, ["silver", "release"]);
  await post("new", "published", NOW - 1000, ["silver"]);
  await post("later", "published", NOW + 60_000, ["silver"]);
  await post("draft", "hidden", NOW - 3000, ["silver"]);
  const live = await loadArticles(db, { blog: "news", live: true, now: NOW });
  assert.deepEqual(live.articles.map((a) => a.handle), ["new", "old"], "newest first");
  assert.equal(live.total, 2);
  assert.deepEqual((await loadArticles(db, { live: true, tag: "Release", now: NOW })).articles.map((a) => a.handle), ["old"], "tags ignore case");
  assert.equal((await loadArticles(db, { blog: "news" })).total, 4, "the admin sees every post");
  const page2 = await loadArticles(db, { live: true, now: NOW, limit: 1, offset: 1 });
  assert.deepEqual(page2.articles.map((a) => a.handle), ["old"]);
  assert.equal(isLive({ status: "published", publishedAt: null }), false);
});

test("policies: links only for those with text; templates use the shop's facts", async () => {
  await db.prepare("INSERT INTO policies (kind, body, updated_at) VALUES ('refund', 'Returns within 14 days.', 1), ('terms', '   ', 1)").run();
  assert.deepEqual(await policyLinks(db), [{ path: "/policies/refund-policy", title: "Refund policy" }]);
  assert.equal(policyByPath("privacy-policy")?.kind, "privacy");
  assert.equal(policyByPath("cookies"), undefined);
  const facts = { store: "Example Mint", email: "shop@example.com", afterDeliveryDays: 30, expiredInvoiceDays: 7, invoiceHours: 6 };
  for (const p of POLICIES) assert.ok(policyTemplate(p.kind, facts).length > 50, p.kind);
  const privacy = policyTemplate("privacy", facts);
  assert.match(privacy, /30 days after delivery/);
  assert.match(privacy, /shop@example\.com/);
  assert.match(policyTemplate("terms", facts), /fixed for 6 hours/);
});

test("the blog posts theme section keeps only a valid blog handle", () => {
  const base = defaultTheme({ store_name: "Example Mint", announcement: "", contact_email: "shop@example.com" } as any);
  const t = JSON.parse(JSON.stringify(base));
  t.groups.home.push({ id: "bp", type: "blog-posts", settings: { blog: "<script>", count: 99 } });
  const n = normalizeTheme(t, base);
  const s = n.groups.home.find((x) => x.id === "bp")!.settings;
  assert.equal(s.blog, "");
  assert.equal(s.count, 9);
  assert.equal(s.show_image, true);
});

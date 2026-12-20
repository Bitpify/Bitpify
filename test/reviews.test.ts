// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { b64url } from "../src/core/seal.ts";
import { checkReviewToken, displayName, parseReview, reviewsLd, reviewToken, starFill, MAX_BODY } from "../src/core/reviews.ts";
import { initPii, eidx } from "../src/lib/pii.ts";
import {
  approvedReviews, deliveredOrderFor, eraseReviewsOf, moderate, ratingOf, ratingsFor, reviewableOrder, reviewLinks, reviewsOn, sendReviewRequests, submitReview,
} from "../src/lib/reviews.ts";

const SECRET = "order-link-secret-for-tests-0123456789";

test("shown as first name and initial", () => {
  assert.equal(displayName("Mara Lindqvist"), "Mara L.");
  assert.equal(displayName("  jean-luc   de la Croix "), "Jean-luc C.");
  assert.equal(displayName("mara"), "Mara");
  assert.equal(displayName("Ólafur Ragnar Grímsson"), "Ólafur G.");
  assert.equal(displayName("<script>"), "Script");
  assert.equal(displayName("12345 @@"), "Customer");
  assert.equal(displayName(""), "Customer");
});

test("review input: rating 1–5, lengths, a name", () => {
  const ok = parseReview({ rating: "4", title: "  Great   bar ", body: "Line one\r\n\r\n\r\n\r\nLine two", name: "Mara Lindqvist" });
  assert.deepEqual(ok, { ok: true, v: { rating: 4, title: "Great bar", body: "Line one\n\nLine two", name: "Mara Lindqvist" } });
  for (const rating of ["0", "6", "4.5", "", "x"]) assert.equal((parseReview({ rating, name: "A" }) as any).field, "rating", rating);
  assert.equal((parseReview({ rating: "5", name: "A", body: "x".repeat(MAX_BODY + 1) }) as any).field, "body");
  assert.equal((parseReview({ rating: "5", name: " " }) as any).field, "name");
  assert.equal(parseReview({ rating: "5", name: "A" }).ok, true, "rating only is fine");
});

test("review links are signed for one order and one product", async () => {
  const t = await reviewToken(SECRET, "EXM-1", "silver-bar");
  assert.equal(await checkReviewToken(SECRET, "EXM-1", "silver-bar", t), true);
  assert.equal(await checkReviewToken(SECRET, "EXM-2", "silver-bar", t), false);
  assert.equal(await checkReviewToken(SECRET, "EXM-1", "gold-chip", t), false);
  assert.equal(await checkReviewToken(SECRET, "EXM-1", "silver-bar", undefined), false);
  const { downloadToken } = await import("../src/core/digital.ts");
  assert.notEqual(t, await downloadToken(SECRET, "EXM-1", "silver-bar"), "not a download token");
});

test("stars and structured data", () => {
  assert.deepEqual(starFill(4.6), ["full", "full", "full", "full", "half"]);
  assert.deepEqual(starFill(4.8), ["full", "full", "full", "full", "full"]);
  assert.deepEqual(starFill(1.2), ["full", "empty", "empty", "empty", "empty"]);
  assert.deepEqual(reviewsLd(null, []), {});
  const ld: any = reviewsLd({ avg: 4.333, count: 3 }, [{ rating: 5, title: "Lovely", body: "Shiny.", display_name: "Mara L.", created_at: Date.UTC(2026, 10, 1) }]);
  assert.deepEqual(ld.aggregateRating, { "@type": "AggregateRating", ratingValue: "4.3", reviewCount: 3, bestRating: "5", worstRating: "1" });
  assert.equal(ld.review[0].author.name, "Mara L.");
  assert.equal(ld.review[0].datePublished, "2026-11-01");
});

test("off by default", async () => {
  const { DEFAULT_SETTINGS } = await import("../src/lib/settings.ts");
  assert.equal(DEFAULT_SETTINGS.reviews_enabled, 0);
  assert.equal(reviewsOn(DEFAULT_SETTINGS), false);
  assert.equal(reviewsOn({ reviews_enabled: 1 }), true);
});

// ── With D1 ───────────────────────────────────────────────────────────────
let mf: Miniflare;
let db: any;
let env: any;
const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
const KEYS = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))),
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }),
  PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
};
const DAY = 86_400_000;
let MARA = "", OTTO = "";

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "reviews-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  assert.equal(await initPii(KEYS as any), true);
  env = { DB: db, ORDER_LINK_SECRET: SECRET, PUBLIC_URL: "https://shop.example.com", DEV: "1", ...KEYS };
  MARA = await eidx("mara@example.com");
  OTTO = await eidx("otto@example.com");
  const t = Date.now();
  await db.batch(["bar", "chip", "old"].map((slug, i) =>
    db.prepare("INSERT INTO products (slug, name, price_cents, description, status, sort_key, specs, images, created_at, updated_at) VALUES (?1, ?2, 1000, '', ?3, ?4, '[]', '[]', ?5, ?5)")
      .bind(slug, slug.toUpperCase(), slug === "old" ? "archived" : "active", i, t)));
  await db.prepare("INSERT OR IGNORE INTO stock (slug, qty) VALUES ('bar', 10), ('chip', 10), ('old', 10)").run();
});

after(async () => { await mf.dispose(); });

const order = async (id: string, idx: string, slugs: string[], o: { status?: string; delivered?: number | null; erased?: boolean } = {}) => {
  const iso = new Date().toISOString();
  await db.batch([
    db.prepare("INSERT INTO orders (id, status, currency, total_cents, buyer_name, buyer_email, buyer_email_idx, buyer_country, ack_pay_invoiced, ack_read_pay_page, ack_optional, created_at, updated_at) VALUES (?1, ?2, 'EUR', 100, '[sealed]', '[sealed]', ?3, 'Sweden', 1, 1, 0, ?4, ?4)").bind(id, o.status ?? "shipped", idx, iso),
    db.prepare("INSERT INTO cms_order_meta (order_id, delivered_at, pii_erased_at, updated_at) VALUES (?1, ?2, ?3, ?4)").bind(id, o.delivered === undefined ? Date.now() - DAY : o.delivered, o.erased ? Date.now() : null, Date.now()),
    ...slugs.map((slug) => db.prepare("INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents) VALUES (?1, ?2, 1, 100, 100)").bind(id, slug)),
  ]);
};

test("verified only by a delivered order with the product", async () => {
  await order("EXM-20261128-0000a001", MARA, ["bar"]);
  await order("EXM-20261128-0000a002", MARA, ["chip"], { delivered: null });
  await order("EXM-20261128-0000a003", OTTO, ["chip"], { status: "cancelled" });
  assert.equal(await deliveredOrderFor(db, MARA, "bar"), "EXM-20261128-0000a001");
  assert.equal(await deliveredOrderFor(db, MARA, "chip"), null, "shipped but not delivered");
  assert.equal(await deliveredOrderFor(db, OTTO, "chip"), null, "cancelled");
  assert.equal(await deliveredOrderFor(db, OTTO, "bar"), null, "another buyer");
  assert.deepEqual(await reviewableOrder(db, "EXM-20261128-0000a001", "bar"), { emailIdx: MARA });
  assert.equal(await reviewableOrder(db, "EXM-20261128-0000a001", "chip"), null, "not in the order");
  assert.equal(await reviewableOrder(db, "EXM-20261128-0000a002", "chip"), null, "not delivered yet");
  const links = await reviewLinks(env, "EXM-20261128-0000a001");
  assert.equal(links.length, 1);
  assert.match(links[0].url, /^https:\/\/shop\.example\.com\/reviews\/write\/EXM-20261128-0000a001\/bar\?t=[a-f0-9]{32}$/);
});

test("one review per product and email; the public form can't overwrite, a signed link can", async () => {
  const input = { rating: 5, title: "Lovely", body: "Shiny.", name: "Mara Lindqvist" };
  const a = await submitReview(db, { slug: "bar", input, emailIdx: MARA, orderId: "EXM-20261128-0000a001", replace: true });
  assert.equal(a.ok, true);
  const row = await db.prepare("SELECT * FROM product_reviews WHERE email_idx = ?1").bind(MARA).first();
  assert.equal(row.display_name, "Mara L.");
  assert.equal(row.verified, 1);
  assert.equal(row.status, "pending");
  assert.ok(!JSON.stringify(row).includes("mara@example.com") && !JSON.stringify(row).includes("Lindqvist"), "no email or full name stored");
  const b = await submitReview(db, { slug: "bar", input: { ...input, rating: 1 }, emailIdx: MARA, orderId: null, replace: false });
  assert.equal(b.ok, false, "a typed email can't overwrite someone's review");
  await moderate(db, (a as any).id, "approved", "owner@example.com");
  const c = await submitReview(db, { slug: "bar", input: { ...input, rating: 4 }, emailIdx: MARA, orderId: "EXM-20261128-0000a001", replace: true });
  assert.deepEqual([c.ok, (c as any).updated], [true, true]);
  assert.equal((await db.prepare("SELECT status FROM product_reviews WHERE id = ?1").bind((a as any).id).first()).status, "pending", "an edited review is read again");
});

test("only approved reviews count and show", async () => {
  await submitReview(db, { slug: "chip", input: { rating: 2, title: "", body: "", name: "Otto" }, emailIdx: OTTO, orderId: null, replace: false });
  assert.equal(await ratingOf(db, "chip"), null, "pending: not counted");
  assert.deepEqual(await ratingsFor(db, ["bar", "chip"]), {}, "pending: no stars");
  const { id } = await db.prepare("SELECT id FROM product_reviews WHERE email_idx = ?1").bind(OTTO).first();
  await moderate(db, id, "approved", "staff");
  const bar = (await db.prepare("SELECT id FROM product_reviews WHERE email_idx = ?1").bind(MARA).first()).id;
  await moderate(db, bar, "approved", "staff");
  assert.deepEqual(await ratingOf(db, "chip"), { avg: 2, count: 1 });
  assert.deepEqual(Object.keys(await ratingsFor(db, ["bar", "chip", "old"])).sort(), ["bar", "chip"]);
  await moderate(db, id, "rejected", "staff");
  assert.equal(await ratingOf(db, "chip"), null, "rejected: gone");
  assert.equal((await approvedReviews(db, "bar")).list.length, 1);
});

test("deleting the account erases the reviews", async () => {
  assert.equal(await eraseReviewsOf(db, OTTO), 1);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM product_reviews WHERE email_idx = ?1").bind(OTTO).first().then((r: any) => r.n), 0);
  assert.equal(await eraseReviewsOf(db, ""), 0);
});

test("request emails: once per order, in the window, never when off, unsubscribed or erased", async () => {
  const s: any = { reviews_enabled: 1, review_request_days: 7, store_name: "Example", contact_email: "shop@example.com", email_templates: "" };
  const at = Date.now();
  const due = (days: number) => at - days * DAY;
  const NEW = await eidx("nina@example.com"), UNSUB = await eidx("ulla@example.com"), DONE = await eidx("dora@example.com");
  await order("EXM-20261128-0000b001", NEW, ["bar", "chip"], { delivered: due(7.5) });
  await order("EXM-20261128-0000b002", NEW, ["bar"], { delivered: due(3) });
  await order("EXM-20261128-0000b003", NEW, ["bar"], { delivered: due(30) });
  await order("EXM-20261128-0000b004", UNSUB, ["bar"], { delivered: due(8) });
  await order("EXM-20261128-0000b005", NEW, ["chip"], { delivered: due(8), erased: true });
  await order("EXM-20261128-0000b006", DONE, ["bar"], { delivered: due(9) });
  await submitReview(db, { slug: "bar", input: { rating: 5, title: "", body: "", name: "Dora" }, emailIdx: DONE, orderId: null, replace: false });
  await db.prepare("INSERT INTO cms_subscribers (email, status, unsub_token, created_at, updated_at) VALUES (?1, 'unsubscribed', 'tok-ulla', ?2, ?2)").bind(UNSUB, at).run();

  assert.deepEqual(await sendReviewRequests(env, { ...s, reviews_enabled: 0 }, at), { sent: 0, skipped: 0, failed: 0 }, "off");
  assert.deepEqual(await sendReviewRequests(env, { ...s, review_request_days: 0 }, at), { sent: 0, skipped: 0, failed: 0 }, "0 days = no email");
  const r = await sendReviewRequests(env, s, at);
  const rows = (await db.prepare("SELECT order_id, result FROM review_requests ORDER BY order_id").all()).results;
  const by = Object.fromEntries(rows.map((x: any) => [x.order_id, x.result]));
  assert.ok(["sent", "failed"].includes(by["EXM-20261128-0000b001"]), "due: emailed");
  assert.equal(by["EXM-20261128-0000b002"], undefined, "not yet");
  assert.equal(by["EXM-20261128-0000b003"], undefined, "delivered before the window: never");
  assert.equal(by["EXM-20261128-0000b005"], undefined, "buyer details erased");
  const unsub = await db.prepare("SELECT 1 AS x FROM cms_subscribers WHERE email = ?1").bind(UNSUB).first();
  assert.ok(unsub); assert.equal(by["EXM-20261128-0000b004"], "skipped", "unsubscribed");
  assert.equal(by["EXM-20261128-0000b006"], "skipped", "everything already reviewed");
  assert.equal(r.sent + r.failed, 1);
  const again = await sendReviewRequests(env, s, at);
  assert.equal(again.sent + again.failed + again.skipped, 0, "once per order");
});

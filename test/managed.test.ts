// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { claimEnabled, mintClaimToken, TWO_STEP_NOTICE, twoStepRequired, verifyClaimToken } from "../src/lib/managed.ts";

const SECRET = "unit-claim-secret-0123456789-abcdefghij";
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

test("a fresh token returns the owner's email, lower-cased", async () => {
  const t = await mintClaimToken(SECRET, "Owner@Example.com", NOW + DAY);
  assert.equal(await verifyClaimToken(SECRET, t, NOW), "owner@example.com");
});

test("an expired token, or one expiring right now, gives nothing", async () => {
  const t = await mintClaimToken(SECRET, "owner@example.com", NOW + 1000);
  assert.equal(await verifyClaimToken(SECRET, t, NOW + 1000), null);
  assert.equal(await verifyClaimToken(SECRET, t, NOW + 5000), null);
});

test("another secret, a changed email or a changed expiry gives nothing", async () => {
  const t = await mintClaimToken(SECRET, "owner@example.com", NOW + DAY);
  assert.equal(await verifyClaimToken(SECRET + "x", t, NOW), null);
  const [payload, sig] = t.split(".");
  const forge = (obj: object) => Buffer.from(JSON.stringify(obj)).toString("base64url") + "." + sig;
  assert.equal(await verifyClaimToken(SECRET, forge({ e: "evil@example.com", x: NOW + DAY }), NOW), null);
  assert.equal(await verifyClaimToken(SECRET, forge({ e: "owner@example.com", x: NOW + 365 * DAY }), NOW), null);
  assert.equal(await verifyClaimToken(SECRET, payload + "." + sig.slice(0, -2) + "00", NOW), null);
});

test("malformed tokens never throw and give nothing", async () => {
  for (const bad of ["", ".", "a.b.c", "abc", "!!!.???", "e30.", "x".repeat(700)]) {
    assert.equal(await verifyClaimToken(SECRET, bad, NOW), null, JSON.stringify(bad.slice(0, 12)));
  }
});

test("a token whose signed payload is not an email gives nothing", async () => {
  const t = await mintClaimToken(SECRET, "not-an-email", NOW + DAY);
  assert.equal(await verifyClaimToken(SECRET, t, NOW), null);
});

test("without a long enough secret the link is off, even for a token signed with that secret", async () => {
  const short = "too-short";
  const t = await mintClaimToken(short, "owner@example.com", NOW + DAY);
  assert.equal(claimEnabled(short), false);
  assert.equal(claimEnabled(undefined), false);
  assert.equal(claimEnabled(SECRET), true);
  assert.equal(await verifyClaimToken(short, t, NOW), null);
  assert.equal(await verifyClaimToken(undefined, t, NOW), null);
});

test("the host can force two-step sign-in, and the owner's setting still works without it", () => {
  assert.equal(twoStepRequired({}, { require_staff_2fa: 0 }), false);
  assert.equal(twoStepRequired({}, { require_staff_2fa: 1 }), true);
  assert.equal(twoStepRequired({ ADMIN_REQUIRE_2FA: "1" }, { require_staff_2fa: 0 }), true);
  assert.equal(twoStepRequired({ ADMIN_REQUIRE_2FA: "0" }, { require_staff_2fa: 0 }), false);
});

// ── Suspended store ──────────────────────────────────────────────────────
import { Hono } from "hono";
import { storeSuspended, suspendedStore } from "../src/lib/managed.ts";

function suspendApp() {
  const app = new Hono<any>();
  app.use("*", async (c, next) => { c.set("settings", { store_name: "<b>Mint</b> & Co" }); await next(); });
  app.use("*", suspendedStore);
  app.all("*", (c) => c.text("open"));
  return app;
}
const ask = (env: object, path: string, method = "GET") => suspendApp().request(path, { method }, env);

test("only STORE_SUSPENDED=1 suspends", () => {
  assert.equal(storeSuspended({ STORE_SUSPENDED: "1" }), true);
  for (const v of [undefined, "", "0", "true", "yes", " 1"]) assert.equal(storeSuspended({ STORE_SUSPENDED: v }), false, String(v));
});

test("a store that is not suspended is untouched", async () => {
  for (const p of ["/", "/shop", "/shop/checkout", "/account", "/api/cms/newsletter"]) assert.equal(await (await ask({}, p)).text(), "open", p);
});

test("a suspended store closes the shop, checkout, account and API with a plain 503", async () => {
  for (const [p, m] of [["/", "GET"], ["/shop", "GET"], ["/shop/some-product", "GET"], ["/shop/cart", "POST"], ["/shop/checkout", "POST"], ["/account/login", "GET"], ["/pages/about", "HEAD"]]) {
    const r = await ask({ STORE_SUSPENDED: "1" }, p, m);
    assert.equal(r.status, 503, `${m} ${p}`);
    assert.equal(r.headers.get("retry-after"), "3600");
    assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.match(r.headers.get("content-security-policy")!, /default-src 'none'/);
  }
  const api = await ask({ STORE_SUSPENDED: "1" }, "/api/cms/newsletter", "POST");
  assert.deepEqual([api.status, await api.json()], [503, { error: "store_suspended" }]);
});

test("the closed page names the shop, escaped, and offers no shop links", async () => {
  const html = await (await ask({ STORE_SUSPENDED: "1" }, "/")).text();
  assert.match(html, /&lt;b&gt;Mint&lt;\/b&gt; &amp; Co is closed for now/);
  assert.ok(!html.includes("<b>Mint"));
  assert.ok(!html.includes("href="));
});

test("the admin, health, images and paid downloads stay open while suspended", async () => {
  for (const p of ["/admin", "/admin/orders", "/health", "/media/p/a.webp", "/download/abc"]) assert.equal(await (await ask({ STORE_SUSPENDED: "1" }, p)).text(), "open", p);
});

test("robots.txt tells crawlers to stay away while suspended", async () => {
  const r = await ask({ STORE_SUSPENDED: "1" }, "/robots.txt");
  assert.deepEqual([r.status, await r.text()], [200, "User-agent: *\nDisallow: /\n"]);
});

test("the two-step notice links to the passkey section, which exists", () => {
  const [path, anchor] = TWO_STEP_NOTICE.cta.href.split("#");
  assert.equal(path, "/admin/settings/staff");
  const settings = readFileSync(new URL("../src/routes/admin/settings.tsx", import.meta.url), "utf8");
  assert.match(settings, new RegExp(`id="${anchor}"`));
  assert.match(settings, /id="st-totp"/);
});

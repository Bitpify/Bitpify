// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { b64url } from "../src/core/seal.ts";
import {
  accessState, accessTerms, allDigital, checkDownloadToken, cleanFileName, contentDisposition, downloadToken, parseKeys, MAX_KEY_LENGTH,
} from "../src/core/digital.ts";
import { MEDIA_KEY_RE } from "../src/lib/media.ts";
import { initPii } from "../src/lib/pii.ts";
import { addKeys, assignKeys, digitalBlock, fillPendingKeys, grantAccess, isDigitalOnly, poolCounts, resetAccess, revokeAccess } from "../src/lib/digital.ts";
import { placeOrder, type OrderEnv } from "../src/core/placeOrder.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import { seedCatalog } from "../src/core/catalog.ts";

const SECRET = "order-link-secret-for-tests-0123456789";

test("download tokens are bound to the order and the file", async () => {
  const t = await downloadToken(SECRET, "EXM-20261128-0a0b0c0d", "0123456789abcdef");
  assert.match(t, /^[a-f0-9]{32}$/);
  assert.equal(await checkDownloadToken(SECRET, "EXM-20261128-0a0b0c0d", "0123456789abcdef", t), true);
  assert.equal(await checkDownloadToken(SECRET, "EXM-20261128-0a0b0c0e", "0123456789abcdef", t), false, "another order");
  assert.equal(await checkDownloadToken(SECRET, "EXM-20261128-0a0b0c0d", "fedcba9876543210", t), false, "another file");
  assert.equal(await checkDownloadToken("another-secret", "EXM-20261128-0a0b0c0d", "0123456789abcdef", t), false, "another key");
  for (const bad of [undefined, "", "x".repeat(32), t.toUpperCase(), t + "0"]) assert.equal(await checkDownloadToken(SECRET, "EXM-20261128-0a0b0c0d", "0123456789abcdef", bad), false, String(bad));
  assert.equal(await checkDownloadToken(SECRET, "EXM-20261128-0a0b0c0d", "../../etc", t), false, "file id shape");
  await assert.rejects(() => downloadToken("", "o", "f"), /ORDER_LINK_SECRET/);
});

test("access: terms from the paid time, then revoked, expired and used up", () => {
  const paid = Date.UTC(2026, 10, 28);
  assert.deepEqual(accessTerms({ downloadDays: 30, downloadLimit: 5 }, paid), { expiresAt: paid + 30 * 86_400_000, maxDownloads: 5 });
  assert.deepEqual(accessTerms({ downloadDays: 0, downloadLimit: 0 }, paid), { expiresAt: null, maxDownloads: 0 });
  const a = { expires_at: paid + 1000, max_downloads: 2, downloads: 0, revoked_at: null };
  assert.equal(accessState(a, paid), "ok");
  assert.equal(accessState({ ...a, downloads: 2 }, paid), "used_up");
  assert.equal(accessState({ ...a, max_downloads: 0, downloads: 99 }, paid), "ok", "0 = no limit");
  assert.equal(accessState(a, paid + 1000), "expired");
  assert.equal(accessState({ ...a, expires_at: null }, paid + 10 ** 12), "ok", "no end date");
  assert.equal(accessState({ ...a, revoked_at: paid }, paid), "revoked");
});

test("file names are safe to keep and to send in a header", () => {
  assert.equal(cleanFileName("C:\\Users\\me\\Guide v2.pdf"), "Guide v2.pdf");
  assert.equal(cleanFileName("../../etc/passwd"), "passwd");
  assert.equal(cleanFileName('a"b\r\nc.zip'), "abc.zip");
  assert.equal(cleanFileName(".."), "download");
  assert.equal(cleanFileName(""), "download");
  assert.equal(cleanFileName("x".repeat(400)).length, 150);
  const h = contentDisposition("Café menu; v1 (final).pdf");
  assert.match(h, /^attachment; filename="Caf_ menu_ v1 \(final\)\.pdf"; filename\*=UTF-8''Caf%C3%A9%20menu%3B%20v1%20%28final%29\.pdf$/);
  assert.ok(!/[\r\n]/.test(contentDisposition("a\r\nSet-Cookie: x=1")));
});

test("private files never match the public media path", () => {
  assert.equal(MEDIA_KEY_RE.test("digital/ebook/0123456789abcdef"), false);
  assert.equal(MEDIA_KEY_RE.test("products/ebook/0123456789abcdef.png"), true);
});

test("pasted keys: trimmed, blank lines and repeats dropped, bad keys refused", () => {
  assert.deepEqual(parseKeys(" AAA-1 \r\n\r\nBBB-2\nAAA-1\n"), { keys: ["AAA-1", "BBB-2"], error: null });
  assert.match(parseKeys(`ok\n${"x".repeat(MAX_KEY_LENGTH + 1)}`).error!, /Line 2/);
  assert.match(parseKeys("ok\nbad\u0007key").error!, /Line 2/);
  assert.match(parseKeys(Array.from({ length: 1001 }, (_, i) => `K${i}`).join("\n")).error!, /1000/);
  assert.deepEqual(parseKeys(""), { keys: [], error: null });
});

test("digital-only means every line", () => {
  assert.equal(allDigital(["digital", "digital"]), true);
  assert.equal(allDigital(["digital", "physical"]), false);
  assert.equal(allDigital(["digital", undefined]), false);
  assert.equal(allDigital([]), false);
});

// ── With D1 ───────────────────────────────────────────────────────────────
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
const KEYS = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))),
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }),
  PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
};
let env: any;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "digital-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db, true);
  await ensureStockRows(db);
  assert.equal(await initPii(KEYS as any), true);
  env = { DB: db, ORDER_LINK_SECRET: SECRET, PUBLIC_URL: "https://shop.example.com", ...KEYS };
  const t = Date.now();
  await db.batch([
    db.prepare("INSERT INTO products (slug, name, price_cents, description, status, sort_key, specs, images, created_at, updated_at, kind, download_days, download_limit, license_keys) VALUES ('ebook', 'Ebook', 900, '', 'active', 1, '[]', '[]', ?1, ?1, 'digital', 10, 3, 0)").bind(t),
    db.prepare("INSERT INTO products (slug, name, price_cents, description, status, sort_key, specs, images, created_at, updated_at, kind, download_days, download_limit, license_keys) VALUES ('app', 'App licence', 2000, '', 'active', 2, '[]', '[]', ?1, ?1, 'digital', 0, 0, 1)").bind(t),
    db.prepare("INSERT OR REPLACE INTO stock (slug, qty) VALUES ('ebook', 100), ('app', 100), ('silver-bar-1oz', 100)"),
    db.prepare("INSERT INTO product_files (id, product_slug, r2_key, name, size, created_at) VALUES ('0123456789abcdef', 'ebook', 'digital/ebook/0123456789abcdef', 'Ebook.pdf', 1234, ?1)").bind(t),
  ]);
});

after(async () => { await mf.dispose(); });

const order = async (id: string, lines: [string, number][], status = "paid") => {
  const iso = new Date().toISOString();
  await db.batch([
    db.prepare("INSERT INTO orders (id, status, currency, total_cents, buyer_name, buyer_email, buyer_country, ack_pay_invoiced, ack_read_pay_page, ack_optional, created_at, updated_at) VALUES (?1, ?2, 'EUR', 100, '[sealed]', '[sealed]', 'Germany', 1, 1, 0, ?3, ?3)").bind(id, status, iso),
    ...lines.map(([slug, q]) => db.prepare("INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents) VALUES (?1, ?2, ?3, 100, ?4)").bind(id, slug, q, q * 100)),
  ]);
};

test("paid: access opens once, with the product's terms of that moment", async () => {
  await order("EXM-20261128-00000001", [["ebook", 1], ["silver-bar-1oz", 1]]);
  const paidAt = Date.now();
  assert.equal(await grantAccess(db, "EXM-20261128-00000001", paidAt), 1);
  await db.prepare("UPDATE products SET download_days = 99, download_limit = 99 WHERE slug = 'ebook'").run();
  await grantAccess(db, "EXM-20261128-00000001", paidAt + 5000);
  const a = await db.prepare("SELECT * FROM order_downloads WHERE order_id = 'EXM-20261128-00000001'").all<any>();
  assert.equal(a.results.length, 1, "idempotent");
  assert.equal(a.results[0].expires_at, paidAt + 10 * 86_400_000);
  assert.equal(a.results[0].max_downloads, 3, "later changes don't rewrite what was sold");
  await db.prepare("UPDATE products SET download_days = 10, download_limit = 3 WHERE slug = 'ebook'").run();
  assert.equal(await isDigitalOnly(db, "EXM-20261128-00000001"), false, "a mixed order still ships");
});

test("the order's block: signed links while open, none once revoked; reset reopens", async () => {
  await order("EXM-20261128-00000002", [["ebook", 1]]);
  await grantAccess(db, "EXM-20261128-00000002");
  assert.equal(await isDigitalOnly(db, "EXM-20261128-00000002"), true);
  let d = await digitalBlock(env, "EXM-20261128-00000002", "guest");
  const url = d.items[0].files[0].url!;
  assert.ok(url.startsWith("https://shop.example.com/download/EXM-20261128-00000002/0123456789abcdef?t="));
  assert.equal(await checkDownloadToken(SECRET, "EXM-20261128-00000002", "0123456789abcdef", new URL(url).searchParams.get("t")), true);
  assert.equal(await revokeAccess(db, "EXM-20261128-00000002"), 1);
  d = await digitalBlock(env, "EXM-20261128-00000002", "guest");
  assert.equal(d.items[0].access!.state, "revoked");
  assert.equal(d.items[0].files[0].url, null, "no link once revoked");
  await db.prepare("UPDATE order_downloads SET downloads = 3, expires_at = 1 WHERE order_id = 'EXM-20261128-00000002'").run();
  assert.equal(await resetAccess(db, "EXM-20261128-00000002"), 1);
  d = await digitalBlock(env, "EXM-20261128-00000002", "guest");
  assert.equal(d.items[0].access!.state, "ok");
  assert.equal(d.items[0].access!.downloads, 0);
  assert.ok(d.items[0].access!.expiresAt! > Date.now() + 9 * 86_400_000, "an ended period restarts from today");
});

test("license keys: unique in the pool, one per unit, never handed out twice", async () => {
  let r = await addKeys(db, "app", ["KEY-A", "KEY-B", "KEY-C"]);
  assert.deepEqual(r, { added: 3, duplicates: 0 });
  r = await addKeys(db, "app", ["KEY-B", "KEY-D"]);
  assert.deepEqual(r, { added: 1, duplicates: 1 }, "a key already in the pool is skipped");
  const row = await db.prepare("SELECT sealed, hint FROM license_keys WHERE hint = 'EY-A'").first<any>();
  assert.ok(row && !row.sealed.includes("KEY-A"), "keys are stored sealed");

  await order("EXM-20261128-00000003", [["app", 3]]);
  await order("EXM-20261128-00000004", [["app", 2]]);
  const [x, y] = await Promise.all([assignKeys(env, null, "EXM-20261128-00000003"), assignKeys(env, null, "EXM-20261128-00000004")]);
  assert.equal(x.assigned + y.assigned, 4);
  assert.equal(x.missing + y.missing, 1, "the pool ran out: one key is owed");
  const all = await db.prepare("SELECT order_id, COUNT(*) AS n FROM license_keys GROUP BY order_id").all<any>();
  assert.equal(all.results.reduce((n: number, z: any) => n + (z.order_id ? z.n : 0), 0), 4);
  assert.deepEqual(await poolCounts(db, "app"), { available: 0, assigned: 4 });
  assert.equal((await assignKeys(env, null, "EXM-20261128-00000003")).assigned, 0, "assigning again is a no-op");

  // Each buyer sees their own keys: in full in the account and email, once on the guest link.
  const owed = x.missing ? "EXM-20261128-00000003" : "EXM-20261128-00000004";
  let d = await digitalBlock(env, owed, "guest");
  assert.equal(d.pendingKeys, 1);
  assert.ok(d.items[0].keys.every((k) => k.key && k.key.startsWith("KEY-")));
  d = await digitalBlock(env, owed, "guest");
  assert.ok(d.items[0].keys.every((k) => k.key === null && k.hint), "the guest link shows each key once");
  d = await digitalBlock(env, owed, "owner");
  assert.ok(d.items[0].keys.every((k) => k.key), "the signed-in buyer always sees them");
  d = await digitalBlock(env, owed, "staff");
  assert.ok(d.items[0].keys.every((k) => k.key === null), "staff never see keys");

  // New keys go to the waiting order first.
  await addKeys(db, "app", ["KEY-E", "KEY-F"]);
  const links: string[] = [];
  const settings = { store_name: "Example", contact_email: "shop@example.com", low_stock_threshold: 5, email_templates: "" } as any;
  const filled = await fillPendingKeys({ ...env, DEV: "1" }, settings, "app", async (id) => { links.push(id); return `https://shop.example.com/account/order/${id}`; });
  assert.equal(filled, 1);
  assert.deepEqual(links, [owed]);
  assert.equal((await digitalBlock(env, owed, "owner")).pendingKeys, 0);
  assert.deepEqual(await poolCounts(db, "app"), { available: 1, assigned: 5 });
  const keys = await db.prepare("SELECT key_idx FROM license_keys").all<any>();
  assert.equal(new Set(keys.results.map((k: any) => k.key_idx)).size, keys.results.length);
});

test("checkout: a digital-only cart needs no address and has no shipping; a mixed one still does", async () => {
  const placeEnv: OrderEnv = { DB: db as any, PII_SEAL_PUBLIC_KEY: KEYS.PII_SEAL_PUBLIC_KEY, PII_INDEX_KEY: KEYS.PII_INDEX_KEY };
  const post = (body: unknown) => new Request("http://shop.test/api/orders", {
    method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" }, body: JSON.stringify(body),
  });
  const base = { buyer: { name: "Mara Lindqvist", email: "mara@example.com", country: "Sweden" }, acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "" };
  let res = await placeOrder({ request: post({ ...base, lines: [{ slug: "ebook", qty: 1 }] }), env: placeEnv, skipTurnstile: true, autoInvoice: false, ipLimitPerHour: 100 });
  assert.equal(res.status, 201, await res.clone().text());
  const { orderId } = (await res.json()) as { orderId: string };
  const o = await db.prepare("SELECT buyer_address, buyer_phone, shipping_rate, shipping_quote_cents, buyer_country FROM orders WHERE id = ?1").bind(orderId).first<any>();
  assert.deepEqual(o, { buyer_address: null, buyer_phone: null, shipping_rate: null, shipping_quote_cents: null, buyer_country: "Sweden" });

  res = await placeOrder({ request: post({ ...base, buyer: { ...base.buyer, email: "mixed@example.com" }, lines: [{ slug: "ebook", qty: 1 }, { slug: "silver-bar-1oz", qty: 1 }] }), env: placeEnv, skipTurnstile: true, autoInvoice: false, ipLimitPerHour: 100 });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { field: string }).field, "buyer.address", "something ships: the address is required");
});

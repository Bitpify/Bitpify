// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { loadProducts, getProduct } from "../src/core/catalog.ts";
import { autoMapping, readCustomers, readProducts, readTable, type Table } from "../src/core/shopImport.ts";
import { applyCustomers, applyProducts, applyRedirects, planCustomers, previewRedirects } from "../src/lib/shopImport.ts";
import { imageCounts, imageStep, retryFailed, failedImages } from "../src/lib/importImages.ts";
import { eidx, initPii, openRow } from "../src/lib/pii.ts";
import { allowed, required } from "../src/lib/permissions.ts";
import type { Env } from "../src/types.ts";

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]);

let mf: Miniflare;
let db: any;
let env: Env;

before(async () => {
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response('')}}", d1Databases: ["DB"], r2Buckets: ["MEDIA"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  env = { DB: db, MEDIA: await mf.getR2Bucket("MEDIA") } as unknown as Env;
  const jwk = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
  await initPii({ PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop", PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as unknown as Env);
});
after(async () => { await mf.dispose(); });

const table = (text: string) => readTable(text) as Table;
const count = async (sql: string) => (await db.prepare(sql).first()).n as number;
const snapshot = async () => JSON.stringify(await db.batch(["SELECT * FROM products ORDER BY slug", "SELECT * FROM product_variants ORDER BY product_slug, id", "SELECT * FROM stock ORDER BY slug", "SELECT * FROM redirects ORDER BY from_path", "SELECT * FROM import_images ORDER BY id"].map((s) => db.prepare(s)))  .then((r: any[]) => r.map((x) => x.results)));

const PRODUCTS = "Handle,Title,Option1 Name,Option1 Value,Variant SKU,Variant Price,Variant Inventory Qty,Image Src,Variant Image\n"
  + "Tee_One,Tee,Size,S,T-S,10.00,4,https://img.example.com/ok.png,https://img.example.com/small.png\nTee_One,,,L,T-L,11.00,2,,\n"
  + "mug,Mug,,,,5.00,1,https://img.example.com/away.png,\n";

async function importProducts(csv: string, choices = { update: false, publish: false, setStock: false, redirects: true }) {
  const t = table(csv);
  const map = autoMapping("products", t.header);
  const sources = readProducts(t, map);
  const total = { created: 0, updated: 0, skipped: 0, redirects: 0, failed: [] as string[] };
  for (let at = 0; at < sources.length; at += 1) {
    const s = await applyProducts(db, sources, map, choices, at, "owner", 1);
    total.created += s.created; total.updated += s.updated; total.skipped += s.skipped; total.redirects += s.redirects; total.failed.push(...s.failed);
  }
  return total;
}

test("products are created in steps with variants, stock, redirects and queued images; a second run changes nothing", async () => {
  const first = await importProducts(PRODUCTS);
  assert.deepEqual([first.created, first.redirects, first.failed], [2, 2, []]);
  const tee = (await getProduct(db, "tee-one"))!;
  assert.equal(tee.status, "draft");
  assert.deepEqual(tee.variants.map((v) => [v.title, v.sku, v.priceCents]), [["S", "T-S", 1000], ["L", "T-L", 1100]]);
  assert.equal((await db.prepare("SELECT to_url FROM redirects WHERE from_path = '/products/Tee_One'").first()).to_url, "/shop/tee-one");
  assert.equal((await imageCounts(db)).pending, 3);
  const before = await snapshot();
  const again = await importProducts(PRODUCTS);
  assert.deepEqual([again.created, again.updated, again.skipped, again.redirects], [0, 0, 2, 0]);
  // Even when asked to update, a file that says nothing new writes nothing.
  const forced = await importProducts(PRODUCTS, { update: true, publish: true, setStock: true, redirects: true });
  assert.deepEqual([forced.created, forced.updated, forced.skipped], [0, 0, 2]);
  assert.equal(await snapshot(), before);
});

test("updating changes what differs, and leaves stock and empty cells alone unless asked", async () => {
  await db.prepare("UPDATE stock SET qty = 1 WHERE slug = 'mug'").run();
  await db.prepare("UPDATE products SET vendor = 'Kept' WHERE slug = 'mug'").run();
  const res = await importProducts("Handle,Title,Vendor,Variant Price,Variant Inventory Qty\nmug,Mug,,6.00,9\n", { update: true, publish: true, setStock: false, redirects: false });
  assert.equal(res.updated, 1);
  const mug = (await getProduct(db, "mug"))!;
  assert.deepEqual([mug.priceCents, mug.vendor, mug.status], [600, "Kept", "draft"]);
  assert.equal(await count("SELECT qty AS n FROM stock WHERE slug = 'mug'"), 1);
});

test("more than 100 products with options still load (D1 binds at most 100 parameters)", async () => {
  const rows = Array.from({ length: 105 }, (_, i) => `many-${i},Item ${i},Size,S,1.00`);
  const res = await importProducts(`Handle,Title,Option1 Name,Option1 Value,Variant Price\n${rows.join("\n")}\n`, { update: false, publish: false, setStock: false, redirects: false });
  assert.equal(res.created, 105);
  assert.equal((await loadProducts(db)).filter((p) => p.variants.length).length, 106);
});

test("images: fetched in steps, hostile redirects refused, failures listed and retried", async () => {
  const seen: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push(url);
    assert.equal(init.redirect, "manual");
    if (url.endsWith("away.png")) return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } });
    if (url.endsWith("small.png")) return new Response("<html>no</html>", { headers: { "content-type": "image/png" } });
    return new Response(PNG);
  }) as unknown as typeof fetch;
  let steps = 0;
  while ((await imageCounts(db)).pending && steps++ < 10) await imageStep(env, fetchImpl, 1);
  assert.deepEqual(await imageCounts(db), { pending: 0, done: 1, failed: 2 });
  assert.ok(!seen.some((u) => u.includes("169.254")));
  assert.match((await failedImages(db)).map((f) => f.error).join(), /IP addresses/);
  assert.equal((await getProduct(db, "tee-one"))!.images.length, 1);
  // Retried: now it answers, and the variant shows it. A running copy is not taken twice.
  assert.equal(await retryFailed(db), 2);
  const good = (async () => new Response(PNG)) as unknown as typeof fetch;
  await Promise.all([imageStep(env, good, 5), imageStep(env, good, 5)]);
  assert.equal((await getProduct(db, "tee-one"))!.images.length, 2);
  assert.equal((await getProduct(db, "mug"))!.images.length, 1);
  assert.ok((await getProduct(db, "tee-one"))!.variants[0].image);
});

test("images over the size cap or the storage quota are not kept", async () => {
  await db.prepare("INSERT INTO import_images (product_slug, url, created_at) VALUES ('mug', 'https://img.example.com/huge.png', 0)").run();
  const huge = (async () => new Response(new Uint8Array(1_100_000), { headers: {} })) as unknown as typeof fetch;
  await imageStep({ ...env, IMAGE_MAX_MB: "1" }, huge);
  assert.match((await failedImages(db))[0].error, /over/);
  await retryFailed(db);
  await imageStep({ ...env, MEDIA_QUOTA_MB: "junk" }, (async () => new Response(PNG)) as unknown as typeof fetch);
  assert.match((await failedImages(db))[0].error, /storage/);
  assert.equal((await getProduct(db, "mug"))!.images.length, 1);
});

const CUSTOMERS = "Email,First Name,Last Name,Accepts Email Marketing,Default Address Address1,Default Address City,Default Address Country Code,Default Address Zip,Tags,Note\n"
  + "ada@example.com,Ada,Lovelace,yes,1 Road,Leeds,GB,LS1,vip,Met at a fair\nbob@example.com,Bob,,no,,,,,,\ncara@example.com,Cara,,yes,,,,,,\n";
const customers = () => { const t = table(CUSTOMERS); return readCustomers(t, autoMapping("customers", t.header)); };

test("customers are stored sealed, subscribed only with consent, and a second run changes nothing", async () => {
  const cara = await eidx("cara@example.com");
  await db.prepare("INSERT INTO cms_subscribers (email, status, source, unsub_token, created_at, updated_at) VALUES (?1, 'unsubscribed', 'form', 't', 0, 0)").bind(cara).run();
  const list = customers();
  const first = await applyCustomers(db, list, { update: false, subscribe: true }, 0, 1000, 2);
  const second = await applyCustomers(db, list, { update: false, subscribe: true }, 2, 1000, 2);
  assert.deepEqual([first.created + second.created, first.subscribed + second.subscribed], [3, 1]);
  assert.equal((await db.prepare("SELECT status FROM cms_subscribers WHERE email = ?1").bind(cara).first()).status, "unsubscribed");
  assert.equal(await count("SELECT COUNT(*) AS n FROM cms_subscribers WHERE status = 'subscribed'"), 1);
  const dump = JSON.stringify((await db.batch(["cms_customers", "cms_addresses", "cms_customer_notes", "cms_subscribers"].map((t) => db.prepare(`SELECT * FROM ${t}`)))).map((r: any) => r.results));
  assert.doesNotMatch(dump, /example\.com|Lovelace|Leeds|Met at a fair|vip/);
  const row = await db.prepare("SELECT id, password_hash, email_verified_at, pii FROM cms_customers WHERE email = ?1").bind(await eidx("ada@example.com")).first();
  assert.deepEqual([row.password_hash, row.email_verified_at], ["!imported", null]);
  assert.equal((await openRow<{ first_name: string }>("cms_customers", row.id, row.pii)).first_name, "Ada");
  const again = await applyCustomers(db, list, { update: true, subscribe: true }, 0);
  assert.deepEqual(again, { created: 0, updated: 0, skipped: 3, subscribed: 0 });
});

test("an existing account is only changed when the owner asks", async () => {
  const changed = customers().map((c) => (c.email === "bob@example.com" ? { ...c, firstName: "Robert", tags: "new" } : c));
  assert.equal((await planCustomers(db, changed, { update: false, subscribe: true }))[1].item.action, "skip");
  const res = await applyCustomers(db, changed, { update: true, subscribe: true }, 0);
  assert.equal(res.updated, 1);
  const row = await db.prepare("SELECT id, password_hash, pii FROM cms_customers WHERE email = ?1").bind(await eidx("bob@example.com")).first();
  assert.equal((await openRow<{ first_name: string }>("cms_customers", row.id, row.pii)).first_name, "Robert");
  assert.equal(row.password_hash, "!imported");
});

test("imported redirects never replace one that exists or cover a live page", async () => {
  await db.prepare("INSERT INTO redirects (from_path, to_url, created_at) VALUES ('/kept', '/shop/mug', 0)").run();
  const list = [{ line: 2, from: "/kept", to: "/shop/other" }, { line: 3, from: "/blogs/news", to: "/shop" }, { line: 4, from: "/shop/mug", to: "/shop" }, { line: 5, from: "/pages/old", to: "/pages/new" }];
  const items = await previewRedirects(db, list);
  assert.deepEqual(items.map((i) => i.action), ["skip", "skip", "skip", "create"]);
  assert.equal(await applyRedirects(db, items, "owner"), 1);
  assert.equal(await applyRedirects(db, items, "owner"), 0);
});

test("the import pages are the owner's alone", () => {
  for (const p of ["/import", "/import/apply", "/import/images/step"]) assert.equal(required(p), "owner", p);
  assert.equal(allowed({ role: "staff", permissions: "products,customers,content,export" }, "/import"), false);
});

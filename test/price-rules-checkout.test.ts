// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Price rules at checkout: who gets them, how they sit with discounts, and what the order records. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import { initPii } from "../src/lib/pii.ts";
import { applyMigrations } from "./sql.ts";

const SLUG = "silver-bar-1oz"; // 59.00
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let orders = 0;

const noFetch: typeof fetch = async () => new Response("missing", { status: 404 });
const env = () => ({ DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" }) as never;

async function place(qty: number, customer: { id: string; verified: boolean } | null = null, codes: string[] = []) {
  const res = await placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST",
      headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
      body: JSON.stringify({
        lines: [{ slug: SLUG, qty }], discountCodes: codes, acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
        buyer: { name: "Test Buyer", email: `buyer${++orders}@example.com`, country: "Portugal", address: "1 Example Street", city: "Lisbon", postalCode: "1100-001", phone: "+351000000" },
      }),
    }),
    env: env(), skipTurnstile: true, fetchImpl: noFetch, customer, autoInvoice: false, ipLimitPerHour: 100,
  });
  assert.equal(res.status, 201, await res.clone().text());
  const { orderId } = (await res.json()) as { orderId: string };
  const order = await db.prepare("SELECT subtotal_cents, discount_cents, total_cents, vat_cents, shipping_quote_cents, discount_lines FROM orders WHERE id = ?1").bind(orderId)
    .first<{ subtotal_cents: number; discount_cents: number; total_cents: number; vat_cents: number | null; shipping_quote_cents: number | null; discount_lines: string | null }>();
  const rows = (JSON.parse(order!.discount_lines ?? "[]") as Array<{ title: string; amountCents: number }>).map((r) => [r.title, r.amountCents]);
  const line = await db.prepare("SELECT break_cents FROM order_lines WHERE order_id = ?1").bind(orderId).first<{ break_cents: number }>();
  return { ...order!, rows, breakCents: line!.break_cents };
}

const addRule = (title: string, tiers: Array<{ qty: number; value: number }>, extra: { segment?: string; allowDiscounts?: number } = {}) =>
  db.prepare("INSERT INTO price_rules (title, segment_id, value_kind, tiers, allow_discounts, created_at, updated_at) VALUES (?1, ?2, 'percent', ?3, ?4, 0, 0)")
    .bind(title, extra.segment ?? null, JSON.stringify(tiers), extra.allowDiscounts ?? 1).run();

const customer = async (id: string, verified: boolean) => {
  await db.prepare("INSERT OR IGNORE INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at) VALUES (?1, ?2, 'x', ?3, 0, 0)").bind(id, `${id}-idx`, verified ? 1 : null).run();
  return { id, verified };
};

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "price-rules" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db as never);
  await ensureStockRows(db as never);
  await initPii(SEAL as never);
});
after(() => mf.dispose());
beforeEach(async () => {
  for (const t of ["price_rules", "discount_redemptions", "discounts", "customer_segments", "order_lines", "orders"]) await db.prepare(`DELETE FROM ${t}`).run();
  await db.prepare("UPDATE stock SET qty = 100 WHERE slug = ?1").bind(SLUG).run();
});

test("a quantity break is recorded on the order as its own saving", async () => {
  await addRule("Bulk", [{ qty: 5, value: 10 }]);
  assert.equal((await place(4)).discount_cents, 0);
  const o = await place(5);
  assert.deepEqual([o.subtotal_cents, o.discount_cents, o.total_cents], [29_500, 2950, 26_550]);
  assert.deepEqual(o.rows, [["Bulk", 2950]]);
  assert.equal(o.breakCents, 2950);
});

test("a segment price is only for a signed-in, verified member", async () => {
  await db.prepare("INSERT INTO customer_segments (id, name, filters, created_at) VALUES ('s1', 'Trade', '{\"account\":\"verified\"}', 0)").run();
  await db.prepare("INSERT INTO customer_segments (id, name, filters, created_at) VALUES ('s2', 'Big', '{\"min_orders\":50}', 0)").run();
  await addRule("Trade", [{ qty: 1, value: 30 }], { segment: "s1" });
  await addRule("Big buyers", [{ qty: 1, value: 50 }], { segment: "s2" });
  await addRule("Gone", [{ qty: 1, value: 90 }], { segment: "deleted" });
  assert.equal((await place(1)).discount_cents, 0, "a guest typing an email gets nothing");
  assert.equal((await place(1, await customer("cu-unverified", false))).discount_cents, 0);
  assert.deepEqual((await place(1, await customer("cu-member", true))).rows, [["Trade", 1770]]);
});

test("a code comes off the lowered price, unless the rule says no", async () => {
  await db.prepare("INSERT INTO discounts (method, code, title, type, value_kind, value, starts_at, created_at, updated_at) VALUES ('code', 'TEN', 'TEN', 'order', 'percent', 10, 0, 0, 0)").run();
  await addRule("Bulk", [{ qty: 2, value: 50 }]);
  const o = await place(2, null, ["TEN"]);
  assert.equal(o.discount_cents, 5900 + 590);
  await db.prepare("UPDATE price_rules SET allow_discounts = 0").run();
  const res = await place(1, null, ["TEN"]);
  assert.equal(res.discount_cents, 590, "below the break, the code works as usual");
});

test("VAT is worked out on the price paid: a break comes off once", async () => {
  await db.prepare("INSERT INTO cms_settings(key, value) VALUES ('tax_mode', 'inclusive')").run();
  await db.prepare("INSERT OR REPLACE INTO tax_rates(country, rate_bps, updated_at) VALUES ('PT', 2100, 0)").run();
  await addRule("Bulk", [{ qty: 10, value: 20 }]);
  const o = await place(10);
  assert.equal(o.total_cents, 47_200);
  const paid = o.total_cents + (o.shipping_quote_cents ?? 0);
  assert.ok(Math.abs((o.vat_cents ?? 0) - Math.round((paid * 2100) / 12_100)) <= 1, `vat ${o.vat_cents} on ${paid}`);
  await db.prepare("DELETE FROM cms_settings WHERE key = 'tax_mode'").run();
});

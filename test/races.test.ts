// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { loadProducts, resetCatalogSeedForTests, seedCatalog } from "../src/core/catalog.ts";
import { consumeToken, takeAdmin2fa } from "../src/core/oneTimeToken.ts";
import { sha256Hex } from "../src/core/receipt.ts";
import { createOrderId, ensureStockRows, reserveOrder, StockError } from "../src/core/stock.ts";
import { applyMigrations } from "./sql.ts";

type D1 = Awaited<ReturnType<Miniflare["getD1Database"]>>;

let mf: Miniflare;
let db: D1;

before(async () => {
  mf = newMiniflare({
    modules: true,
    script: `export default { async fetch() { return new Response("ok"); } }`,
    d1Databases: { DB: "race-tokens", SEED: "race-seed", SEED2: "race-seed-2", STOCK: "race-stock" },
    d1Persist: false,
  });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
});

after(async () => {
  await mf.dispose();
});

async function putToken(token: string, kind: string, subject: string, expiresAt: number) {
  await db
    .prepare("INSERT INTO cms_tokens(token_hash, kind, subject, expires_at) VALUES (?1, ?2, ?3, ?4)")
    .bind(await sha256Hex(token), kind, subject, expiresAt)
    .run();
}

function counting(target: D1): { db: D1; prepares: () => number } {
  let n = 0;
  const wrapped = new Proxy(target, {
    get(inner, prop, receiver) {
      if (prop === "prepare") {
        return (sql: string) => {
          n += 1;
          return inner.prepare(sql);
        };
      }
      const value = Reflect.get(inner, prop, receiver);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(inner) : value;
    },
  });
  return { db: wrapped as D1, prepares: () => n };
}

test("one pending admin passkey token is taken by exactly one concurrent caller", async () => {
  const token = "pending-admin-2fa-token";
  await putToken(token, "admin_2fa", "admin-1", Date.now() + 60_000);
  const results = await Promise.all(Array.from({ length: 12 }, () => takeAdmin2fa(db, token, "admin-1")));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(results.filter((ok) => !ok).length, 11);
  assert.equal(await takeAdmin2fa(db, token, "admin-1"), false);
  const row = await db
    .prepare("SELECT used_at FROM cms_tokens WHERE token_hash = ?1")
    .bind(await sha256Hex(token))
    .first<{ used_at: number | null }>();
  assert.equal(typeof row?.used_at, "number");
});

test("an expired or already-used token is not consumed again", async () => {
  const expired = "expired-admin-2fa-token";
  await putToken(expired, "admin_2fa", "admin-1", Date.now() - 1_000);
  assert.equal(await consumeToken(db, "admin_2fa", expired), null);
  const row = await db
    .prepare("SELECT used_at FROM cms_tokens WHERE token_hash = ?1")
    .bind(await sha256Hex(expired))
    .first<{ used_at: number | null }>();
  assert.equal(row?.used_at ?? null, null);

  const once = "reset-token-once";
  await putToken(once, "reset", "customer-1", Date.now() + 60_000);
  assert.equal(await consumeToken(db, "reset", once), "customer-1");
  assert.equal(await consumeToken(db, "reset", once), null);
});

test("catalog seeding runs once per isolate, a concurrent first burst is safe, and it still fills a fresh database", async () => {
  resetCatalogSeedForTests();
  const seedDb = await mf.getD1Database("SEED");
  await applyMigrations(seedDb);
  const first = counting(seedDb);
  await seedCatalog(first.db);
  const once = first.prepares();
  assert.ok(once > 0);
  const products = (await loadProducts(seedDb)).length;
  assert.ok(products > 0);
  await seedCatalog(first.db);
  assert.equal(first.prepares(), once, "a later call does not touch D1");

  resetCatalogSeedForTests();
  const other = await mf.getD1Database("SEED2");
  await applyMigrations(other);
  const burst = counting(other);
  await Promise.all(Array.from({ length: 10 }, () => seedCatalog(burst.db)));
  // Calls that overlap each run the check (a promise cannot be shared between
  // requests on Workers); the seed is INSERT OR IGNORE, so the rows are not doubled.
  assert.equal((await loadProducts(other)).length, products);
  const afterBurst = burst.prepares();
  await seedCatalog(burst.db);
  assert.equal(burst.prepares(), afterBurst, "once the first run has finished, later calls do not touch D1");
});

test("concurrent checkouts for one email hold at most the per-email cap", async () => {
  resetCatalogSeedForTests();
  const orders = await mf.getD1Database("STOCK");
  await applyMigrations(orders);
  await seedCatalog(orders);
  await ensureStockRows(orders);
  await orders.prepare(`UPDATE stock SET qty = 30 WHERE slug = 'silver-bar-1oz'`).run();
  const attempt = () =>
    reserveOrder(orders, {
      id: createOrderId(),
      buyerName: "Grace Hopper",
      buyerEmail: "grace@example.com",
      buyerCountry: "United States",
      lines: [{ slug: "silver-bar-1oz", quantity: 1 }],
      maxOpenOrders: 1,
    });
  const results = await Promise.allSettled([attempt(), attempt(), attempt()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "exactly one checkout wins");
  assert.equal(
    results.filter((r) => r.status === "rejected" && (r.reason as StockError).code === "email_limit").length,
    2,
    "the others refuse without writing anything",
  );
  const open = await orders.prepare(`SELECT COUNT(*) AS n FROM orders WHERE status = 'reserved'`).first<{ n: number }>();
  assert.equal(open?.n, 1, "one order row");
});

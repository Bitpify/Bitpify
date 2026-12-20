// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { applyMigrations } from "./sql.ts";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { getProduct, loadProducts, seedCatalog } from "../src/core/catalog.ts";
import {
  StockError,
  createOrderId,
  ensureStockRows,
  isOrderId,
  readShopStock,
  readStock,
  reserveOrder,
  restoreOrder,
  editReservedOrder,
  recordReturn,
} from "../src/core/stock.ts";

// Products from the example store.config.ts.
const WHITE = "silver-bar-1oz";
const RED = "gold-chip";
const BLUE = "poker-chip-set";
const GREEN = "silver-round";

const SEEDED = {
  [WHITE]: 14,
  [RED]: 14,
  [BLUE]: 109,
  [GREEN]: 107,
} as const;

const buyer = {
  buyerName: "Ada Lovelace",
  buyerEmail: "ada@example.com",
  buyerCountry: "Portugal",
};

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;

async function qty(slug: string): Promise<number | null> {
  return readStock(db, slug);
}

async function orderCount(): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function orderStatus(id: string): Promise<string | null> {
  const row = await db.prepare(`SELECT status FROM orders WHERE id = ?1`).bind(id).first<{ status: string }>();
  return row?.status ?? null;
}

before(async () => {
  mf = newMiniflare({
    modules: true,
    script: `export default { async fetch() { return new Response("ok"); } }`,
    d1Databases: { DB: "stock-unit", SEED: "seed-unit" },
    d1Persist: false,
  });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
});

after(async () => {
  await mf.dispose();
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM order_returns`).run();
  await db.prepare(`DELETE FROM discount_redemptions`).run();
  await db.prepare(`DELETE FROM order_lines`).run();
  await db.prepare(`DELETE FROM orders`).run();
  await db.prepare(`DELETE FROM stock_write_guard`).run();
  for (const [slug, quantity] of Object.entries(SEEDED)) {
    await db.prepare(`UPDATE stock SET qty = ?1 WHERE slug = ?2`).bind(quantity, slug).run();
  }
});

test("the config catalog seeds the products table once, in display order", async () => {
  const products = await loadProducts(db);
  assert.deepEqual(
    products.map((product) => [product.slug, product.priceCents]),
    [
      [WHITE, 5900],
      [RED, 24900],
      [BLUE, 12900],
      [GREEN, 3900],
    ],
  );
  for (const product of products) {
    assert.equal("stock" in product, false);
    assert.equal(product.status, "active");
  }
  // A second seed does nothing, even after edits.
  await db.prepare(`UPDATE products SET price_cents = 6100 WHERE slug = ?1`).bind(WHITE).run();
  await seedCatalog(db);
  assert.equal((await getProduct(db, WHITE))?.priceCents, 6100);
  await db.prepare(`UPDATE products SET price_cents = 5900 WHERE slug = ?1`).bind(WHITE).run();
});

test("deleting every sample product does not bring them back on a cold start", async () => {
  const seedDb = await mf.getD1Database("SEED");
  await applyMigrations(seedDb);
  await seedCatalog(seedDb, true);
  assert.equal((await loadProducts(seedDb)).length, 4);
  await seedDb.prepare(`DELETE FROM stock`).run();
  await seedDb.prepare(`DELETE FROM products`).run();
  await seedCatalog(seedDb, true);
  assert.equal((await loadProducts(seedDb)).length, 0);
});

test("orders are priced from the products table; archived products can't be ordered", async () => {
  await db.prepare(`UPDATE products SET price_cents = 6100 WHERE slug = ?1`).bind(WHITE).run();
  try {
    const order = await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 1 }] });
    assert.equal(order.totalCents, 6100);
  } finally {
    await db.prepare(`UPDATE products SET price_cents = 5900 WHERE slug = ?1`).bind(WHITE).run();
  }
  await db.prepare(`UPDATE products SET status = 'archived' WHERE slug = ?1`).bind(BLUE).run();
  try {
    await assert.rejects(
      reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: BLUE, quantity: 1 }] }),
      (error: unknown) => error instanceof StockError && error.code === "invalid",
    );
  } finally {
    await db.prepare(`UPDATE products SET status = 'active' WHERE slug = ?1`).bind(BLUE).run();
  }
});

test("ensureStockRows creates missing rows at 0 and keeps existing quantities", async () => {
  await db.prepare(`DELETE FROM stock WHERE slug = ?1`).bind(GREEN).run();
  await ensureStockRows(db);
  assert.equal(await qty(GREEN), 0);
  assert.equal(await qty(WHITE), 14);
  await ensureStockRows(db);
  assert.equal(await qty(BLUE), 109);
});

test("reserve prices lines from the catalog and decrements every slug", async () => {
  const id = createOrderId(new Date("2026-11-13T12:00:00Z"));
  assert.equal(isOrderId(id), true);
  assert.match(id, /^EXM-20261113-[a-f0-9]{8}$/);

  const reserved = await reserveOrder(db, {
    id,
    ...buyer,
    lines: [
      { slug: WHITE, quantity: 2 },
      { slug: RED, quantity: 1 },
    ],
  });

  assert.equal(reserved.totalCents, 5900 * 2 + 24900);
  assert.equal(reserved.status, "reserved");
  assert.equal(await qty(WHITE), 12);
  assert.equal(await qty(RED), 13);
  assert.equal(await orderCount(), 1);

  const order = await db
    .prepare(`SELECT total_cents, currency, buyer_email FROM orders WHERE id = ?1`)
    .bind(id)
    .first<{ total_cents: number; currency: string; buyer_email: string }>();
  assert.equal(order?.total_cents, 36700);
  assert.equal(order?.currency, "EUR");
  assert.equal(order?.buyer_email, "ada@example.com");

  const lines = await db
    .prepare(`SELECT slug, quantity, unit_price_cents, line_cents FROM order_lines WHERE order_id = ?1 ORDER BY slug`)
    .bind(id)
    .all<{ slug: string; quantity: number; unit_price_cents: number; line_cents: number }>();
  assert.deepEqual(lines.results, [
    { slug: RED, quantity: 1, unit_price_cents: 24900, line_cents: 24900 },
    { slug: WHITE, quantity: 2, unit_price_cents: 5900, line_cents: 11800 },
  ]);

  const guard = await db.prepare(`SELECT COUNT(*) AS n FROM stock_write_guard`).first<{ n: number }>();
  assert.equal(Number(guard?.n ?? 0), 0);
});

test("a zero-row decrement rolls back the order and earlier decrements", async () => {
  await assert.rejects(
    reserveOrder(db, {
      id: createOrderId(),
      ...buyer,
      lines: [
        { slug: WHITE, quantity: 14 },
        { slug: RED, quantity: 15 },
      ],
    }),
    (error: unknown) => error instanceof StockError && error.code === "unavailable",
  );
  assert.equal(await qty(WHITE), 14);
  assert.equal(await qty(RED), 14);
  assert.equal(await orderCount(), 0);

  const guard = await db.prepare(`SELECT COUNT(*) AS n FROM stock_write_guard`).first<{ n: number }>();
  assert.equal(Number(guard?.n ?? 0), 0);
});

test("unknown slug and oversell leave stock untouched", async () => {
  await assert.rejects(
    reserveOrder(db, {
      id: createOrderId(),
      ...buyer,
      lines: [{ slug: "not-a-chip", quantity: 1 }],
    }),
    (error: unknown) => error instanceof StockError && error.code === "invalid",
  );

  const id = createOrderId();
  await reserveOrder(db, { id, ...buyer, lines: [{ slug: GREEN, quantity: 107 }] });
  assert.equal(await qty(GREEN), 0);
  await assert.rejects(
    reserveOrder(db, {
      id: createOrderId(),
      ...buyer,
      lines: [{ slug: GREEN, quantity: 1 }],
    }),
    (error: unknown) => error instanceof StockError && error.code === "unavailable",
  );
  assert.equal(await qty(GREEN), 0);
  assert.equal(await orderCount(), 1);
});

test("duplicate order id does not decrement twice", async () => {
  const id = createOrderId();
  await reserveOrder(db, { id, ...buyer, lines: [{ slug: WHITE, quantity: 1 }] });
  await assert.rejects(reserveOrder(db, { id, ...buyer, lines: [{ slug: WHITE, quantity: 1 }] }));
  assert.equal(await qty(WHITE), 13);
  assert.equal(await orderCount(), 1);
});

test("qty cannot be updated below zero", async () => {
  await assert.rejects(db.prepare(`UPDATE stock SET qty = -1 WHERE slug = ?1`).bind(WHITE).run());
  assert.equal(await qty(WHITE), 14);
});

test("restore is idempotent and only runs for holding statuses", async () => {
  const reservedId = createOrderId();
  await reserveOrder(db, {
    id: reservedId,
    ...buyer,
    lines: [
      { slug: WHITE, quantity: 2 },
      { slug: BLUE, quantity: 3 },
    ],
  });
  assert.equal(await qty(WHITE), 12);
  assert.equal(await qty(BLUE), 106);

  const first = await restoreOrder(db, reservedId, "cancelled");
  assert.equal(first.restored, true);
  assert.equal(await qty(WHITE), 14);
  assert.equal(await qty(BLUE), 109);
  assert.equal(await orderStatus(reservedId), "cancelled");

  const second = await restoreOrder(db, reservedId, "cancelled");
  assert.equal(second.restored, false);
  assert.equal(await qty(WHITE), 14);
  assert.equal(await qty(BLUE), 109);

  const waitingId = createOrderId();
  await reserveOrder(db, {
    id: waitingId,
    status: "awaiting_payment",
    ...buyer,
    lines: [{ slug: RED, quantity: 4 }],
  });
  assert.equal(await qty(RED), 10);
  const expired = await restoreOrder(db, waitingId, "expired");
  assert.equal(expired.restored, true);
  assert.equal(await qty(RED), 14);
  assert.equal(await orderStatus(waitingId), "expired");
  const again = await restoreOrder(db, waitingId, "cancelled");
  assert.equal(again.restored, false);
  assert.equal(await qty(RED), 14);

  const paidId = createOrderId();
  await reserveOrder(db, { id: paidId, ...buyer, lines: [{ slug: WHITE, quantity: 1 }] });
  await db.prepare(`UPDATE orders SET status = 'paid' WHERE id = ?1`).bind(paidId).run();
  const paid = await restoreOrder(db, paidId, "cancelled");
  assert.equal(paid.restored, false);
  assert.equal(await qty(WHITE), 13);
  assert.equal(await orderStatus(paidId), "paid");

  const missing = await restoreOrder(db, createOrderId(), "expired");
  assert.equal(missing.restored, false);
});

test("invalid orders are rejected before a batch write", async () => {
  await assert.rejects(
    reserveOrder(db, { id: "nope", ...buyer, lines: [{ slug: WHITE, quantity: 1 }] }),
    (error: unknown) => error instanceof StockError && error.code === "invalid",
  );
  await assert.rejects(
    reserveOrder(db, { id: createOrderId(), ...buyer, buyerEmail: "not-an-email", lines: [{ slug: WHITE, quantity: 1 }] }),
    (error: unknown) => error instanceof StockError && error.code === "invalid",
  );
  await assert.rejects(
    reserveOrder(db, { id: createOrderId(), ...buyer, lines: [] }),
    (error: unknown) => error instanceof StockError && error.code === "invalid",
  );
  assert.equal(await qty(WHITE), 14);
  assert.equal(await orderCount(), 0);
  await assert.rejects(
    restoreOrder(db, "EXM-20261113-ZZZZZZZZ", "cancelled"),
    (error: unknown) => error instanceof StockError && error.code === "invalid",
  );
});

test("shop stock degrades when the binding is missing or the read fails", async () => {
  const all = await loadProducts(db);
  const missing = await readShopStock(null, all);
  assert.equal(missing.known, false);
  assert.equal(missing.bySlug[WHITE], null);
  assert.equal(missing.bySlug[GREEN], null);

  const live = await readShopStock(db, all);
  assert.equal(live.known, true);
  assert.equal(live.bySlug[WHITE], 14);
  assert.equal(live.bySlug[BLUE], 109);

  const broken = {
    prepare() {
      return {
        all: async () => {
          throw new Error("no such table: stock");
        },
      };
    },
    batch: async () => [],
  };
  const failed = await readShopStock(broken as never, all);
  assert.equal(failed.known, false);
  assert.equal(failed.bySlug[RED], null);
});

test("variants: each has its own price and stock; the product sells only through them", async () => {
  await db.batch([
    db.prepare(`UPDATE products SET options = ?1 WHERE slug = ?2`).bind(JSON.stringify([{ name: "Finish", values: ["Proof", "Matte"] }]), BLUE),
    db.prepare(`INSERT INTO product_variants (product_slug, id, position, option1, price_cents, sku) VALUES (?1, 'aaaaaaaa', 0, 'Proof', 19900, 'CS-P'), (?1, 'bbbbbbbb', 1, 'Matte', 9900, 'CS-M')`).bind(BLUE),
  ]);
  try {
    await ensureStockRows(db);
    await db.batch([
      db.prepare(`UPDATE stock SET qty = 3 WHERE slug = ?1`).bind(`${BLUE}:aaaaaaaa`),
      db.prepare(`UPDATE stock SET qty = 0 WHERE slug = ?1`).bind(`${BLUE}:bbbbbbbb`),
    ]);
    const p = (await getProduct(db, BLUE))!;
    assert.deepEqual(p.variants.map((v) => [v.key, v.title, v.priceCents, v.sku]), [[`${BLUE}:aaaaaaaa`, "Proof", 19900, "CS-P"], [`${BLUE}:bbbbbbbb`, "Matte", 9900, "CS-M"]]);
    assert.equal(p.minPriceCents, 9900);
    assert.equal(p.maxPriceCents, 19900);

    const shop = await readShopStock(db, [p]);
    assert.equal(shop.bySlug[`${BLUE}:aaaaaaaa`], 3);
    assert.equal(shop.bySlug[BLUE], 3, "the product's own entry is the sum of its variants");

    const id = createOrderId();
    const order = await reserveOrder(db, { id, ...buyer, lines: [{ slug: `${BLUE}:aaaaaaaa`, quantity: 2 }] });
    assert.equal(order.totalCents, 39800, "priced from the variant");
    assert.equal(await qty(`${BLUE}:aaaaaaaa`), 1);
    const line = await db.prepare(`SELECT slug, variant_title FROM order_lines WHERE order_id = ?1`).bind(id).first<{ slug: string; variant_title: string }>();
    assert.deepEqual(line, { slug: `${BLUE}:aaaaaaaa`, variant_title: "Proof" });

    await assert.rejects(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: BLUE, quantity: 1 }] }), (e: StockError) => e.code === "invalid", "the bare slug of a product with variants");
    await assert.rejects(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: `${BLUE}:cccccccc`, quantity: 1 }] }), (e: StockError) => e.code === "invalid", "an unknown variant");
    await assert.rejects(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: `${WHITE}:aaaaaaaa`, quantity: 1 }] }), (e: StockError) => e.code === "invalid", "a variant key on a product without variants");
    await assert.rejects(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: `${BLUE}:bbbbbbbb`, quantity: 1 }] }), (e: StockError) => e.code === "unavailable" && e.slug === `${BLUE}:bbbbbbbb`, "a sold-out variant names its key");

    assert.equal((await restoreOrder(db, id, "cancelled")).restored, true);
    assert.equal(await qty(`${BLUE}:aaaaaaaa`), 3, "cancelling restores the variant's stock");
  } finally {
    await db.batch([
      db.prepare(`DELETE FROM order_lines WHERE slug LIKE ?1 || ':%'`).bind(BLUE),
      db.prepare(`DELETE FROM stock WHERE slug LIKE ?1 || ':%'`).bind(BLUE),
      db.prepare(`DELETE FROM product_variants WHERE product_slug = ?1`).bind(BLUE),
      db.prepare(`UPDATE products SET options = '[]' WHERE slug = ?1`).bind(BLUE),
    ]);
  }
});

test("a discount whose limit filled in the meantime aborts the whole order", async () => {
  const t = Date.now();
  const { id: did } = (await db.prepare(
    `INSERT INTO discounts (method, code, title, type, value_kind, value, usage_limit, once_per_customer, starts_at, active, created_at, updated_at)
     VALUES ('code', 'ONCE', 'ONCE', 'order', 'fixed', 500, 1, 0, ?1, 1, ?1, ?1) RETURNING id`,
  ).bind(t).first<{ id: number }>())!;
  const use = [{ id: did, amountCents: 500, freeShipping: false, title: "ONCE", usageLimit: 1, oncePerCustomer: false }];
  try {
    const first = await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 1 }], discounts: use, emailIdx: "idx-a" });
    assert.equal(first.subtotalCents, 5900);
    assert.equal(first.discountCents, 500);
    assert.equal(first.totalCents, 5400);
    const row = await db.prepare(`SELECT total_cents, subtotal_cents, discount_cents, discount_title FROM orders WHERE id = ?1`).bind(first.id).first();
    assert.deepEqual(row, { total_cents: 5400, subtotal_cents: 5900, discount_cents: 500, discount_title: "ONCE" });

    const before = await orderCount();
    await assert.rejects(
      reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 1 }], discounts: use, emailIdx: "idx-b" }),
      (e: unknown) => e instanceof StockError && e.code === "discount",
    );
    assert.equal(await orderCount(), before, "no order row");
    assert.equal(await qty(WHITE), 13, "no stock held");

    // A lapsed order gives its use back.
    assert.equal((await restoreOrder(db, first.id, "expired")).restored, true);
    const again = await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 1 }], discounts: use, emailIdx: "idx-b" });
    assert.equal(again.totalCents, 5400);

    // Once per customer, by email index.
    const per = [{ ...use[0], usageLimit: null, oncePerCustomer: true }];
    await db.prepare(`UPDATE discounts SET usage_limit = NULL, once_per_customer = 1 WHERE id = ?1`).bind(did).run();
    await assert.rejects(
      reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 1 }], discounts: per, emailIdx: "idx-b" }),
      (e: unknown) => e instanceof StockError && e.code === "discount",
    );
    await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 1 }], discounts: per, emailIdx: "idx-c" });
  } finally {
    await db.prepare(`DELETE FROM discount_redemptions`).run();
    await db.prepare(`DELETE FROM discounts`).run();
  }
});

test("the per-email cap on unpaid orders is enforced inside the reservation batch", async () => {
  const one = { ...buyer, lines: [{ slug: WHITE, quantity: 1 }], maxOpenOrders: 1 };
  await reserveOrder(db, { id: createOrderId(), ...one });
  const before = await orderCount();
  await assert.rejects(
    reserveOrder(db, { id: createOrderId(), ...one }),
    (e: unknown) => e instanceof StockError && e.code === "email_limit",
    "a second open order for the same email",
  );
  assert.equal(await orderCount(), before, "no order row");
  assert.equal(await qty(WHITE), SEEDED[WHITE] - 1, "no extra stock held");

  // The plain-column fallback matches case-insensitively.
  await assert.rejects(
    reserveOrder(db, { id: createOrderId(), ...one, buyerEmail: "ADA@EXAMPLE.COM" }),
    (e: unknown) => e instanceof StockError && e.code === "email_limit",
  );

  // Released orders free the budget.
  await db.prepare(`UPDATE orders SET status = 'cancelled'`).run();
  await reserveOrder(db, { id: createOrderId(), ...one });

  // Without a cap, nothing changes.
  await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 1 }] });
});

test("editing an order request moves stock in one batch and keeps the original prices", async () => {
  const o = await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 2 }] });
  assert.equal(await qty(WHITE), 12);
  // The shop raises the price after the order; the kept line keeps 59.00.
  await db.prepare("UPDATE products SET price_cents = 9900 WHERE slug = ?1").bind(WHITE).run();
  const greenPrice = (await db.prepare("SELECT price_cents AS p FROM products WHERE slug = ?1").bind(GREEN).first<{ p: number }>())!.p;
  try {
    const res = await editReservedOrder(db, o.id, [{ slug: WHITE, quantity: 1 }, { slug: GREEN, quantity: 3 }]);
    assert.equal(await qty(WHITE), 13, "one white back");
    assert.equal(await qty(GREEN), SEEDED[GREEN] - 3);
    assert.equal(res.subtotalCents, 5900 + 3 * greenPrice);
    const row = await db.prepare("SELECT total_cents, subtotal_cents FROM orders WHERE id = ?1").bind(o.id).first<any>();
    assert.deepEqual(row, { total_cents: 5900 + 3 * greenPrice, subtotal_cents: 5900 + 3 * greenPrice });

    // Not enough stock: nothing changes at all.
    await assert.rejects(editReservedOrder(db, o.id, [{ slug: WHITE, quantity: 50 }]), (e: unknown) => e instanceof StockError && e.code === "unavailable");
    assert.equal(await qty(WHITE), 13);
    assert.equal(await qty(GREEN), SEEDED[GREEN] - 3);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM order_lines WHERE order_id = ?1").bind(o.id).first<any>()).n, 2);

    // Once invoiced, it can't be edited.
    await db.prepare("UPDATE orders SET status = 'awaiting_payment' WHERE id = ?1").bind(o.id).run();
    await assert.rejects(editReservedOrder(db, o.id, [{ slug: WHITE, quantity: 1 }]), (e: unknown) => e instanceof StockError && e.code === "invalid");
    assert.equal(await qty(WHITE), 13);
  } finally {
    await db.prepare("UPDATE products SET price_cents = 5900 WHERE slug = ?1").bind(WHITE).run();
  }
});

test("returns can't exceed what was bought, and restock in the same batch", async () => {
  const o = await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 3 }] });
  await assert.rejects(recordReturn(db, o.id, { lines: [{ slug: WHITE, quantity: 1 }], reason: "damaged", note: "", restock: true, refundCents: 0, author: "t" }), /paid or shipped/);
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(o.id).run();
  const r1 = await recordReturn(db, o.id, { lines: [{ slug: WHITE, quantity: 2 }], reason: "damaged", note: "dented", restock: true, refundCents: 11800, author: "t" });
  assert.equal(r1.pieces, 2);
  assert.equal(await qty(WHITE), 13, "two back in stock");
  await assert.rejects(recordReturn(db, o.id, { lines: [{ slug: WHITE, quantity: 2 }], reason: "other", note: "", restock: false, refundCents: 0, author: "t" }), /at most 1/);
  await recordReturn(db, o.id, { lines: [{ slug: WHITE, quantity: 1 }], reason: "changed_mind", note: "", restock: false, refundCents: 0, author: "t" });
  assert.equal(await qty(WHITE), 13, "not restocked");
  await assert.rejects(recordReturn(db, o.id, { lines: [{ slug: WHITE, quantity: 0 }], reason: "other", note: "", restock: false, refundCents: 0, author: "t" }), /at least one/);
  await assert.rejects(recordReturn(db, o.id, { lines: [{ slug: WHITE, quantity: 1 }], reason: "bogus" as any, note: "", restock: false, refundCents: 0, author: "t" }), /reason/);
});

test("several discounts are claimed together or not at all, recorded on the order, and re-capped when it is edited", async () => {
  const now = Date.now();
  const insert = async (title: string, limit: number | null) => (await db.prepare(
    `INSERT INTO discounts (method, code, title, type, value_kind, value, usage_limit, starts_at, active, created_at, updated_at)
     VALUES ('code', ?1, ?1, 'order', 'fixed', 500, ?2, 0, 1, ?3, ?3) RETURNING id`,
  ).bind(title, limit, now).first<{ id: number }>())!.id;
  const [a, b] = [await insert("STACK-A", null), await insert("STACK-B", 1)];
  const use = (id: number, title: string, usageLimit: number | null, amountCents: number) => ({ id, title, code: title, amountCents, freeShipping: false, usageLimit, oncePerCustomer: false });
  const discounts = [use(a, "STACK-A", null, 5000), use(b, "STACK-B", 1, 2000)];
  try {
    const first = await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 2 }], discounts });
    assert.equal(first.discountCents, 7000);
    await assert.rejects(reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 1 }], discounts }), (e: unknown) => e instanceof StockError && e.code === "discount");
    assert.equal(await orderCount(), 1);
    const uses = async () => (await db.prepare(`SELECT discount_id, amount_cents FROM discount_redemptions ORDER BY discount_id`).all()).results;
    assert.deepEqual(await uses(), [{ discount_id: a, amount_cents: 5000 }, { discount_id: b, amount_cents: 2000 }], "the refused order claimed nothing, not even the unlimited one");
    const stored = async () => JSON.parse((await db.prepare(`SELECT discount_lines FROM orders WHERE id = ?1`).bind(first.id).first<{ discount_lines: string }>())!.discount_lines);
    assert.deepEqual((await stored()).map((r: { title: string; amountCents: number }) => [r.title, r.amountCents]), [["STACK-A", 5000], ["STACK-B", 2000]]);
    const edited = await editReservedOrder(db, first.id, [{ slug: WHITE, quantity: 1 }]); // 5900
    assert.equal(edited.discountCents, 5900);
    assert.deepEqual((await stored()).map((r: { amountCents: number }) => r.amountCents), [5000, 900]);
    assert.deepEqual(await uses(), [{ discount_id: a, amount_cents: 5000 }, { discount_id: b, amount_cents: 900 }]);
    await restoreOrder(db, first.id, "cancelled");
    await reserveOrder(db, { id: createOrderId(), ...buyer, lines: [{ slug: WHITE, quantity: 2 }], discounts });
  } finally {
    await db.prepare(`DELETE FROM discount_redemptions`).run();
    await db.prepare(`DELETE FROM discounts`).run();
  }
});

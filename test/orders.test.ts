// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { webcrypto } from "node:crypto";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url, loadOpener, open, rowAad } from "../src/core/seal.ts";
import { readOrderSummary } from "../src/core/orderSummary.ts";
import { placeOrder, type OrderEnv } from "../src/core/placeOrder.ts";
import { createReceiptToken, sha256Hex } from "../src/core/receipt.ts";
import { turnstileHostnameAllowed } from "../src/core/turnstile.ts";
import { ensureStockRows, readStock, restoreOrder } from "../src/core/stock.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { paymentPolicy, requireSignedPaymentPolicy } from "../src/core/paymentPolicy.ts";
import { applyMigrations } from "./sql.ts";

// Products from the example store.config.ts.
const WHITE = "silver-bar-1oz";
const RED = "gold-chip";
const SECRET = "turnstile-test-secret";
const SEAL_PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const SEAL_JWK = await webcrypto.subtle.exportKey("jwk", SEAL_PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", SEAL_PAIR.publicKey))),
  PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
};
const OPENER = (await loadOpener(JSON.stringify({ kty: "OKP", crv: "X25519", x: SEAL_JWK.x, d: SEAL_JWK.d })))!;
const TOPIC = "https://ntfy.example.test/shop-topic";
const TOKEN = "ntfy-test-token";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;

const buyer = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  country: "Portugal",
  address: "1 Rua Augusta",
  city: "Lisbon",
  postalCode: "1000-001",
  phone: "+351000000",
  note: "leave at the desk",
};

function payload(overrides: Record<string, unknown> = {}) {
  return {
    lines: [{ slug: WHITE, qty: 1 }],
    buyer,
    acks: { payInvoicedAmount: true, readPayPage: true, optional: false },
    turnstileToken: "token-ok",
    website: "",
    priceCents: 1,
    ...overrides,
  };
}

function post(body: unknown, origin = "http://shop.test") {
  return new Request("http://shop.test/api/orders", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.8",
    },
    body: JSON.stringify(body),
  });
}

before(async () => {
  mf = newMiniflare({
    modules: true,
    script: `export default { async fetch() { return new Response("ok"); } }`,
    d1Databases: { DB: "orders-unit" },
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
  await db.prepare(`DELETE FROM cms_login_attempts`).run();
  await db.prepare(`DELETE FROM order_lines`).run();
  await db.prepare(`DELETE FROM orders`).run();
  await db.prepare(`UPDATE stock SET qty = 14 WHERE slug = ?1`).bind(WHITE).run();
  await db.prepare(`UPDATE stock SET qty = 14 WHERE slug = ?1`).bind(RED).run();
});

async function orderCount(): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM orders`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

test("turnstile allows only the configured hosts and one-label previews", () => {
  assert.equal(turnstileHostnameAllowed("shop.example.com"), true);
  const withPreviews = ["shop.example.com", "*.example-shop.pages.dev"];
  assert.equal(turnstileHostnameAllowed("61ed949d.example-shop.pages.dev", withPreviews), true);
  assert.equal(turnstileHostnameAllowed("a.b.example-shop.pages.dev", withPreviews), false);
  assert.equal(turnstileHostnameAllowed("example-shop.pages.dev", withPreviews), false);
  assert.equal(turnstileHostnameAllowed("61ed949d.example-shop.pages.dev"), false);
  assert.equal(turnstileHostnameAllowed("localhost"), false);
  assert.equal(turnstileHostnameAllowed("shop.example.com.evil.com"), false);
});

test("validation, honeypot, turnstile, and a missing secret do not write an order", async () => {
  const env: OrderEnv = { DB: db, TURNSTILE_SECRET_KEY: SECRET, NTFY_TOPIC_URL: TOPIC, NTFY_TOKEN: TOKEN, ...SEAL };
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("siteverify")) {
      return new Response(JSON.stringify({ success: true, hostname: "shop.example.com" }));
    }
    return new Response("ok");
  };

  const missingSecret = await placeOrder({
    request: post(payload()),
    env: { DB: db },
    fetchImpl,
  });
  assert.equal(missingSecret.status, 503);
  assert.equal(await orderCount(), 0);
  assert.equal(calls.length, 0);

  const honeypot = await placeOrder({
    request: post(payload({ website: "https://spam.example" })),
    env,
    fetchImpl,
  });
  assert.equal(honeypot.status, 201);
  const honeypotBody = (await honeypot.json()) as { orderId: string };
  assert.match(honeypotBody.orderId, /^EXM-\d{8}-[a-f0-9]{8}$/);
  assert.equal(await orderCount(), 0);
  assert.equal(await readStock(db, WHITE), 14);
  assert.equal(calls.length, 0);

  const badEmail = await placeOrder({
    request: post(payload({ buyer: { ...buyer, email: "not-an-email" } })),
    env,
    fetchImpl,
  });
  assert.equal(badEmail.status, 400);
  const badEmailBody = (await badEmail.json()) as { field: string };
  assert.equal(badEmailBody.field, "buyer.email");

  const noPhone = await placeOrder({
    request: post(payload({ buyer: { ...buyer, phone: "  " } })),
    env,
    fetchImpl,
  });
  assert.equal(noPhone.status, 400);
  assert.equal(((await noPhone.json()) as { field: string }).field, "buyer.phone");

  const badAck = await placeOrder({
    request: post(payload({ acks: { payInvoicedAmount: false, readPayPage: true } })),
    env,
    fetchImpl,
  });
  assert.equal(badAck.status, 400);

  const badQty = await placeOrder({
    request: post(payload({ lines: [{ slug: WHITE, qty: 0 }] })),
    env,
    fetchImpl,
  });
  assert.equal(badQty.status, 400);

  const unknown = await placeOrder({
    request: post(payload({ lines: [{ slug: "not-a-chip", qty: 1 }] })),
    env,
    fetchImpl,
  });
  assert.equal(unknown.status, 400);

  const badOrigin = await placeOrder({
    request: post(payload(), "https://evil.example"),
    env,
    fetchImpl,
  });
  assert.equal(badOrigin.status, 403);

  const turnstileFail = await placeOrder({
    request: post(payload()),
    env,
    fetchImpl: async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ success: false, hostname: "shop.example.com" }));
    },
  });
  assert.equal(turnstileFail.status, 403);
  assert.equal(await orderCount(), 0);
  assert.equal(await readStock(db, WHITE), 14);
});

test("a successful reserve ignores the client price, notifies without PII, and rolls nothing back", async () => {
  const calls: Array<{
    url: string;
    method: string;
    body: string;
    authorization: string;
    title: string;
    contentType: string;
  }> = [];
  const pending: Array<Promise<unknown>> = [];
  const response = await placeOrder({
    request: post(payload({ lines: [{ slug: WHITE, qty: 2, price: 1 }] })),
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, NTFY_TOPIC_URL: TOPIC, NTFY_TOKEN: TOKEN, ...SEAL },
    ctx: { waitUntil(promise) { pending.push(promise); } },
    fetchImpl: async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : "",
        authorization: headers.get("authorization") ?? "",
        title: headers.get("Title") ?? "",
        contentType: headers.get("Content-Type") ?? "",
      });
      if (url.includes("siteverify")) {
        return new Response(JSON.stringify({ success: true, hostname: "shop.example.com" }));
      }
      return new Response("ok", { status: 200 });
    },
  });
  assert.equal(response.status, 201);
  const body = (await response.json()) as { orderId: string };
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  assert.equal(await readStock(db, WHITE), 12);
  const row = await db.prepare(`SELECT * FROM orders WHERE id = ?1`).bind(body.orderId).first<Record<string, unknown>>();
  assert.equal(row?.total_cents, 11800);
  assert.equal(row?.status, "reserved");
  // Sealed: placeholders and NULLs in the plain columns, nothing readable anywhere in the row.
  assert.equal(row?.buyer_email, "[sealed]");
  assert.equal(row?.buyer_name, "[sealed]");
  assert.equal(row?.buyer_address, null);
  assert.equal(row?.buyer_phone, null);
  for (const word of ["ada@example.com", "Lovelace", "Rua Augusta", "Lisbon", "+351"]) assert.equal(JSON.stringify(row).includes(word), false, word);
  assert.match(String(row?.buyer_email_idx), /^[0-9a-f]{64}$/);
  const pii = await open<{ email: string; name: string; address: string }>(OPENER, String(row?.buyer_pii), rowAad("orders", body.orderId));
  assert.equal(pii.email, "ada@example.com");
  assert.equal(pii.name, "Ada Lovelace");
  assert.equal(pii.address, "1 Rua Augusta");
  const ntfy = calls.find((call) => call.url === TOPIC);
  assert.ok(ntfy);
  assert.equal(ntfy.method, "POST");
  assert.equal(ntfy.authorization, `Bearer ${TOKEN}`);
  assert.equal(ntfy.title, "EXM order reserved");
  assert.match(ntfy.contentType, /text\/plain/);
  assert.match(ntfy.body, new RegExp(body.orderId));
  assert.match(ntfy.body, /2 items/);
  assert.match(ntfy.body, /€118\.00/);
  assert.equal(ntfy.body.includes("ada@example.com"), false);
  assert.equal(ntfy.body.includes("Lovelace"), false);
  assert.equal(ntfy.body.includes("Rua"), false);
  assert.equal(ntfy.body.includes(TOKEN), false);
  assert.equal(ntfy.body.includes(TOPIC), false);
});

test("without waitUntil, placeOrder still delivers ntfy before returning", async () => {
  const calls: string[] = [];
  const response = await placeOrder({
    request: post(payload()),
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, NTFY_TOPIC_URL: TOPIC, ...SEAL },
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.includes("siteverify")) {
        return new Response(JSON.stringify({ success: true, hostname: "shop.example.com" }));
      }
      calls.push(url);
      assert.equal(init?.method, "POST");
      return new Response("ok", { status: 200 });
    },
  });
  assert.equal(response.status, 201);
  assert.deepEqual(calls, [TOPIC]);
});

test("out of stock is a 409 and writes nothing, including an earlier line", async () => {
  await db.prepare("UPDATE stock SET qty = 9 WHERE slug = ?1").bind(RED).run();
  const response = await placeOrder({
    request: post(payload({ lines: [{ slug: WHITE, qty: 1 }, { slug: RED, qty: 10 }] })),
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
    fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
  });
  assert.equal(response.status, 409);
  const body = (await response.json()) as { error: string; slug: string };
  assert.equal(body.error, "out_of_stock");
  assert.equal(body.slug, RED);
  assert.equal(await orderCount(), 0);
  assert.equal(await readStock(db, WHITE), 14);
  assert.equal(await readStock(db, RED), 9);
});

test("more than 10 of one piece is rejected with the rule, and an absurd number before Turnstile or the database", async () => {
  const absurd = await placeOrder({
    request: post(payload({ lines: [{ slug: WHITE, qty: 10_001 }] })),
    env: { DB: undefined as never, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
    fetchImpl: async () => { throw new Error("no call is made"); },
  });
  assert.deepEqual([absurd.status, await absurd.json()], [400, { error: "invalid", field: "lines.qty" }]);
  const response = await placeOrder({
    request: post(payload({ lines: [{ slug: WHITE, qty: 11 }] })),
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
    fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "invalid", field: "lines.qty", slug: WHITE, rule: { min: 1, step: 1, max: 10 }, message: "You can order at most 10 of this item." });
  assert.equal(await orderCount(), 0);
});

test("one email can hold at most 2 unpaid orders", async () => {
  const send = () =>
    placeOrder({
      request: post(payload({ lines: [{ slug: WHITE, qty: 1 }] })),
      env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
      fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
    });
  assert.equal((await send()).status, 201);
  assert.equal((await send()).status, 201);
  const third = await send();
  assert.equal(third.status, 429);
  assert.deepEqual(await third.json(), { error: "too_many_open_orders" });
  assert.equal(await orderCount(), 2);
  assert.equal(await readStock(db, WHITE), 12);
});

test("ntfy failure does not roll back the order and the log omits the url and token", async () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  const pending: Array<Promise<unknown>> = [];
  try {
    const response = await placeOrder({
      request: post(payload()),
      env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, NTFY_TOPIC_URL: TOPIC, NTFY_TOKEN: TOKEN, ...SEAL },
      ctx: { waitUntil(promise) { pending.push(promise); } },
      fetchImpl: async (input) => {
        if (String(input).includes("siteverify")) {
          return new Response(JSON.stringify({ success: true, hostname: "shop.example.com" }));
        }
        throw new Error(`connect ${TOPIC} token ${TOKEN}`);
      },
    });
    assert.equal(response.status, 201);
    await Promise.all(pending);
    assert.equal(await orderCount(), 1);
    assert.equal(warnings.some((line) => line.includes(TOPIC) || line.includes(TOKEN)), false);
    assert.equal(warnings.some((line) => line.startsWith("ntfy notification failed:")), true);
  } finally {
    console.warn = original;
  }
});

test("ntfy HTTP error is logged with status and does not break placement", async () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  const pending: Array<Promise<unknown>> = [];
  try {
    const response = await placeOrder({
      request: post(payload()),
      env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, NTFY_TOPIC_URL: TOPIC, ...SEAL },
      ctx: { waitUntil(promise) { pending.push(promise); } },
      fetchImpl: async (input) => {
        if (String(input).includes("siteverify")) {
          return new Response(JSON.stringify({ success: true, hostname: "shop.example.com" }));
        }
        return new Response("nope", { status: 503 });
      },
    });
    assert.equal(response.status, 201);
    await Promise.all(pending);
    assert.equal(await orderCount(), 1);
    assert.equal(warnings.includes("ntfy notification failed: HTTP 503"), true);
    assert.equal(warnings.some((line) => line.includes(TOPIC)), false);
  } finally {
    console.warn = original;
  }
});

test("unset ntfy url skips the ping", async () => {
  let ntfyCalls = 0;
  const response = await placeOrder({
    request: post(payload()),
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
    fetchImpl: async (input) => {
      if (String(input).includes("siteverify")) {
        return new Response(JSON.stringify({ success: true, hostname: "shop.example.com" }));
      }
      ntfyCalls += 1;
      return new Response("no");
    },
  });
  assert.equal(response.status, 201);
  assert.equal(ntfyCalls, 0);
});

test("cancel restores stock once", async () => {
  const response = await placeOrder({
    request: post(payload({ lines: [{ slug: WHITE, qty: 3 }] })),
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
    fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
  });
  const { orderId } = (await response.json()) as { orderId: string };
  assert.equal(await readStock(db, WHITE), 11);
  const first = await restoreOrder(db, orderId, "cancelled");
  assert.equal(first.restored, true);
  assert.equal(await readStock(db, WHITE), 14);
  const second = await restoreOrder(db, orderId, "cancelled");
  assert.equal(second.restored, false);
  assert.equal(await readStock(db, WHITE), 14);
  const status = await db.prepare(`SELECT status FROM orders WHERE id = ?1`).bind(orderId).first<{ status: string }>();
  assert.equal(status?.status, "cancelled");
});

test("the example payment policy is not signed off until the operator sets it", () => {
  assert.equal(paymentPolicy.signedOff, false);
  assert.throws(() => requireSignedPaymentPolicy(), /signedOff is false/);
  assert.doesNotThrow(() => requireSignedPaymentPolicy({ ...paymentPolicy, signedOff: true }));
  assert.ok(paymentPolicy.invoiceExpiryHours > 0);
});

test("one IP can place a limited number of orders per hour, whatever the emails", async () => {
  const send = (email: string, ip = "203.0.113.8") => {
    const request = post(payload({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...buyer, email } }));
    request.headers.set("CF-Connecting-IP", ip);
    return placeOrder({
      request,
      env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
      fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
      ipLimitPerHour: 2,
    });
  };
  assert.equal((await send("one@example.com")).status, 201);
  assert.equal((await send("two@example.com")).status, 201);
  const third = await send("three@example.com");
  assert.equal(third.status, 429);
  assert.deepEqual(await third.json(), { error: "rate_limited" });
  assert.equal(await orderCount(), 2);
  assert.equal((await send("four@example.com", "203.0.113.9")).status, 201, "another IP is not affected");
  const keys = (await db.prepare(`SELECT key FROM cms_login_attempts`).all<{ key: string }>()).results.map((r) => r.key);
  assert.equal(keys.length, 3);
  assert.ok(keys.every((k) => /^order:ip:[0-9a-f]{32}$/.test(k) && !k.includes("203.0.113")), "the throttle stores a keyed hash, not the IP");
});

test("concurrent orders from one IP cannot pass the hourly cap together", async () => {
  const limit = 3;
  const responses = await Promise.all(
    Array.from({ length: 8 }, (_, i) => {
      const request = post(payload({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...buyer, email: `race${i}@example.com` } }));
      request.headers.set("CF-Connecting-IP", "203.0.113.50");
      return placeOrder({
        request,
        env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
        fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
        ipLimitPerHour: limit,
      });
    }),
  );
  const statuses = responses.map((response) => response.status);
  assert.equal(statuses.filter((status) => status === 201).length, limit);
  assert.equal(statuses.filter((status) => status === 429).length, 8 - limit);
  for (const response of responses) {
    if (response.status === 429) assert.deepEqual(await response.json(), { error: "rate_limited" });
  }
  assert.equal(await orderCount(), limit);
  const slots = await db.prepare(`SELECT COUNT(*) AS n FROM cms_login_attempts`).first<{ n: number }>();
  assert.equal(Number(slots?.n ?? 0), limit);
});

test("an order that is not stored does not use up the IP cap", async () => {
  await db.prepare(`UPDATE stock SET qty = 0 WHERE slug = ?1`).bind(WHITE).run();
  const send = (email: string) => {
    const request = post(payload({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...buyer, email } }));
    request.headers.set("CF-Connecting-IP", "203.0.113.60");
    return placeOrder({
      request,
      env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
      fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
      ipLimitPerHour: 1,
    });
  };
  const denied = await send("oos@example.com");
  assert.equal(denied.status, 409);
  const slots = await db.prepare(`SELECT COUNT(*) AS n FROM cms_login_attempts`).first<{ n: number }>();
  assert.equal(Number(slots?.n ?? 0), 0, "the failed reserve released its slot");
  await db.prepare(`UPDATE stock SET qty = 14 WHERE slug = ?1`).bind(WHITE).run();
  assert.equal((await send("next@example.com")).status, 201);
});

test("the stored order holds no readable buyer data, IP or Turnstile data", async () => {
  const token = "turnstile-token-do-not-store";
  const ip = "198.51.100.23";
  const request = new Request("http://shop.test/api/orders", {
    method: "POST",
    headers: {
      Origin: "http://shop.test",
      "Content-Type": "application/json",
      "CF-Connecting-IP": ip,
    },
    body: JSON.stringify(payload({ turnstileToken: token })),
  });
  const response = await placeOrder({
    request,
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
    fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
  });
  assert.equal(response.status, 201);

  const columns = await db.prepare(`PRAGMA table_info(orders)`).all<{ name: string }>();
  const banned = ["turnstile", "siteverify", "remoteip", "remote_ip", "client_ip", "connecting_ip"];
  for (const column of columns.results ?? []) {
    const name = column.name.toLowerCase();
    assert.equal(banned.some((word) => name.includes(word)), false, column.name);
  }
  const stored = await db.prepare(`SELECT * FROM orders`).all();
  const blob = JSON.stringify(stored.results);
  assert.equal(blob.includes(token), false);
  assert.equal(blob.includes(ip), false);
  for (const word of ["Ada Lovelace", "ada@example.com", "1 Rua Augusta", "+351000000"]) assert.equal(blob.includes(word), false, word);
});

test("no encryption keys, no order: placeOrder fails closed", async () => {
  for (const env of [{}, { PII_SEAL_PUBLIC_KEY: SEAL.PII_SEAL_PUBLIC_KEY }, { PII_INDEX_KEY: SEAL.PII_INDEX_KEY }, { ...SEAL, PII_SEAL_PUBLIC_KEY: "bad" }]) {
    const response = await placeOrder({
      request: post(payload()),
      env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...env },
      fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
    });
    assert.equal(response.status, 503);
  }
  assert.equal(await orderCount(), 0);
});

test("order summary accepts only an unexpired receipt token and hides buyer fields", async () => {
  const response = await placeOrder({
    request: post(payload({ lines: [{ slug: WHITE, qty: 2 }] })),
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
    fetchImpl: async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" })),
  });
  assert.equal(response.status, 201);
  const created = (await response.json()) as { orderId: string; receiptToken: string };
  assert.match(created.receiptToken, /^[A-Za-z0-9_-]{43}$/);
  const stored = await db
    .prepare(`SELECT receipt_sha256, receipt_expires_at FROM orders WHERE id = ?1`)
    .bind(created.orderId)
    .first<{ receipt_sha256: string; receipt_expires_at: string }>();
  assert.equal(stored?.receipt_sha256, await sha256Hex(created.receiptToken));
  assert.equal(stored?.receipt_sha256.includes(created.receiptToken), false);
  assert.ok(Date.parse(stored!.receipt_expires_at) > Date.now() + 23 * 60 * 60 * 1000);

  const good = await readOrderSummary(db, created.orderId, created.receiptToken);
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("cache-control"), "no-store");
  assert.equal(good.headers.get("referrer-policy"), "no-referrer");
  const summary = (await good.json()) as {
    orderId: string;
    status: string;
    createdAt: string;
    currency: string;
    totalCents: number;
    lines: Array<{ slug: string; name: string; qty: number; lineCents: number }>;
  };
  assert.deepEqual(Object.keys(summary).sort(), ["createdAt", "currency", "discountCents", "discountTitle", "lines", "orderId", "status", "tax", "tipCents", "totalCents"]);
  assert.equal(summary.orderId, created.orderId);
  assert.equal(summary.status, "reserved");
  assert.equal(summary.totalCents, 11800);
  assert.deepEqual(summary.lines, [
    { slug: WHITE, name: "Silver Bar 1 oz", qty: 2, lineCents: 11800 },
  ]);
  assert.deepEqual(Object.keys(summary.lines[0] ?? {}).sort(), ["lineCents", "name", "qty", "slug"]);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes("ada@example.com"), false);
  assert.equal(serialized.includes("Lovelace"), false);
  assert.equal(serialized.includes("Rua Augusta"), false);
  assert.equal(serialized.includes(created.receiptToken), false);
  assert.equal(serialized.includes("198.51.100"), false);

  const wrong = await readOrderSummary(db, created.orderId, createReceiptToken());
  const unknown = await readOrderSummary(db, "EXM-20261116-deadbeef", created.receiptToken);
  const honeypot = await placeOrder({
    request: post(payload({ website: "https://spam.example" })),
    env: { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL },
    fetchImpl: async () => new Response("unused"),
  });
  const fake = (await honeypot.json()) as { orderId: string; receiptToken: string };
  assert.equal(honeypot.status, 201);
  assert.match(fake.receiptToken, /^[A-Za-z0-9_-]{43}$/);
  const honeypotLookup = await readOrderSummary(db, fake.orderId, fake.receiptToken);
  await db.prepare(`UPDATE orders SET receipt_expires_at = ?1 WHERE id = ?2`).bind("2020-01-01T00:00:00.000Z", created.orderId).run();
  const expired = await readOrderSummary(db, created.orderId, created.receiptToken);

  const bodies = await Promise.all([wrong, unknown, honeypotLookup, expired].map(async (item) => ({
    status: item.status,
    text: await item.text(),
    cache: item.headers.get("cache-control"),
    referrer: item.headers.get("referrer-policy"),
  })));
  for (const body of bodies) {
    assert.equal(body.status, 404);
    assert.equal(body.text, bodies[0]?.text);
    assert.equal(body.cache, "no-store");
    assert.equal(body.referrer, "no-referrer");
  }
  assert.equal(bodies[0]?.text.includes("ada@"), false);
  assert.equal(bodies[0]?.text.includes(created.receiptToken), false);
});

test("checkout only sells active products: drafts and archived get 400 lines.slug, nothing is held", async () => {
  const env: OrderEnv = { DB: db, TURNSTILE_SECRET_KEY: SECRET, ...SEAL };
  const ok = async () => new Response(JSON.stringify({ success: true, hostname: "shop.example.com" }));
  for (const status of ["draft", "archived"]) {
    await db.prepare(`UPDATE products SET status = ?1 WHERE slug = ?2`).bind(status, RED).run();
    try {
      const res = await placeOrder({ request: post(payload({ lines: [{ slug: WHITE, qty: 1 }, { slug: RED, qty: 1 }] })), env, fetchImpl: ok });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { field: string; slug: string };
      assert.equal(body.field, "lines.slug");
      assert.equal(body.slug, RED);
    } finally {
      await db.prepare(`UPDATE products SET status = 'active' WHERE slug = ?1`).bind(RED).run();
    }
  }
  assert.equal(await orderCount(), 0);
  assert.equal(await readStock(db, WHITE), 14);
});

test("the bot check is skipped only when the caller says so (local dev), and is required otherwise", async () => {
  const noSecret: OrderEnv = { DB: db, ...SEAL };
  const refused = await placeOrder({ request: post(payload({ turnstileToken: "" })), env: noSecret });
  assert.equal(refused.status, 503);
  const missingToken = await placeOrder({ request: post(payload({ turnstileToken: "" })), env: { ...noSecret, TURNSTILE_SECRET_KEY: SECRET } });
  assert.equal(missingToken.status, 400);
  const local = await placeOrder({ request: post(payload({ turnstileToken: "" })), env: noSecret, skipTurnstile: true });
  assert.equal(local.status, 201);
  assert.equal(await orderCount(), 1);
});

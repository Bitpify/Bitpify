// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { b64url } from "../src/core/seal.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { invoiceReminderMs } from "../src/core/paymentPolicy.ts";
import { sendOrderEmails } from "../src/lib/orderEmails.ts";
import { getOrder, updateMeta } from "../src/lib/orders.ts";
import { initPii } from "../src/lib/pii.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const WHITE = "silver-bar-1oz";
const SEAL_PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const SEAL_JWK = await webcrypto.subtle.exportKey("jwk", SEAL_PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", SEAL_PAIR.publicKey))),
  PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
};
const PRIVATE = JSON.stringify({ kty: "OKP", crv: "X25519", x: SEAL_JWK.x, d: SEAL_JWK.d });
const HOUR = 3600_000;
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const realFetch = globalThis.fetch;
let sent: { to: string[]; subject: string }[] = [];

const env = () => ({ DB: db, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test" }) as Env;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "order-emails" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await db.prepare("UPDATE stock SET qty = 1000 WHERE slug = ?1").bind(WHITE).run();
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: PRIVATE } as Env);
});
beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    if (String(input).startsWith("https://api.resend.com/")) { sent.push(JSON.parse(String(init.body))); return new Response("{}", { status: 200 }); }
    return realFetch(input, init);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });
after(async () => { await mf.dispose(); });

async function order(o: { createdAgo?: number; status?: string; invoiceAgo?: number; flag?: string }) {
  const id = createOrderId();
  await reserveOrder(db, { id, lines: [{ slug: WHITE, quantity: 1 }], buyerName: "Ada Lovelace", buyerEmail: "ada@example.com", buyerCountry: "Portugal", buyerAddress: "1 Rua Augusta", buyerCity: "Lisbon", buyerPostalCode: "1100", buyerPhone: "+351000000", buyerNote: null, ackPayInvoiced: true, ackReadPayPage: true, status: "reserved" });
  await db.prepare("UPDATE orders SET created_at = ?1 WHERE id = ?2").bind(ago(o.createdAgo ?? 0), id).run();
  if (o.status === "awaiting_payment") {
    await db.prepare("UPDATE orders SET status = 'awaiting_payment', invoice_sent_at = ?1 WHERE id = ?2").bind(ago(o.invoiceAgo ?? 0), id).run();
    await updateMeta(db, id, { checkout_link: "https://pay.example.com/i/INV1", flag: o.flag ?? "" });
  }
  return id;
}
const events = async (id: string) => (await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ?1 AND kind = 'email'").bind(id).all<{ message: string }>()).results.map((r) => r.message);
const run = () => sendOrderEmails(env(), DEFAULT_SETTINGS, NOW);

test("the reminder is on by default: 3 hours, and off when it would outlive the invoice", () => {
  assert.equal(invoiceReminderMs(), 3 * HOUR);
  const base = { invoiceExpiryHours: 6 } as any;
  assert.equal(invoiceReminderMs({ ...base, invoiceReminderHours: 0 }), 0);
  assert.equal(invoiceReminderMs({ ...base, invoiceReminderHours: 6 }), 0);
  assert.equal(invoiceReminderMs({ ...base, invoiceReminderHours: 2 }), 2 * HOUR);
  assert.equal(invoiceReminderMs({ ...base, invoiceReminderHours: -1 }), 0);
});

test("an order still waiting for an invoice gets one 'we received it' email after 10 minutes", async () => {
  const fresh = await order({ createdAgo: 60_000 });
  const old = await order({ createdAgo: 11 * 60_000 });
  const r = await run();
  assert.equal(r.received >= 1, true);
  const mine = sent.filter((m) => /We received your order/.test(m.subject));
  assert.equal(mine.length, 1, "only the old order");
  assert.ok(mine[0].subject.includes(old));
  assert.deepEqual(mine[0].to, ["ada@example.com"]);
  assert.ok((await events(old)).some((e) => /Order-received email sent/.test(e)));
  assert.equal((await events(fresh)).length, 0);
  sent = [];
  await run();
  assert.equal(sent.filter((m) => m.subject.includes(old)).length, 0, "never twice");
});

test("an order that was invoiced, or is months old, does not get it", async () => {
  const invoiced = await order({ createdAgo: HOUR, status: "awaiting_payment", invoiceAgo: 1000 });
  const stale = await order({ createdAgo: 5 * 86400_000 });
  await run();
  assert.equal(sent.filter((m) => /We received your order/.test(m.subject) && (m.subject.includes(invoiced) || m.subject.includes(stale))).length, 0);
});

test("an open invoice gets one reminder after 3 hours, and only then", async () => {
  const early = await order({ createdAgo: 2 * HOUR, status: "awaiting_payment", invoiceAgo: HOUR });
  const due = await order({ createdAgo: 4 * HOUR, status: "awaiting_payment", invoiceAgo: 4 * HOUR });
  const gone = await order({ createdAgo: 8 * HOUR, status: "awaiting_payment", invoiceAgo: 7 * HOUR });
  const paying = await order({ createdAgo: 4 * HOUR, status: "awaiting_payment", invoiceAgo: 4 * HOUR, flag: "processing" });
  const r = await run();
  assert.equal(r.reminded, 1);
  const rem = sent.filter((m) => /still open/.test(m.subject));
  assert.equal(rem.length, 1);
  assert.ok(rem[0].subject.includes(due));
  for (const id of [early, gone, paying]) assert.equal(sent.some((m) => m.subject.includes(id) && /still open/.test(m.subject)), false);
  assert.ok((await events(due)).some((e) => /Payment reminder sent/.test(e)));
  sent = [];
  await run();
  assert.equal(sent.filter((m) => /still open/.test(m.subject) && m.subject.includes(due)).length, 0, "never twice");
  assert.equal((await getOrder(db, due))?.status, "awaiting_payment");
});

test("a failing mail provider is recorded once, not retried every run", async () => {
  const id = await order({ createdAgo: 4 * HOUR, status: "awaiting_payment", invoiceAgo: 4 * HOUR });
  globalThis.fetch = (async (input: any, init?: any) => String(input).startsWith("https://api.resend.com/") ? new Response("nope", { status: 500 }) : realFetch(input, init)) as typeof fetch;
  await run();
  assert.ok((await events(id)).some((e) => /Payment reminder failed/.test(e)));
  const n = (await events(id)).length;
  await run();
  assert.equal((await events(id)).length, n);
});

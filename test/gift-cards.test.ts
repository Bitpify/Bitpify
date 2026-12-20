// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Gift cards: issued only once paid, stored as a keyed hash, spent at checkout, and refunded back to the card. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { ensureStockRows, restoreOrder } from "../src/core/stock.ts";
import type { Invoice } from "../src/lib/btcpay.ts";
import { formatGiftCode, getCard, GIFT_TRIES, issueGiftCards, newGiftCode, normalizeGiftCode, redeemableGiftCard, sendNewCode, setCardDisabled, voidCard, cardsOfOrder } from "../src/lib/giftcards.ts";
import { bitcoinDue, getOrder, invoiceTotal, markPaid } from "../src/lib/orders.ts";
import { initPii } from "../src/lib/pii.ts";
import { giftContext, issueCardRefund, issueRefund, listRefunds, refundLeft } from "../src/lib/refunds.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, Settings } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const GOODS = "silver-bar-1oz"; // 59.00
const CARD = "gift-card-test"; // 100.00
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };
const ON: Settings = { ...DEFAULT_SETTINGS, gift_cards: 1 };

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let invoices: Map<string, Invoice>;
let mails: { to: string[]; text: string }[];
const realFetch = globalThis.fetch;

const btc: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (/\/refund$/.test(url.pathname)) return Response.json({ id: "PP1", viewLink: "http://127.0.0.1:9911/pp/1" });
  if (method === "POST" && url.pathname.endsWith("/invoices")) {
    const id = `INV${invoices.size + 1}`;
    const inv: Invoice = { id, storeId: "teststore", status: "New", additionalStatus: "None", amount: body.amount, currency: body.currency, checkoutLink: `http://127.0.0.1:9911/i/${id}`, metadata: body.metadata };
    invoices.set(id, inv);
    return Response.json(inv);
  }
  if (url.pathname.endsWith("/invoices")) return Response.json([]);
  return new Response("missing", { status: 404 });
};

const env = () => ({
  DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", BTCPAY_URL: "http://127.0.0.1:9911", BTCPAY_STORE_ID: "teststore", BTCPAY_API_KEY: "k",
  BTCPAY_WEBHOOK_SECRET: "w", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef", MAIL_FROM: "Shop <shop@example.com>", RESEND_API_KEY: "re_test",
}) as unknown as Env;

const request = (body: Record<string, unknown>) => new Request("http://shop.test/api/orders", {
  method: "POST",
  headers: { Origin: "http://shop.test", "Content-Type": "application/json", "cf-connecting-ip": "192.0.2.10" },
  body: JSON.stringify({
    lines: [{ slug: GOODS, qty: 1 }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "",
    buyer: { name: "Test Buyer", email: "buyer@example.com", country: "Portugal", address: "1 Example Street", city: "Lisbon", postalCode: "1100-001", phone: "+351000000" },
    ...body,
  }),
});
const place = (body: Record<string, unknown>) => placeOrder({ request: request(body), env: env() as never, skipTurnstile: true, fetchImpl: btc, customer: null });
const order = async (body: Record<string, unknown>) => {
  const res = await place(body);
  const json = await res.json() as { orderId: string };
  assert.ok(json.orderId, JSON.stringify(json));
  return (await getOrder(db as never, json.orderId))!;
};
const codesIn = (text: string) => text.match(/\b(?:[0-9A-Z]{5}-){3}[0-9A-Z]{5}\b/g) ?? [];

/** Buys and pays for gift cards; returns the order and the codes that were emailed. */
async function buy(qty = 1) {
  const o = await order({ lines: [{ slug: CARD, qty }] });
  mails = [];
  const paid = await markPaid(env(), ON, o);
  return { order: paid, codes: mails.flatMap((m) => codesIn(m.text)), cards: await cardsOfOrder(db as never, o.id) };
}
const left = async (id: string) => (await getCard(db as never, id))!.balance;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "gift-cards" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db as never);
  await db.prepare("INSERT INTO products (slug, name, price_cents, description, status, kind, gift_card, created_at, updated_at) VALUES (?1, 'Gift card', 10000, '', 'active', 'digital', 1, '2026-01-01', '2026-01-01')").bind(CARD).run();
  await ensureStockRows(db as never);
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }) } as unknown as Env);
  await db.prepare("INSERT INTO cms_settings(key, value) VALUES ('gift_cards', '1')").run();
  globalThis.fetch = (async (_url: string, init: RequestInit) => { mails.push(JSON.parse(String(init.body))); return Response.json({ id: "m" }); }) as typeof fetch;
});
after(async () => { globalThis.fetch = realFetch; await mf.dispose(); });
beforeEach(async () => {
  invoices = new Map();
  mails = [];
  await db.batch([db.prepare("DELETE FROM cms_order_events"), db.prepare("DELETE FROM order_invoices"), db.prepare("DELETE FROM order_refunds"), db.prepare("DELETE FROM order_lines"), db.prepare("DELETE FROM cms_order_meta"), db.prepare("DELETE FROM orders"), db.prepare("DELETE FROM cms_login_attempts"), db.prepare("UPDATE stock SET qty = 100")]);
});

test("codes carry 100 bits, read back from how a person types them, and reject everything else", () => {
  const code = newGiftCode();
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{20}$/);
  assert.equal(normalizeGiftCode(` ${formatGiftCode(code).toLowerCase()} `), code);
  assert.equal(normalizeGiftCode("OIL00-00000-00000-00000"), "01100000000000000000");
  for (const bad of ["", "ABC", "U".repeat(20), `${code}0`, "%".repeat(20), 5, null]) assert.equal(normalizeGiftCode(bad), null);
  assert.equal(new Set(Array.from({ length: 200 }, newGiftCode)).size, 200);
});

test("a card exists only once the order is paid, one per unit, and the code is not stored", async () => {
  const o = await order({ lines: [{ slug: CARD, qty: 2 }] });
  assert.equal(await issueGiftCards(env(), ON, o.id), 0, "not paid");
  assert.equal((await cardsOfOrder(db as never, o.id)).length, 0);
  mails = [];
  await markPaid(env(), ON, o);
  const codes = mails.flatMap((m) => codesIn(m.text));
  assert.equal(codes.length, 2);
  assert.equal(await issueGiftCards(env(), ON, o.id), 0, "a second run makes nothing");
  const cards = await cardsOfOrder(db as never, o.id);
  assert.deepEqual(cards.map((c) => c.balance), [10000, 10000]);
  const rows = JSON.stringify((await db.prepare("SELECT * FROM gift_cards").all()).results) + JSON.stringify((await db.prepare("SELECT * FROM cms_order_events").all()).results);
  for (const c of codes) {
    assert.ok(!rows.includes(c) && !rows.includes(c.replace(/-/g, "")), "the code is nowhere in the database");
    assert.ok(cards.some((card) => card.last4 === c.slice(-4)));
  }
});

test("a balance can't buy a gift card", async () => {
  const { codes } = await buy();
  for (const extra of [{ giftCard: codes[0] }, { useCredit: true }]) {
    const res = await place({ lines: [{ slug: CARD, qty: 1 }], ...extra });
    assert.equal(res.status, 400);
    assert.equal((await res.json() as { field: string }).field, "balance");
  }
});

test("a card pays what it holds: the invoice is for the rest, and what is not used stays on it", async () => {
  const { codes, cards } = await buy();
  const before = invoices.size;
  const full = await order({ giftCard: codes[0]!.toLowerCase() });
  assert.equal(full.tender_cents, invoiceTotal(full));
  assert.equal(invoices.size, before, "nothing left to pay in bitcoin");
  assert.equal(full.status, "paid");
  const rest = 10000 - invoiceTotal(full);
  assert.equal(await left(cards[0]!.id), rest);

  const part = await order({ giftCard: codes[0] });
  assert.equal(part.tender_cents, rest);
  assert.equal([...invoices.values()].at(-1)!.amount, ((invoiceTotal(part) - rest) / 100).toFixed(2));
  assert.equal(await left(cards[0]!.id), 0);
  await restoreOrder(db as never, part.id, "cancelled");
  await restoreOrder(db as never, part.id, "cancelled");
  assert.equal(await left(cards[0]!.id), rest, "given back once");
});

test("two orders at once never spend the same card", async () => {
  const { codes, cards } = await buy();
  const results = await Promise.all([1, 2, 3].map(() => place({ lines: [{ slug: GOODS, qty: 2 }], giftCard: codes[0] })));
  const held = await db.prepare("SELECT COALESCE(-SUM(amount_cents), 0) AS n FROM ledger_entries WHERE account = ?1 AND kind = 'hold'").bind(`gift:${cards[0]!.id}`).first<{ n: number }>();
  assert.ok(results.some((r) => r.status === 201));
  assert.ok(held!.n <= 10000);
  assert.ok(await left(cards[0]!.id) >= 0);
});

test("unknown, disabled, voided, empty and malformed codes answer alike, and only they count towards the limit", async () => {
  const { codes, cards } = await buy(2);
  const key = SEAL.PII_INDEX_KEY;
  const ip = "192.0.2.50";
  const by = async (code: string) => redeemableGiftCard(db as never, key, ip, code);
  const [a, b] = [codes[0]!, codes[1]!];
  const idOf = (code: string) => cards.find((c) => c.last4 === code.slice(-4))!.id;
  for (let i = 0; i < GIFT_TRIES * 3; i++) assert.equal((await by(a)).ok, true, "a good code never uses up the limit");
  await setCardDisabled(db as never, idOf(a), true);
  await voidCard(db as never, idOf(b), "owner");
  for (const code of [a, b, formatGiftCode(newGiftCode()), "nonsense"]) assert.deepEqual(await by(code), { ok: false, reason: "invalid" });
  const res = await place({ giftCard: a });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "invalid", field: "giftCard" });
  await setCardDisabled(db as never, idOf(a), false);
  for (let i = 0; i < GIFT_TRIES - 4; i++) await by("nonsense");
  assert.deepEqual(await by(a), { ok: false, reason: "rate" });
  assert.equal((await redeemableGiftCard(db as never, key, "192.0.2.51", a)).ok, true, "per address");
});

test("what a card paid goes back to the card, never to bitcoin, and never more than it paid", async () => {
  const { codes, cards } = await buy();
  await order({ giftCard: codes[0] }); // leaves 100.00 - 59.00 and shipping on the card
  const onCard = await left(cards[0]!.id);
  let o = await order({ lines: [{ slug: GOODS, qty: 2 }], giftCard: codes[0] });
  o = await markPaid(env(), ON, o);
  const total = invoiceTotal(o), inBitcoin = bitcoinDue(o);
  assert.equal(total - inBitcoin, onCard);

  const opts = { note: "", by: "owner", emailBuyer: false };
  assert.equal((await issueRefund(env(), ON, o, { ...opts, cents: inBitcoin + 1, fetchImpl: btc })).ok, false);
  assert.equal((await issueCardRefund(env(), ON, o, { ...opts, cents: onCard + 1 })).ok, false);
  const both = await Promise.all([1, 2].map(() => issueCardRefund(env(), ON, o, { ...opts, cents: onCard })));
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(await left(cards[0]!.id), onCard);
  assert.equal((await issueRefund(env(), ON, o, { ...opts, cents: inBitcoin, fetchImpl: btc })).ok, true);
  assert.deepEqual(refundLeft(o, await listRefunds(db as never, o.id), await giftContext(db as never, o.id)), { total: 0, bitcoin: 0, credit: 0, card: 0 });
});

test("a purchase can be refunded only for what was voided off its cards", async () => {
  const bought = await buy();
  const id = bought.cards[0]!.id;
  const opts = { note: "", by: "owner", emailBuyer: false, fetchImpl: btc };
  assert.equal((await issueRefund(env(), ON, bought.order, { ...opts, cents: 1 })).ok, false, "the card can still be spent");
  const spent = await order({ giftCard: bought.codes[0] });
  const paid = invoiceTotal(spent);
  assert.equal(await voidCard(db as never, id, "owner"), 10000 - paid);
  assert.equal(await left(id), 0);
  assert.equal((await issueRefund(env(), ON, bought.order, { ...opts, cents: 10000 - paid + 1 })).ok, false, "the spent part stays");
  assert.equal((await issueRefund(env(), ON, bought.order, { ...opts, cents: 10000 - paid })).ok, true);
});

test("a new code replaces the old one, until the buyer's email is gone", async () => {
  const { codes, cards, order: o } = await buy();
  mails = [];
  assert.equal((await sendNewCode(env(), ON, cards[0]!.id)).ok, true);
  const next = codesIn(mails[0]!.text)[0]!;
  assert.notEqual(next, codes[0]);
  assert.equal((await redeemableGiftCard(db as never, SEAL.PII_INDEX_KEY, "192.0.2.60", codes[0]!)).ok, false);
  assert.equal((await redeemableGiftCard(db as never, SEAL.PII_INDEX_KEY, "192.0.2.60", next)).ok, true);
  await db.prepare("UPDATE orders SET buyer_email = '[erased]', buyer_pii = NULL WHERE id = ?1").bind(o.id).run();
  assert.equal((await sendNewCode(env(), ON, cards[0]!.id)).ok, false);
});

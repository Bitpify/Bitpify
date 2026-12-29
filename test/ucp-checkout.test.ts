// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Orders AI assistants prepare: negotiation, carts and checkouts (each answer against the spec's own schemas), what is kept, and what the buyer opens. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { Hono } from "hono";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { checkoutFields, fitQuantity, readRequest } from "../src/core/agentCheckout.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { withCatalog } from "../src/core/catalogView.ts";
import { b64url } from "../src/core/seal.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import { SHOP_URL } from "../src/core/store.ts";
import { profile, UCP_VERSION } from "../src/core/ucp.ts";
import { setLocalRateSource } from "../src/lib/btcRate.ts";
import { KEEP_MS, markOrdered, openForBuyer, pruneAgentCheckouts } from "../src/lib/agentCheckout.ts";
import { sha256Hex } from "../src/lib/crypto.ts";
import { initPii } from "../src/lib/pii.ts";
import { openSentCart } from "../src/lib/sentCart.ts";
import { loadSettings, saveSettings } from "../src/lib/settings.ts";
import { common, forgetAgents, profileUrl, readAgent } from "../src/lib/ucpAgents.ts";
import ucp from "../src/routes/ucp.ts";

const DIR = join("test/fixtures/ucp", UCP_VERSION), ajv = new (Ajv2020 as any)({ strict: false, allErrors: true });
(addFormats as any)(ajv);
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".json") ? [p] : []; });
for (const f of walk(DIR)) ajv.addSchema(JSON.parse(readFileSync(f, "utf8")));
const valid = (ref: string, data: unknown) => { const v = ajv.getSchema(`https://ucp.dev/schemas/${ref}`); assert.ok(v, `schema ${ref}`); assert.ok(v(data), `${ref}: ${JSON.stringify(v.errors?.slice(0, 3))}\n${JSON.stringify(data).slice(0, 1500)}`); };

const BAR = "silver-bar-1oz", AGENT = "https://agent.example/profile.json", CAPS = ["cart", "checkout", "discount", "fulfillment"].map((x) => `dev.ucp.shopping.${x}`);
const theirs = (names = CAPS, version = UCP_VERSION) => ({ ucp: { version, services: {}, capabilities: Object.fromEntries(names.map((n) => [n, [{ version }]])), payment_handlers: {} } });
let mf: Miniflare, db: any, env: any, answers: Record<string, () => Response>, fetched: string[];
const realFetch = globalThis.fetch;
const shop = new Hono<any>();
shop.use("*", async (c, next) => { c.set("settings", await loadSettings(c.env.DB)); await withCatalog(null, () => next()); });
shop.route("/", ucp);
shop.post("/api/cms/cart/open", openSentCart as never);

const run = (sql: string, ...a: unknown[]) => db.prepare(sql).bind(...a).run();
const one = async (sql: string, ...a: unknown[]) => (await db.prepare(sql).bind(...a).first()) as any;
let zone = 0, post = 0, express = 0, desk = 0;
before(async () => {
  setLocalRateSource("http://127.0.0.1:9/");
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey }, jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
  const keys = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop", PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) };
  await initPii(keys as never);
  const add = (slug: string, name: string, more: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = { slug, name, price_cents: 2500, status: "active", created_at: 0, updated_at: 0, ...more }, k = Object.keys(row);
    return run(`INSERT INTO products (${k.join(", ")}) VALUES (${k.map((_, i) => `?${i + 1}`).join(", ")})`, ...Object.values(row));
  };
  await add("tee", "Tee", { options: JSON.stringify([{ name: "Size", values: ["S", "L"] }]) });
  await run("INSERT INTO product_variants (product_slug, id, position, option1, price_cents, sku) VALUES ('tee', 'aaaaaaa1', 0, 'S', 2500, ''), ('tee', 'aaaaaaa2', 1, 'L', 3000, '')");
  await add("draft", "Hidden draft", { status: "draft" });
  await add("cased", "Cased", { min_qty: 6, qty_step: 6, max_qty: 24, price_cents: 100 });
  await add("ring", "Ring", { addons: JSON.stringify([{ id: "a1b2c3d4", kind: "text", name: "Words", help: "", required: true, price: 500, max: 20, choices: [] }]) });
  await add("ebook", "E-book", { kind: "digital" });
  await ensureStockRows(db);
  await run("DELETE FROM shipping_rates"); await run("DELETE FROM shipping_zones");
  await run("INSERT INTO shipping_zones (name, countries, position, created_at) VALUES ('Europe', '[\"DE\",\"FR\"]', 0, 0)");
  zone = (await one("SELECT id FROM shipping_zones")).id;
  const rate = async (name: string, cents: number, kind: string, area = "") => { await run(`INSERT INTO shipping_rates (zone_id, name, price_cents, position, kind, pickup_area) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`, zone, name, cents, cents, kind, area); return (await one("SELECT MAX(id) id FROM shipping_rates")).id as number; };
  post = await rate("Post", 500, "ship"); express = await rate("Express", 1500, "ship"); desk = await rate("Berlin desk", 0, "pickup", "Berlin Mitte");
  await run("INSERT INTO discounts (method, code, title, type, value_kind, value, starts_at, created_at, updated_at) VALUES ('code', 'TEN', 'Ten off', 'order', 'percent', 10, 0, 0, 0)");
  await run("INSERT INTO policies (kind, body, updated_at) VALUES ('terms', 'Be kind.', 0)");
  env = { DB: db, ...keys, PASSWORD_PEPPER: "test-pepper-0123456789abcdefghijklmnop", BTCPAY_URL: "https://btcpay.example.com", BTCPAY_STORE_ID: "s", BTCPAY_API_KEY: "k", BTCPAY_WEBHOOK_SECRET: "w", PUBLIC_URL: SHOP_URL, ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" };
  globalThis.fetch = (async (url: any, init: any) => { const at = String(url?.url ?? url); if (!answers[at]) return realFetch(url, init); fetched.push(at); assert.equal(init.redirect, "manual"); return answers[at]!(); }) as typeof fetch;
});
after(async () => { globalThis.fetch = realFetch; setLocalRateSource(null); await mf.dispose(); });
beforeEach(async () => {
  for (const t of ["cms_login_attempts", "agent_checkouts", "agent_requests"]) await run(`DELETE FROM ${t}`);
  await run("UPDATE stock SET qty = 10");
  answers = { [AGENT]: () => Response.json(theirs()) }; fetched = []; forgetAgents();
  await saveSettings(db, { ucp_catalog: 1, ucp_checkout: 1, storefront_api: 0, storefront_lock: 0, languages: "", markets_on: 0 });
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  shop.request(`${SHOP_URL}/ucp${path}`, { method, headers: { "ucp-agent": `profile="${AGENT}"`, "request-id": "r-1", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }, env, { waitUntil() {}, passThroughOnException() {} } as never);
const said = async (r: Response | Promise<Response>, status: number): Promise<any> => { const x = await r, t = await x.text(); assert.equal(x.status, status, t); assert.equal(x.headers.get("cache-control"), "no-store"); return JSON.parse(t); };
const item = (id: string, quantity = 1) => ({ item: { id }, quantity });
const ANN = { first_name: "Ann", last_name: "Example", email: "Ann@Example.com", phone_number: "+4930123456" };
const HOME = { street_address: "Example Street 1", address_locality: "Berlin", postal_code: "10115", address_country: "DE" };
const to = (address: object, extra: object = {}) => ({ methods: [{ type: "shipping", destinations: [address], ...extra }] });
const full = { line_items: [item(BAR, 2)], buyer: ANN, fulfillment: to(HOME) };
const total = (x: any, type: string) => x.totals.filter((t: any) => t.type === type).map((t: any) => t.amount);
const adds = (x: any) => { if (!x.messages?.some((m: any) => /line_items/.test(m.path ?? "") && m.type === "error")) assert.equal(x.line_items.reduce((n: number, l: any) => n + l.item.price * l.quantity, 0), total(x, "subtotal")[0], "the lines and the subtotal agree"); assert.equal(x.totals.filter((t: any) => t.type !== "total").reduce((n: number, t: any) => n + t.amount, 0), total(x, "total")[0], JSON.stringify(x.totals)); };
const codes = (x: any, type = "error") => (x.messages ?? []).filter((m: any) => m.type === type).map((m: any) => m.code);
const checkout = async (r: Response | Promise<Response>, status = 200) => { const x = await said(r, status); valid("shopping/checkout.json", x); valid("shopping/discount.json#/$defs/dev.ucp.shopping.checkout", x); valid("shopping/fulfillment.json#/$defs/dev.ucp.shopping.checkout", x); adds(x); return x; };
const token = (x: any) => x.continue_url.split("#a.")[1];

test("the profile lists carts and checkouts only when that is on", () => {
  const off = profile(SHOP_URL), on = profile(SHOP_URL, true);
  valid("profile.json#/$defs/business_schema", on);
  assert.ok(!Object.keys(off.ucp.capabilities).some((k) => CAPS.includes(k)));
  assert.ok(CAPS.every((k) => k in on.ucp.capabilities) && Object.keys(on.ucp.payment_handlers).length === 0);
});

test("reading a request: what has no meaning is refused, what a person typed is tidied", () => {
  const bad = (b: unknown) => "bad" in readRequest(b, "checkout");
  for (const b of [null, [], {}, { line_items: "x" }, { line_items: [{}] }, { line_items: [{ item: { id: "" }, quantity: 1 }] }, { line_items: [{ item: { id: "a" }, quantity: 0 }] }, { line_items: [{ item: { id: "a" }, quantity: 1.5 }] }, { line_items: Array(21).fill(item("a")) }, { line_items: [], discounts: { codes: "TEN" } }, { line_items: [], cart_id: 5 }, { line_items: [], fulfillment: { methods: "x" } }]) assert.ok(bad(b), JSON.stringify(b)?.slice(0, 60));
  const r = readRequest({ line_items: [item("a", 1), item("a", 2)], buyer: { first_name: " An\u202en\n ", email: " ANN@example.com ", passport: "X1" }, fulfillment: to({ ...HOME, address_region: "BE", extended_address: "Flat 2", address_country: "germany" }) }, "checkout") as any;
  assert.deepEqual([r.lines, r.person.buyer, r.person.addresses[0].address_country], [[{ id: "a", quantity: 3, unit: true }], { first_name: "An n", email: "ann@example.com" }, "DE"]);
  assert.deepEqual(checkoutFields(r.person), { name: "An n", email: "ann@example.com", address: "Example Street 1, Flat 2", city: "Berlin, BE", postalCode: "10115" });
  assert.deepEqual([fitQuantity(1, { min: 6, step: 6, max: 24 }, null), fitQuantity(40, { min: 6, step: 6, max: 24 }, null), fitQuantity(12, { min: 6, step: 6, max: 24 }, 11), fitQuantity(6, { min: 6, step: 6, max: 24 }, 5)], [6, 24, 6, 0]);
});

test("the platform's profile: where it may be, what is taken from it, and how often it is fetched", async () => {
  assert.equal(profileUrl('profile="https://a.example/p"'), "https://a.example/p");
  assert.equal(profileUrl('version="1", profile="https://a.example/p"'), "https://a.example/p");
  assert.equal(profileUrl("https://a.example/p"), null);
  for (const u of ["http://a.example/p", "https://127.0.0.1/p", "https://localhost/p", "https://a.example:8443/p", "https://a:b@a.example/p", "https://printer.local/p"]) assert.deepEqual(await readAgent(db, `profile="${u}"`), { ok: false, status: 400, code: "invalid_profile_url", content: 'The UCP-Agent header must name the profile of the platform: profile="https://…", on a public host.' }, u);
  assert.deepEqual([common({}), common(theirs(CAPS, "2025-01-01"))].map((x: any) => x.code), ["profile_malformed", "version_unsupported"]);
  assert.deepEqual([...(common(theirs([CAPS[2]!, CAPS[3]!])) as any).can], [], "an extension without what it extends");
  assert.deepEqual([...(common({ ucp: { version: UCP_VERSION, capabilities: { [CAPS[1]!]: [{ version: "2026-01-11" }], constructor: 1 } } }) as any).can], [], "a version the shop does not speak");
  const u = "https://b.example/p", ask = (now: number) => readAgent(db, `profile="${u}"`, { now });
  answers[u] = () => new Response(null, { status: 302, headers: { location: "https://a.example/" } });
  assert.equal(((await ask(1000)) as any).code, "profile_unreachable");
  await ask(2000);
  assert.equal(fetched.length, 1, "a failure is remembered for a minute");
  answers[u] = () => new Response("<html>");
  assert.equal(((await ask(62_000)) as any).code, "profile_malformed");
  answers[u] = () => Response.json(theirs());
  assert.equal((await ask(200_000)).ok, true);
  await ask(700_000);
  assert.equal(fetched.length, 3);
  // One caller with ever new addresses is stopped before it takes what there is for all.
  let last: any;
  for (let i = 0; i < 7; i++) { answers[`https://n${i}.example/p`] = () => Response.json(theirs()); last = await readAgent(db, `profile="https://n${i}.example/p"`, { caller: "ucpwho:one", now: 800_000 }); }
  assert.equal(last.status, 429);
  answers["https://z.example/p"] = () => Response.json(theirs());
  assert.equal((await readAgent(db, 'profile="https://z.example/p"', { caller: "ucpwho:two", now: 800_000 })).ok, true);
});

test("off, locked, without headers or with a platform that can't: no cart and no checkout", async () => {
  assert.equal((await said(call("POST", "/checkout-sessions", full, { "request-id": "" }), 400)).code, "invalid_request");
  assert.equal((await said(call("POST", "/checkout-sessions", full, { "ucp-agent": "x" }), 400)).code, "invalid_profile_url");
  answers[AGENT] = () => Response.json(theirs(["dev.ucp.shopping.catalog.search"]));
  const no = await said(call("POST", "/checkout-sessions", full), 200);
  assert.deepEqual([no.ucp.status, codes(no)], ["error", ["capabilities_incompatible"]]);
  valid("common/types/error_response.json", no);
  await saveSettings(db, { ucp_checkout: 0 });
  assert.equal((await call("POST", "/checkout-sessions", full)).status, 404);
  await saveSettings(db, { ucp_checkout: 1, storefront_lock: 1 });
  assert.equal((await call("POST", "/carts", { line_items: [] })).status, 404);
  assert.equal((await one("SELECT COUNT(*) n FROM agent_checkouts")).n, 0);
});

test("a checkout grows: what is missing is said, and when nothing is, the buyer has to take over", async () => {
  let x = await checkout(call("POST", "/checkout-sessions", { line_items: [item(BAR, 2)] }), 201);
  const price = x.line_items[0].item.price;
  assert.deepEqual([x.status, codes(x), total(x, "subtotal")[0], total(x, "fulfillment")], ["incomplete", ["missing", "missing"], price * 2, []]);
  assert.deepEqual(x.messages.filter((m: any) => m.type === "error").map((m: any) => m.path), ["$.buyer.email", "$.fulfillment.methods[0].destinations"]);
  assert.match(x.id, /^chk_[A-Za-z0-9_-]{43,64}$/);
  assert.ok(x.continue_url.startsWith(`${SHOP_URL}/shop/cart/open#a.`) && !x.continue_url.includes(x.id));
  assert.deepEqual(x.links.map((l: any) => [l.type, l.url]), [["terms_of_service", `${SHOP_URL}/policies/terms-of-service`]]);
  x = await checkout(call("PUT", `/checkout-sessions/${x.id}`, { ...full, fulfillment: to({ ...HOME, street_address: "" }) }));
  assert.deepEqual([x.status, x.messages[0].path], ["incomplete", "$.fulfillment.methods[0].destinations[0].street_address"]);
  x = await checkout(call("PUT", `/checkout-sessions/${x.id}`, full));
  assert.deepEqual([x.status, codes(x), x.messages[0].severity, total(x, "fulfillment")[0], total(x, "total")[0]], ["requires_escalation", ["buyer_review"], "requires_buyer_review", 500, price * 2 + 500]);
  const m = x.fulfillment.methods[0];
  assert.deepEqual([m.selected_destination_id, m.destinations[0].type, m.groups[0].selected_option_id, m.groups[0].options.map((o: any) => [o.id, o.totals[0].amount])], ["address_1", "shipping_address", String(post), [[String(post), 500], [String(express), 1500]]]);
  assert.deepEqual([x.fulfillment.methods[1].type, x.fulfillment.methods[1].line_item_ids, x.fulfillment.methods[1].destinations[0].name], ["pickup", [], "Berlin Mitte"]);
  x = await checkout(call("PUT", `/checkout-sessions/${x.id}`, { ...full, fulfillment: to(HOME, { groups: [{ id: "parcel", selected_option_id: String(express) }] }) }));
  assert.equal(total(x, "fulfillment")[0], 1500);
  // Asking to place it changes nothing: that is the buyer's to do.
  const done = await checkout(call("POST", `/checkout-sessions/${x.id}/complete`, { payment: { instruments: [{ id: "p", handler_id: "h", type: "card", credential: { type: "PAN", number: "4242424242424242" } }] } }));
  assert.deepEqual([done.status, done.order, total(done, "total")], ["requires_escalation", undefined, total(x, "total")]);
  assert.deepEqual([(await one("SELECT COUNT(*) n FROM orders")).n, JSON.stringify(await one("SELECT * FROM agent_checkouts")).includes("4242")], [0, false]);
  assert.deepEqual((await checkout(call("GET", `/checkout-sessions/${x.id}`))).totals, x.totals);
});

test("delivery: a place to pick up, a country the shop does not serve, digital goods, and a platform without delivery", async () => {
  let x = await checkout(call("POST", "/checkout-sessions", { ...full, context: { address_country: "DE" }, fulfillment: { methods: [{ type: "pickup", selected_destination_id: String(desk) }] } }), 201);
  assert.deepEqual([x.status, x.fulfillment.methods[0].selected_destination_id, total(x, "fulfillment")[0]], ["requires_escalation", String(desk), 0]);
  x = await checkout(call("POST", "/checkout-sessions", { ...full, fulfillment: to({ ...HOME, address_country: "US" }) }), 201);
  assert.deepEqual([x.status, codes(x)], ["incomplete", ["address_undeliverable"]]);
  x = await checkout(call("POST", "/checkout-sessions", { ...full, fulfillment: to({ ...HOME, address_country: "Atlantis" }) }), 201);
  assert.deepEqual([codes(x), x.messages[0].path], [["invalid"], "$.fulfillment.methods[0].destinations[0].address_country"]);
  await run("CREATE TABLE kept_zones AS SELECT * FROM shipping_zones"); await run("CREATE TABLE kept_rates AS SELECT * FROM shipping_rates");
  // The first look at a shop without zones makes the two it starts with; an owner can delete those.
  for (let i = 0; i < 2; i++) { await run("DELETE FROM shipping_rates"); await run("DELETE FROM shipping_zones"); x = await checkout(call("POST", "/checkout-sessions", full), 201); }
  assert.deepEqual([x.status, codes(x), codes(x, "info"), total(x, "fulfillment")], ["requires_escalation", ["buyer_review"], ["delivery_quoted", "pays_in_bitcoin"], []], "a shop that quotes delivery by hand");
  await run("DELETE FROM shipping_rates"); await run("DELETE FROM shipping_zones"); await run("INSERT INTO shipping_zones SELECT * FROM kept_zones"); await run("INSERT INTO shipping_rates SELECT * FROM kept_rates");
  x = await checkout(call("POST", "/checkout-sessions", { line_items: [item("ebook")], buyer: ANN }), 201);
  assert.deepEqual([x.status, x.fulfillment], ["requires_escalation", undefined]);
  answers[AGENT] = () => Response.json(theirs([CAPS[1]!])); forgetAgents();
  x = await said(call("POST", "/checkout-sessions", full), 201);
  valid("shopping/checkout.json", x); adds(x);
  assert.deepEqual([x.status, x.fulfillment, x.discounts, codes(x), Object.keys(x.ucp.capabilities)], ["requires_escalation", undefined, undefined, ["delivery", "buyer_review"], [CAPS[1]]]);
});

test("items: only what can be bought, in the numbers it is sold in, with a sentence for the rest", async () => {
  await run("UPDATE stock SET qty = 50 WHERE slug = 'cased'");
  let x = await checkout(call("POST", "/checkout-sessions", { ...full, line_items: [item("cased", 7), item("tee:aaaaaaa2", 1), item("draft"), item("ring"), item("tee")] }), 201);
  assert.deepEqual(x.line_items.map((l: any) => [l.id, l.quantity]), [["cased", 12], ["tee:aaaaaaa2", 1]]);
  assert.deepEqual([codes(x), codes(x, "warning")], [["item_unavailable", "options_required", "item_unavailable"], ["quantity_adjusted"]]);
  assert.ok(!JSON.stringify(x).includes("Hidden draft") && JSON.stringify(x).includes(`${SHOP_URL}/shop/ring`));
  assert.deepEqual(codes(await checkout(call("GET", `/checkout-sessions/${x.id}`))), ["buyer_review"], "what was left out is said once");
  await run("UPDATE stock SET qty = 0 WHERE slug = 'tee:aaaaaaa2'");
  x = await checkout(call("GET", `/checkout-sessions/${x.id}`));
  assert.deepEqual([x.status, x.messages[0].code, x.messages[0].path], ["incomplete", "out_of_stock", "$.line_items[1]"]);
  const none = await said(call("POST", "/checkout-sessions", { line_items: [item("ring")] }), 200);
  valid("common/types/error_response.json", none);
  assert.deepEqual([none.messages[0].severity, none.continue_url], ["unrecoverable", `${SHOP_URL}/shop/ring`]);
  const same = await checkout(call("PUT", `/checkout-sessions/${x.id}`, { ...full, line_items: [item("draft")] }));
  assert.deepEqual([same.line_items.length, same.messages[0].code], [2, "item_unavailable"], "it stays as it was");
  const kg = await said(call("POST", "/checkout-sessions", { line_items: [{ item: { id: BAR, quantity_unit: { unit: "KGM", scale: 2 } }, quantity: 100 }] }), 200);
  assert.equal(kg.messages[0].code, "quantity_unit_mismatch");
});

test("discounts: applied by name, refused with a reason, and a refused code is not tried again", async () => {
  const x = await checkout(call("POST", "/checkout-sessions", { ...full, discounts: { codes: ["ten", "nope", "a b"] } }), 201), off = total(x, "discount")[0];
  assert.deepEqual([x.discounts.codes, x.discounts.applied, off < 0], [["TEN"], [{ title: "Ten off", amount: -off, code: "TEN" }], true]);
  assert.deepEqual(codes(x, "warning"), ["discount_code_invalid", "discount_code_invalid"]);
  const tries = async () => (await one("SELECT COUNT(*) n FROM cms_login_attempts WHERE key LIKE 'discount%'")).n, before = await tries();
  const y = await checkout(call("GET", `/checkout-sessions/${x.id}`));
  assert.deepEqual([codes(y, "warning"), await tries(), total(y, "discount")], [[], before, [off]]);
  // A cheaper price from a quantity on is a discount of its own, so the lines still add up.
  await run("INSERT INTO price_rules (title, value_kind, tiers, allow_discounts, created_at, updated_at) VALUES ('From two', 'percent', '[{\"qty\":2,\"value\":20}]', 1, 0, 0)");
  const two = await checkout(call("GET", `/checkout-sessions/${x.id}`));
  await run("DELETE FROM price_rules");
  assert.deepEqual([two.discounts.applied.map((d: any) => d.title), total(two, "subtotal")], [["From two", "Ten off"], total(y, "subtotal")]);
  // Out of tries: the code is not lost, only not in the price for now.
  for (let i = 0; i < 25; i++) await checkout(call("PUT", `/checkout-sessions/${x.id}`, { ...full, discounts: { codes: ["TEN", `WRONG${i}`] } }));
  const late = await checkout(call("GET", `/checkout-sessions/${x.id}`));
  assert.deepEqual([total(late, "discount"), codes(late, "warning")], [[], ["discount_code_invalid"]]);
  await run("DELETE FROM cms_login_attempts");
  assert.deepEqual(total(await checkout(call("GET", `/checkout-sessions/${x.id}`)), "discount"), [off]);
});

test("the same request twice is one checkout; the key with another body is refused", async () => {
  const key = { "idempotency-key": "550e8400-e29b-41d4-a716-446655440000" };
  const a = await checkout(call("POST", "/checkout-sessions", full, key), 201), b = await checkout(call("POST", "/checkout-sessions", full, key), 201);
  assert.deepEqual([a.id === b.id, (await one("SELECT COUNT(*) n FROM agent_checkouts")).n], [true, 1]);
  assert.equal((await said(call("POST", "/checkout-sessions", { ...full, buyer: {} }, key), 409)).code, "idempotency_conflict");
  answers["https://c.example/p"] = () => Response.json(theirs());
  await run("UPDATE agent_checkouts SET expires_at = 1");
  assert.equal((await checkout(call("GET", `/checkout-sessions/${(await checkout(call("POST", "/checkout-sessions", full, key), 201)).id}`))).status, "requires_escalation", "a repeat after it ended makes it again");
  const other = await checkout(call("POST", "/checkout-sessions", full, { ...key, "ucp-agent": 'profile="https://c.example/p"' }), 201);
  assert.notEqual(other.id, a.id, "another platform's key is another key");
  const one2 = { "idempotency-key": "u-1" }, two = { "idempotency-key": "u-2" };
  await checkout(call("PUT", `/checkout-sessions/${a.id}`, { ...full, line_items: [item(BAR, 1)] }, one2));
  await checkout(call("PUT", `/checkout-sessions/${a.id}`, { ...full, line_items: [item(BAR, 3)] }, two));
  assert.equal((await checkout(call("PUT", `/checkout-sessions/${a.id}`, { ...full, line_items: [item(BAR, 1)] }, one2))).line_items[0].quantity, 3, "an old request that comes late changes nothing");
});

test("a cart, and the one checkout made from it", async () => {
  const c = await said(call("POST", "/carts", { line_items: [item(BAR, 2)], buyer: { email: "ann@example.com" }, context: { address_country: "DE" }, discounts: { codes: ["TEN"] } }), 201);
  valid("shopping/cart.json", c); valid("shopping/discount.json#/$defs/dev.ucp.shopping.cart", c); adds(c);
  assert.deepEqual([c.status, c.fulfillment, c.ucp.payment_handlers, c.id.slice(0, 5)], [undefined, undefined, undefined, "cart_"]);
  assert.equal((await openForBuyer(db, token(c)))?.to, "cart");
  const x = await checkout(call("POST", "/checkout-sessions", { cart_id: c.id, line_items: [item("cased", 6)], buyer: { email: "x@example.com" }, fulfillment: to(HOME) }), 201);
  assert.deepEqual([x.line_items.map((l: any) => l.id), x.buyer.email, x.discounts.codes], [[BAR], "ann@example.com", ["TEN"]], "what is in the cart counts");
  assert.equal((await checkout(call("POST", "/checkout-sessions", { cart_id: c.id, line_items: [] }))).id, x.id);
  await checkout(call("POST", `/checkout-sessions/${x.id}/cancel`, {}));
  assert.notEqual((await checkout(call("POST", "/checkout-sessions", { cart_id: c.id, line_items: [] }), 201)).id, x.id);
  await said(call("POST", `/carts/${c.id}/cancel`, {}), 200);
  assert.deepEqual(codes(await said(call("GET", `/carts/${c.id}`), 200)), ["not_found"]);
  assert.deepEqual(codes(await said(call("GET", `/carts/${x.id}`), 200)), ["not_found"], "a checkout is no cart");
});

test("what is kept: hashes, a sealed person, and nothing of them once it is over", async () => {
  const x = await checkout(call("POST", "/checkout-sessions", { ...full, context: { postal_code: "99999" } }), 201), row = await one("SELECT * FROM agent_checkouts"), text = JSON.stringify(row);
  for (const secret of ["ann@example.com", "Ann", "Example Street", "10115", "99999", "+4930123456", x.id, token(x)]) assert.ok(!text.includes(secret), secret);
  assert.deepEqual([row.id_hash, row.link_hash], [await sha256Hex(x.id), await sha256Hex(token(x))]);
  assert.deepEqual([await openForBuyer(db, x.id), await openForBuyer(db, "a".repeat(64)), await openForBuyer(db, "' OR 1=1")], [null, null, null], "the assistant's id does not open it for a buyer");
  const y = await checkout(call("POST", `/checkout-sessions/${x.id}/cancel`, {}));
  assert.deepEqual([y.status, y.continue_url, (await one("SELECT pii FROM agent_checkouts")).pii, await openForBuyer(db, token(x))], ["canceled", undefined, null, null]);
  const z = await checkout(call("PUT", `/checkout-sessions/${x.id}`, full));
  assert.deepEqual([z.status, codes(z)], ["canceled", ["checkout_closed"]]);
  const late = Date.now() + KEEP_MS + 1000;
  await checkout(call("POST", "/checkout-sessions", full, { "idempotency-key": "k" }), 201);
  await pruneAgentCheckouts(db, late);
  assert.equal((await one("SELECT COUNT(*) n FROM agent_checkouts")).n, 0);
  await pruneAgentCheckouts(db, late + KEEP_MS);
  assert.equal((await one("SELECT COUNT(*) n FROM agent_requests")).n, 0);
});

test("the buyer opens it, orders, and the assistant hears that much", async () => {
  const x = await checkout(call("POST", "/checkout-sessions", { ...full, discounts: { codes: ["TEN"] }, fulfillment: to(HOME, { groups: [{ selected_option_id: String(express) }] }) }), 201);
  const open = async (b: unknown) => shop.request(`${SHOP_URL}/api/cms/cart/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }, env);
  assert.deepEqual(await (await open({ agent: token(x) })).json(), {
    lines: [{ slug: BAR, quantity: 2 }], all: true, to: "checkout", codes: ["TEN"], country: "Germany", returnUrl: null, rate: express,
    fields: { name: "Ann Example", email: "ann@example.com", phone: "+4930123456", address: "Example Street 1", city: "Berlin", postalCode: "10115" },
  });
  assert.equal((await open({ agent: "f".repeat(64) })).status, 404);
  assert.equal((await open({ lines: [{ slug: BAR, quantity: 1 }] })).status, 404, "a shop front's cart needs the Storefront API");
  await markOrdered(db, "f".repeat(64), "X-1");
  await markOrdered(db, token(x), "EXM-1");
  const y = await checkout(call("GET", `/checkout-sessions/${x.id}`));
  assert.deepEqual([y.status, y.order, y.buyer, y.fulfillment, y.continue_url], ["completed", { id: "EXM-1", label: "EXM-1", permalink_url: `${SHOP_URL}/account/orders/EXM-1` }, undefined, undefined, undefined]);
  assert.equal((await one("SELECT pii FROM agent_checkouts")).pii, null);
  assert.equal((await open({ agent: token(x) })).status, 404, "the link has done its work");
  assert.deepEqual(codes(await checkout(call("PUT", `/checkout-sessions/${x.id}`, full))), ["checkout_closed"]);
  assert.deepEqual(codes(await checkout(call("POST", `/checkout-sessions/${x.id}/cancel`, {}))), ["checkout_closed"]);
});

test("a market and a language: the catalog and the checkout say the same price, and the link goes there", async () => {
  await run("INSERT INTO fx_rates (currency, per_eur, day, fetched_at) VALUES ('EUR', 1, ?1, ?2), ('USD', 1.1, ?1, ?2) ON CONFLICT DO UPDATE SET per_eur = excluded.per_eur", new Date().toISOString().slice(0, 10), Date.now());
  await run("INSERT INTO markets (name, countries, currency, percent, rounding, active, domain, created_at, updated_at) VALUES ('Germany', '[\"DE\"]', 'EUR', 10, '', 1, 'de.example.com', 0, 0)");
  await saveSettings(db, { markets_on: 1, languages: "fr" });
  const found = await said(call("POST", "/catalog/product", { id: BAR, context: { address_country: "DE", language: "fr-FR" } }), 200), plain = await said(call("POST", "/catalog/product", { id: BAR }), 200);
  assert.equal(found.product.variants[0].price.amount, Math.round(plain.product.variants[0].price.amount * 1.1));
  assert.equal(found.product.url, `https://de.example.com/fr/shop/${BAR}`);
  const x = await checkout(call("POST", "/checkout-sessions", { ...full, context: { language: "fr" } }), 201);
  assert.deepEqual([x.line_items[0].item.price, x.continue_url.split("#")[0]], [found.product.variants[0].price.amount, "https://de.example.com/fr/shop/cart/open"]);
  await run("DELETE FROM markets");
});

test("budget: 60 calls a minute from one address", async () => {
  let last = 0;
  for (let i = 0; i < 61; i++) last = (await call("GET", "/carts/cart_x")).status;
  assert.equal(last, 429);
});

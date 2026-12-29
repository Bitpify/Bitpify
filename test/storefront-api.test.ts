// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The Storefront API: who may call it, what it shows and what it keeps to itself, the priced cart, and the link to the shop's checkout. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { b64url } from "../src/core/seal.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { withCatalog } from "../src/core/catalogView.ts";
import { SHOP_URL } from "../src/core/store.ts";
import { cartLink, cleanOrigin, cleanReturnUrl, OPEN_CART, parseOrigins, STOREFRONT_API } from "../src/core/storefrontApi.ts";
import { setLocalRateSource } from "../src/lib/btcRate.ts";
import { initPii } from "../src/lib/pii.ts";
import { loadSettings, saveSettings } from "../src/lib/settings.ts";
import { openSentCart } from "../src/lib/sentCart.ts";
import storefrontApi from "../src/routes/storefrontApi.ts";

const FRONT = "https://www.example.com", BAR = "silver-bar-1oz";
let mf: Miniflare, db: any, env: any;
const shop = new Hono<any>();
shop.use("*", async (c, next) => { c.set("settings", await loadSettings(c.env.DB)); await withCatalog(null, () => next()); });
shop.route(STOREFRONT_API, storefrontApi);
shop.post("/api/cms/cart/open", openSentCart as never);

const run = (sql: string, ...a: unknown[]) => db.prepare(sql).bind(...a).run();
before(async () => {
  setLocalRateSource("http://127.0.0.1:9/");
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey }, jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
  await initPii({ PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop", PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as never);
  const add = (slug: string, name: string, more: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = { slug, name, price_cents: 2500, status: "active", created_at: 0, updated_at: 0, ...more }, keys = Object.keys(row);
    return run(`INSERT INTO products (${keys.join(", ")}) VALUES (${keys.map((_, i) => `?${i + 1}`).join(", ")})`, ...Object.values(row));
  };
  await add("tee", "Tee", { options: JSON.stringify([{ name: "Size", values: ["S", "L"] }]), description: "Soft **cotton**.\n\n![Front](/media/tee.webp)\n\n[Care](/pages/care)", product_type: "Shirt", vendor: "Mill", tags: '["cotton"]', images: '["/site/tee.webp"]', cost_cents: 777, barcode: "4006381333931" });
  await run("INSERT INTO product_variants (product_slug, id, position, option1, price_cents, sku) VALUES ('tee', 'aaaaaaa1', 0, 'S', 2500, 'SECRET-SKU'), ('tee', 'aaaaaaa2', 1, 'L', 3000, 'SECRET-SKU2')");
  await add("draft", "Hidden draft", { status: "draft" });
  await add("company", "For companies", { company_only: 1 });
  await add("own-price", "Own price", { pwyw: 1, price_cents: 500 });
  await add("cased", "Cased", { min_qty: 6, qty_step: 6, max_qty: 24, price_cents: 100 });
  await add("ring", "Ring", { addons: JSON.stringify([{ id: "a1b2c3d4", kind: "text", name: "Words", help: "Inside", required: true, price: 500, max: 20, choices: [] }]) });
  await ensureStockRows(db);
  await run("INSERT INTO pages (handle, title, body, status, created_at, updated_at) VALUES ('care', 'Care', 'Wash **cold**.', 'published', 0, 0), ('secret', 'Secret', 'x', 'hidden', 0, 0)");
  await run("INSERT INTO content_types (handle, name, fields, pages, created_at, updated_at) VALUES ('faq', 'Questions', ?1, 0, 0, 0)", JSON.stringify([{ key: "answer", label: "Answer", type: "markdown" }, { key: "weight", label: "Weight", type: "number" }]));
  await run("INSERT INTO content_entries (type, handle, title, fields, status, created_at, updated_at) VALUES ('faq', 'one', 'First?', ?1, 'published', 0, 0), ('faq', 'two', 'Second?', '{}', 'hidden', 0, 0)", JSON.stringify({ answer: "**Yes**", weight: "12.5" }));
  await run("INSERT INTO discounts (method, code, title, type, value_kind, value, starts_at, created_at, updated_at) VALUES ('code', 'TEN', 'Ten off', 'order', 'percent', 10, 0, 0, 0)");
  env = { DB: db, PASSWORD_PEPPER: "test-pepper-0123456789abcdefghijklmnop" };
});
after(async () => { setLocalRateSource(null); await mf.dispose(); });
beforeEach(async () => {
  await run("DELETE FROM cms_login_attempts");
  await run("UPDATE stock SET qty = 10");
  await saveSettings(db, { storefront_api: 1, storefront_origins: `${FRONT}\nhttp://localhost:3000`, storefront_lock: 0, markets_on: 0, languages: "", default_language: "en" });
});

const call = (path: string, init: RequestInit = {}) => shop.request(`${SHOP_URL}${STOREFRONT_API}${path}`, init, env, { waitUntil() {}, passThroughOnException() {} } as never);
const get = async (path: string): Promise<any> => { const r = await call(path); assert.equal(r.status, 200, `${path}: ${await r.clone().text()}`); return r.json(); };
const cart = (body: unknown, headers: Record<string, string> = {}) => call("/cart", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const priced = async (body: unknown): Promise<any> => { const r = await cart(body); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
const inLink = (url: string): any => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(url.split("#")[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));

test("addresses: https with a host name, or this computer; nothing that could mean another site", () => {
  for (const [typed, want] of [["https://www.example.com", FRONT], ["https://WWW.example.com/", FRONT], ["https://a.example.com:8443", "https://a.example.com:8443"], ["http://localhost:3000", "http://localhost:3000"], ["http://127.0.0.1:5173", "http://127.0.0.1:5173"]] as const) assert.equal(cleanOrigin(typed), want, typed);
  for (const bad of ["http://www.example.com", "https://www.example.com/shop", "https://*.example.com", "*", "null", "https://user@example.com", "www.example.com", "https://intranet", "javascript:alert(1)", "https://example.com?x", ""]) assert.equal(cleanOrigin(bad), null, bad);
  assert.deepEqual(parseOrigins(`${FRONT}\n\n${FRONT}/ , http://localhost:3000`), { ok: true, origins: [FRONT, "http://localhost:3000"] });
  assert.deepEqual(parseOrigins(`${FRONT}\nexample`), { ok: false, bad: "example" });
  assert.equal(parseOrigins(Array.from({ length: 21 }, (_, i) => `https://s${i}.example.com`).join("\n")).ok, false);
});

test("the way back: only to a page on a listed address", () => {
  assert.equal(cleanReturnUrl(`${FRONT}/cart?x=1#top`, [FRONT]), `${FRONT}/cart?x=1#top`);
  for (const bad of ["https://www.example.com.evil.example/", "//www.example.com/", "https://evil.example/https://www.example.com", "https://www.example.com@evil.example/", "https://a:b@www.example.com/", "javascript:alert(1)", 5, null, `${FRONT}/${"x".repeat(500)}`]) assert.equal(cleanReturnUrl(bad, [FRONT]), null, String(bad));
});

test("the link: everything is after the #, in any script", () => {
  const url = cartLink(SHOP_URL, { to: "cart", lines: [{ slug: "ring", quantity: 1, addons: { a1b2c3d4: "Зірка ♥" } }] });
  assert.equal(url.split("#")[0], SHOP_URL + OPEN_CART);
  assert.match(url.split("#")[1], /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(inLink(url).lines[0].addons, { a1b2c3d4: "Зірка ♥" });
});

test("off, locked and suspended: nothing is said; on, only listed addresses get an answer in a browser", async () => {
  let r = await call("/products", { headers: { origin: FRONT } });
  assert.deepEqual([r.status, r.headers.get("access-control-allow-origin"), r.headers.get("access-control-allow-credentials"), r.headers.get("vary")], [200, FRONT, null, "Origin"]);
  r = await call("/products", { headers: { origin: "https://evil.example" } });
  assert.deepEqual([r.status, r.headers.get("access-control-allow-origin"), ((await r.json()) as any).error], [403, null, "origin_not_allowed"]);
  assert.equal((await call("/products", { headers: { origin: "null" } })).status, 403, "a page without an address (a file, a sandbox)");
  assert.equal((await call("/products")).status, 200, "a server sends no Origin");
  r = await call("/cart", { method: "OPTIONS", headers: { origin: FRONT, "access-control-request-method": "POST" } });
  assert.deepEqual([r.status, r.headers.get("access-control-allow-origin"), r.headers.get("access-control-allow-headers")], [204, FRONT, "content-type"]);
  assert.equal((await call("/cart", { method: "OPTIONS", headers: { origin: "https://evil.example" } })).headers.get("access-control-allow-origin"), null);
  await saveSettings(db, { storefront_lock: 1 });
  assert.equal((await call("/products")).status, 404);
  await saveSettings(db, { storefront_lock: 0, storefront_api: 0 });
  assert.equal((await call("/shop")).status, 404);
  assert.equal((await shop.request(`${SHOP_URL}/api/cms/cart/open`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, env)).status, 404);
  await saveSettings(db, { storefront_api: 1 });
  assert.equal((await shop.request(`${SHOP_URL}${STOREFRONT_API}/products`, {}, { ...env, STORE_SUSPENDED: "1" })).status, 503);
});

test("products: what a visitor sees, with nothing from the back office", async () => {
  const all = await get("/products?limit=100"), text = JSON.stringify(all), handles = all.products.map((p: any) => p.handle);
  assert.ok(handles.includes("tee") && handles.includes(BAR) && !handles.includes("draft") && !handles.includes("company"));
  const tee = all.products.find((p: any) => p.handle === "tee");
  assert.deepEqual([tee.price.min.amount, tee.price.max.amount, tee.needsChoice, tee.image, tee.url, tee.summary.startsWith("Soft cotton.")], [2500, 3000, true, `${SHOP_URL}/site/tee.webp`, `${SHOP_URL}/shop/tee`, true]);
  assert.equal(all.products.find((p: any) => p.handle === BAR).needsChoice, false);
  const { product } = await get("/products/tee"), full = JSON.stringify(product);
  // The cost as a value of its own: a time in the answer (updatedAt) can hold the same three digits.
  for (const secret of ["SECRET-SKU", "4006381333931", ":777", "costCents", "sku"]) assert.ok(!text.includes(secret) && !full.includes(secret), secret);
  assert.deepEqual(product.variants.map((v: any) => [v.item, v.title, v.price.amount, v.available, v.stock]), [["tee:aaaaaaa1", "S", 2500, true, 10], ["tee:aaaaaaa2", "L", 3000, true, 10]]);
  assert.ok(product.description.html.includes("<strong>cotton</strong>") && product.description.html.includes(`src="${SHOP_URL}/media/tee.webp"`) && product.description.html.includes('href="/pages/care"'), product.description.html);
  assert.deepEqual((await get("/products/ring")).product.addons, [{ id: "a1b2c3d4", kind: "text", name: "Words", help: "Inside", required: true, maxLength: 20, price: { amount: 500, currency: "EUR" } }]);
  assert.deepEqual((await get("/products/cased")).product.quantity, { min: 6, step: 6, max: 24, limited: true });
  assert.deepEqual([(await get("/products/own-price")).product.payWhatYouWant.min, (await get("/products/own-price")).product.payWhatYouWant.unit], [500, "cents"]);
  for (const h of ["draft", "company", "nothing", "constructor"]) assert.equal((await call(`/products/${h}`)).status, 404, h);
});

test("lists: pages, filters, order, search and named products", async () => {
  const names = async (q: string) => (await get(`/products?limit=100&${q}`)).products.map((p: any) => p.handle);
  assert.deepEqual(await names("type=shirt"), ["tee"]);
  assert.deepEqual(await names("tag=Cotton&vendor=mill"), ["tee"]);
  assert.deepEqual(await names("o.Size=L"), ["tee"]);
  assert.deepEqual(await names(`handles=tee,draft,${BAR}`), ["tee", BAR]);
  assert.deepEqual((await names("sort=price-asc"))[0], "cased");
  assert.ok((await names("q=cotton")).includes("tee"));
  const one = await get("/products?limit=1&page=2");
  assert.deepEqual([one.products.length, one.page, one.pages === one.total], [1, 2, true]);
  assert.equal((await call("/products?sort=constructor")).status, 400);
  assert.equal((await call("/products?collection=nothing")).status, 404);
  await run("INSERT INTO collections (handle, title, status, created_at, updated_at) VALUES ('quiet', 'Quiet', 'draft', 0, 0)");
  assert.deepEqual([(await call("/products?collection=quiet")).status, (await call("/collections/quiet")).status], [404, 404], "a collection that is not published");
  await run("UPDATE stock SET qty = 0 WHERE slug LIKE 'tee%'");
  await saveSettings(db, { html_cache_version: "sold" } as never);
  assert.ok(!(await names("available=1")).includes("tee"));
  assert.equal((await get("/products/tee")).product.available, false);
});

test("content: published pages and entries, typed; hidden ones are not there", async () => {
  assert.deepEqual((await get("/pages")).pages.map((p: any) => p.handle), ["care"]);
  assert.match((await get("/pages/care")).page.body.html, /<strong>cold<\/strong>/);
  assert.equal((await call("/pages/secret")).status, 404);
  assert.deepEqual((await get("/content")).types, [{ type: "faq", name: "Questions", description: "", entries: 1 }]);
  const { entry } = await get("/content/faq/one");
  assert.deepEqual([entry.url, entry.fields[0].value.markdown, entry.fields[1].value], [null, "**Yes**", 12.5]);
  assert.equal((await call("/content/faq/two")).status, 404);
  assert.equal((await call("/content/nothing")).status, 404);
  const home = await get("/shop");
  assert.ok(home.name && home.currency === "EUR" && home.localCurrency === null && home.bitcoin === null && Array.isArray(home.menus.header));
  assert.equal((await call("/orders")).status, 404);
  for (const p of ["/search?q=cotton", "/collections", "/blogs", "/policies"]) await get(p);
});

test("the cart: the shop's prices and discounts, a reason for each line that can't be bought, and nothing kept", async () => {
  const ok = await priced({ lines: [{ item: "tee:aaaaaaa2", quantity: 2, price: 1 }, { item: "ring", quantity: 1, addons: { a1b2c3d4: "Зірка" } }], codes: ["TEN"], returnUrl: `${FRONT}/cart` });
  assert.deepEqual([ok.ready, ok.lines[0].total.amount, ok.lines[1].price.amount, ok.subtotal.amount, ok.discount.amount, ok.total.amount], [true, 6000, 3000, 9000, 850, 8150], "add-ons are not discounted");
  assert.deepEqual([ok.codes.applied, ok.discounts[0].title], [["TEN"], "Ten off"]);
  const link = inLink(ok.links.checkout);
  assert.deepEqual([link.to, link.returnUrl, link.codes, link.lines.length, inLink(ok.links.cart).to], ["checkout", `${FRONT}/cart`, ["TEN"], 2, "cart"]);
  await run("UPDATE stock SET qty = 5 WHERE slug IN ('ring', 'tee:aaaaaaa1')");
  const bad = await priced({ lines: [{ item: "draft", quantity: 1 }, { item: "tee", quantity: 1 }, { item: "tee:aaaaaaa1", quantity: 6 }, { item: "cased", quantity: 4 }, { item: "ring", quantity: 1 }, { item: "own-price", quantity: 1 }] });
  assert.deepEqual([bad.ready, bad.lines.map((l: any) => l.problem.code)], [false, ["not_found", "not_found", "out_of_stock", "quantity", "addons", "amount"]]);
  assert.ok(!JSON.stringify(bad).includes("Hidden draft"), "the name of a draft stays inside");
  const away = await priced({ lines: [{ item: "nothing-at-all", quantity: 1 }, { item: "company", quantity: 1 }, { item: BAR, quantity: 1 }] });
  assert.deepEqual(away.lines.map((l: any) => [l.item, l.problem?.code ?? null, l.name === null, l.price === null]), [["nothing-at-all", "not_found", true, true], ["company", "not_found", true, true], [BAR, null, false, false]], "each answer stays with its own line");
  assert.ok(!JSON.stringify(away).includes("For companies"), "nor is a product for companies named");
  assert.equal(bad.lines[2].problem.stock, 5);
  const two = await priced({ lines: [{ item: "ring", quantity: 3, addons: { a1b2c3d4: "A" } }, { item: "ring", quantity: 3, addons: { a1b2c3d4: "B" } }] });
  assert.equal(two.lines[0].problem?.code, "out_of_stock", "lines of one item share its stock");
  assert.equal((await priced({ lines: [{ item: "own-price", quantity: 1, amount: 900 }] })).total.amount, 900);
  assert.equal((await priced({ lines: [{ item: BAR, quantity: 1 }], codes: ["NOPE"] })).codes.errors[0].code, "NOPE");
  const none = await priced({ lines: [] });
  assert.deepEqual([none.ready, none.links, none.total.amount], [false, null, 0]);
  for (const t of ["checkouts", "orders"]) assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()).n, 0, t);
});

test("the cart refuses what is no cart", async () => {
  const line = { item: BAR, quantity: 1 };
  for (const b of [null, [], {}, { lines: "x" }, { lines: [{ item: BAR }] }, { lines: [{ item: BAR, quantity: 0 }] }, { lines: [{ item: BAR, quantity: 1.5 }] }, { lines: [{ item: "../x", quantity: 1 }] }, { lines: Array(21).fill(line) }, { lines: [{ ...line, plan: "1" }] }, { lines: [{ ...line, amount: 9.5 }] }, { lines: [{ ...line, addons: { constructor: "x" } }] }, { lines: [line], codes: "TEN" }, { lines: [line], codes: ["a b"] }, { lines: [line], returnUrl: "https://evil.example/" }, { lines: [line], country: "Atlantis" }]) assert.equal((await cart(b)).status, 400, JSON.stringify(b)?.slice(0, 80));
  assert.equal((await call("/cart", { method: "POST", body: "{}" })).status, 400, "a form or plain text needs no preflight, so it is refused");
  assert.equal((await call("/cart", { method: "POST", headers: { "content-type": "application/json" }, body: `{"lines":[],"x":"${"y".repeat(50_000)}"}` })).status, 400);
});

test("a market: its prices and currency next to the shop's, sums that add up, and its address in the link", async () => {
  await run("INSERT INTO fx_rates (currency, per_eur, day, fetched_at) VALUES ('EUR', 1, ?1, ?2), ('USD', 1.1, ?1, ?2) ON CONFLICT DO UPDATE SET per_eur = excluded.per_eur, day = excluded.day, fetched_at = excluded.fetched_at", new Date().toISOString().slice(0, 10), Date.now());
  await run("INSERT INTO markets (name, countries, currency, percent, rounding, active, domain, created_at, updated_at) VALUES ('US', '[\"US\"]', 'USD', 0, '99', 1, 'us.example.com', 0, 0)");
  await saveSettings(db, { markets_on: 1 });
  const bar = (await get(`/products/${BAR}?country=US`)).product;
  assert.deepEqual([bar.price.min.currency, bar.price.min.local.currency, bar.price.min.local.amount % 100, bar.url], ["EUR", "USD", 99, `https://us.example.com/shop/${BAR}`]);
  assert.deepEqual((await get(`/products/${BAR}?country=US`)).product.price, bar.price, "the same from the kept catalog");
  assert.equal((await get(`/products/${BAR}?country=FR`)).product.price.min.local, undefined);
  const c = await priced({ lines: [{ item: BAR, quantity: 3 }], country: "US" });
  assert.deepEqual([c.lines[0].total.local.amount, c.subtotal.local.amount], [bar.price.min.local.amount * 3, bar.price.min.local.amount * 3]);
  assert.equal(c.total.local.amount, c.subtotal.local.amount + c.shipping.rates.find((x: any) => x.id === c.shipping.selected).price.local.amount);
  assert.ok(c.links.cart.startsWith(`https://us.example.com${OPEN_CART}#`) && inLink(c.links.cart).country === "US");
  await run("DELETE FROM markets");
});

test("a language: its links, and its name in the answer", async () => {
  await saveSettings(db, { languages: "fr" });
  const r = await call(`/products/${BAR}?lang=fr`);
  assert.equal(r.headers.get("content-language"), "fr");
  assert.equal(((await r.json()) as any).product.url, `${SHOP_URL}/fr/shop/${BAR}`);
  assert.equal((await call(`/products/${BAR}?lang=xx`)).headers.get("content-language"), "en");
});

test("opening the link: the shop says what goes in the cart, and where back is", async () => {
  const open = async (b: unknown) => { const r = await shop.request(`${SHOP_URL}/api/cms/cart/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }, env); return { status: r.status, body: (await r.json()) as any }; };
  const sent = { to: "checkout", lines: [{ slug: BAR, quantity: 2, planLabel: "Free forever" }, { slug: "draft", quantity: 1 }], codes: ["TEN", "<b>"], country: "DE", returnUrl: `${FRONT}/cart` };
  assert.deepEqual((await open(sent)).body, { lines: [{ slug: BAR, quantity: 2 }], all: false, to: "checkout", codes: ["TEN"], country: "Germany", returnUrl: `${FRONT}/cart` });
  assert.equal((await open({ ...sent, returnUrl: "https://evil.example/" })).body.returnUrl, null);
  for (const b of [null, 5, { lines: "x" }, { lines: [null] }]) assert.deepEqual((await open(b)).body.lines, [], JSON.stringify(b));
});

test("budgets: reads and carts are counted apart, per address", async () => {
  let last = 0;
  for (let i = 0; i < 61; i++) last = (await cart({ lines: [] })).status;
  assert.equal(last, 429);
  assert.equal((await call("/pages")).status, 200);
});

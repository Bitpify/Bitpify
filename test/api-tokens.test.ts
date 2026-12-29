// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The admin API: every way in that is refused, what each scope reaches, what a change records, and no buyer data. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { API_BASE, API_SCOPES, createToken, hasScope, MAX_ACTIVE_TOKENS, revokeToken, TOKEN_RE } from "../src/lib/apiTokens.ts";
import { setLocalRateSource } from "../src/lib/btcRate.ts";
import { sha256Hex } from "../src/lib/crypto.ts";
import { initPii, orderSealKeys } from "../src/lib/pii.ts";
import { runRetention } from "../src/lib/retention.ts";
import { DEFAULT_SETTINGS, loadSettings } from "../src/lib/settings.ts";
import adminApi, { API_FAILS, API_PER_MIN, API_WRITES_PER_MIN } from "../src/routes/adminApi.ts";
import type { Env } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const BAR = "silver-bar-1oz"; // 59.00
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop" };

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;

const app = new Hono<any>();
app.use("*", async (c, next) => { c.set("settings", await loadSettings(c.env.DB)); await next(); });
app.route(API_BASE, adminApi);

before(async () => {
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db as never);
  await ensureStockRows(db as never);
  const jwk = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
  await initPii({ ...SEAL, PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as unknown as Env);
  setLocalRateSource("http://127.0.0.1:9/");
  for (const [id, role] of [["own", "owner"], ["emp", "staff"]]) {
    await db.prepare("INSERT INTO cms_admins (id, email, password_hash, role, created_at) VALUES (?1, ?2, 'x', ?3, 0)").bind(id, `${id}@example.com`, role).run();
  }
});
after(async () => { setLocalRateSource(null); await mf.dispose(); });

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM api_tokens"), db.prepare("DELETE FROM api_token_log"), db.prepare("DELETE FROM cms_login_attempts"), db.prepare("DELETE FROM cms_activity"),
    db.prepare("INSERT INTO cms_settings (key, value) VALUES ('api_enabled', '1') ON CONFLICT (key) DO UPDATE SET value = '1'"),
    db.prepare("UPDATE products SET price_cents = 5900, compare_at_cents = NULL, price_unit = 'fiat', pwyw = 0, gift_card = 0, kind = 'physical', status = 'active', publish_at = NULL, min_qty = 1, qty_step = 1, max_qty = NULL, name = 'Bar', description = '' WHERE slug = ?1").bind(BAR),
    db.prepare("UPDATE stock SET qty = 10 WHERE slug = ?1").bind(BAR),
  ]);
});

const token = async (scopes: string[] = [...API_SCOPES], name = `t${Math.random()}`, by = "own") => {
  const r = await createToken(db as never, { name, scopes, days: 30, by });
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r;
};

async function call(method: string, path: string, t?: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(`https://shop.example.com${API_BASE}${path}`, {
    method,
    headers: { "cf-connecting-ip": "192.0.2.1", ...(t ? { authorization: `Bearer ${t}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  }, { DB: db });
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
}

const one = async (sql: string, ...args: unknown[]) => (await db.prepare(sql).bind(...args).first()) as any;
const product = () => one("SELECT * FROM products WHERE slug = ?1", BAR);
const qty = async (key = BAR) => (await one("SELECT qty FROM stock WHERE slug = ?1", key)).qty;
const logged = async () => (await db.prepare("SELECT method, path, status, change, token_name FROM api_token_log ORDER BY id").all()).results as any[];

test("the API is off by default, and says nothing while off", async () => {
  assert.equal(DEFAULT_SETTINGS.api_enabled, 0);
  const t = await token();
  await db.prepare("DELETE FROM cms_settings WHERE key = 'api_enabled'").run();
  for (const sent of [null, t.token, "bp_api_nonsense"]) {
    for (const path of ["", "/products", `/orders`, "/nothing"]) {
      const r = await call("GET", path, sent);
      assert.equal(r.status, 404);
      assert.equal(r.headers.get("www-authenticate"), null);
    }
  }
  const r = await call("PATCH", `/products/${BAR}`, t.token, { price_cents: 1 });
  assert.equal(r.status, 404);
  assert.equal((await product()).price_cents, 5900);
  assert.equal((await logged()).length, 0);
});

test("a token is shown once: only its hash is kept", async () => {
  const t = await token(["products:read"], "reader");
  assert.match(t.token, TOKEN_RE);
  const row = await one("SELECT * FROM api_tokens WHERE id = ?1", t.id);
  assert.equal(row.token_hash, await sha256Hex(t.token));
  assert.equal(row.hint, t.token.slice(-4));
  assert.ok(!Object.values(row).includes(t.token));
  assert.equal(row.expires_at - row.created_at, 30 * 86_400_000);
});

test("a token needs a name, a scope and one of the offered lifetimes; names and the number of live ones are limited", async () => {
  const make = (over: object) => createToken(db as never, { name: "x", scopes: ["products:read"], days: 30, by: "own", ...over });
  for (const bad of [{ name: "  " }, { name: "x".repeat(61) }, { scopes: [] }, { scopes: ["settings:write", "refunds:write", "buyers:write"] }, { days: 0 }, { days: 3650 }, { days: NaN }]) {
    assert.equal((await make(bad)).ok, false, JSON.stringify(bad));
  }
  const first = await make({ name: "Sync" });
  assert.ok(first.ok);
  assert.equal((await make({ name: "sync" })).ok, false, "a live name is taken");
  await revokeToken(db as never, first.id);
  assert.ok((await make({ name: "Sync" })).ok, "a revoked one frees its name");
  for (let i = 1; i < MAX_ACTIVE_TOKENS; i++) assert.ok((await make({ name: `n${i}` })).ok);
  assert.equal((await make({ name: "one too many" })).ok, false);
});

test("missing, wrong, expired, revoked and orphaned tokens are refused", async () => {
  const live = await token();
  assert.equal((await call("GET", "/products", live.token)).status, 200);

  const missing = await call("GET", "/products");
  assert.equal(missing.status, 401);
  assert.equal(missing.body.error, "missing_token");
  assert.equal(missing.headers.get("www-authenticate"), "Bearer");

  const wrong = `bp_api_${"A".repeat(43)}`;
  for (const [sent, headers] of [[wrong, {}], ["nonsense", {}], [live.token.slice(0, -1), {}], [null, { authorization: `Basic ${live.token}` }], [null, { authorization: live.token }], [null, { cookie: `admin=${live.token}` }]] as const) {
    const r = await call("GET", "/products", sent, undefined, headers);
    assert.equal(r.status, 401, `${sent} ${JSON.stringify(headers)}`);
  }
  // A token in the address is not a token.
  assert.equal((await call("GET", `/products?token=${live.token}&access_token=${live.token}`)).status, 401);

  const old = await token();
  await db.prepare("UPDATE api_tokens SET expires_at = ?1 WHERE id = ?2").bind(Date.now() - 1, old.id).run();
  assert.equal((await call("GET", "/products", old.token)).body.error, "token_expired");

  const gone = await token();
  await revokeToken(db as never, gone.id);
  const r = await call("PATCH", `/products/${BAR}`, gone.token, { price_cents: 1 });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, "token_revoked");
  assert.equal((await product()).price_cents, 5900);

  const staff = await token([...API_SCOPES], "made by staff", "emp");
  assert.equal((await call("GET", "/products", staff.token)).status, 401, "only an owner's token works");
  const orphan = await token([...API_SCOPES], "orphan", "nobody");
  assert.equal((await call("GET", "/products", orphan.token)).status, 401);

  // A dead token that is still used shows in the log; a made-up one has nobody to show it under.
  assert.deepEqual((await logged()).map((l) => l.status), [200, 401, 401]);
});

test("refused sign-ins from one address turn into 429, and a good token still works", async () => {
  const live = await token();
  for (let i = 0; i < API_FAILS; i++) assert.equal((await call("GET", "/products", "bp_api_x")).status, 401);
  assert.equal((await call("GET", "/products", "bp_api_x")).status, 429);
  assert.equal((await call("GET", "/products", "bp_api_x", undefined, { "cf-connecting-ip": "192.0.2.2" })).status, 401);
  assert.equal((await call("GET", "/products", live.token)).status, 200);
});

test("each token has a budget of requests and a smaller one of changes", async () => {
  const a = await token(), b = await token();
  const fill = (key: string, n: number) => db.batch(Array.from({ length: n }, () => db.prepare("INSERT INTO cms_login_attempts (key, at) VALUES (?1, ?2)").bind(key, Date.now())));
  await fill(`api:w:${a.id}`, API_WRITES_PER_MIN);
  const w = await call("PATCH", `/inventory/${BAR}`, a.token, { adjust: 1 });
  assert.equal(w.status, 429);
  assert.equal(await qty(), 10);
  assert.equal((await call("GET", "/inventory", a.token)).status, 200, "reading is still allowed");

  await fill(`api:tok:${a.id}`, API_PER_MIN);
  for (let i = 0; i < 3; i++) {
    const r = await call("GET", "/products", a.token);
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), "60");
  }
  assert.equal((await call("GET", "/products", b.token)).status, 200, "another token is not affected");
  assert.equal((await logged()).filter((l) => l.status === 429 && l.path.endsWith("/products")).length, 1, "one line a minute, not one per refusal");
});

test("every endpoint asks for its own scope", async () => {
  const routes: [string, string, string, unknown?][] = [
    ["GET", "/products", "products:read"], ["GET", `/products/${BAR}`, "products:read"], ["PATCH", `/products/${BAR}`, "products:write", { price_cents: 100 }],
    ["GET", "/inventory", "inventory:read"], ["GET", `/inventory/${BAR}`, "inventory:read"], ["PATCH", `/inventory/${BAR}`, "inventory:write", { adjust: 1 }],
    ["GET", "/orders", "orders:read"], ["GET", "/orders/BP-20260101-00000000", "orders:read"], ["GET", "/orders/BP-20260101-00000000/buyer", "buyers:read"],
    ...["parcels", "ready-for-pickup", "out-for-delivery", "delivered", "tags", "notes", "cancel"].map((x): [string, string, string, unknown] => ["POST", `/orders/BP-20260101-00000000/${x}`, "orders:write", {}]),
  ];
  routes.push(["GET", "/checkout", "checkout:read"], ["PUT", "/checkout", "checkout:write", { parts: [] }]);
  // A route added later must be listed here with its scope.
  const registered = new Set(adminApi.routes.filter((r) => r.method !== "ALL" && r.path !== "/").map((r) => `${r.method} ${r.path}`));
  assert.equal(registered.size, routes.length, [...registered].join());
  for (const scope of API_SCOPES) {
    const t = await token([scope]);
    for (const [method, path, needs, body] of routes) {
      const r = await call(method, path, t.token, body);
      if (hasScope([scope], needs as never)) assert.notEqual(r.status, 403, `${scope} on ${method} ${path}`);
      else {
        assert.equal(r.status, 403, `${scope} on ${method} ${path}`);
        assert.equal(r.body.error, "insufficient_scope");
      }
    }
    await db.prepare("UPDATE products SET price_cents = 5900 WHERE slug = ?1").bind(BAR).run();
  }
  assert.equal(hasScope(["inventory:write"], "inventory:read"), true);
  assert.equal(hasScope(["inventory:read"], "inventory:write"), false);
});

test("nothing else is there: settings, staff, secrets, refunds, credit and gift cards have no address", async () => {
  const t = await token();
  for (const path of ["/settings", "/staff", "/admins", "/secrets", "/customers", "/refunds", "/store-credit", "/gift-cards", "/tokens", "/orders/x/refund", `/orders/x/mark-paid`]) {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const r = await call(method, path, t.token, method === "GET" ? undefined : {});
      assert.equal(r.status, 404, `${method} ${path}`);
    }
  }
  assert.equal((await call("DELETE", `/products/${BAR}`, t.token)).status, 404);
  assert.equal((await call("POST", "/products", t.token, {})).status, 404);
  const who = await call("GET", "", t.token);
  assert.deepEqual(who.body.token.scopes, [...API_SCOPES]);
  assert.equal(who.headers.get("cache-control"), "no-store");
  assert.equal(who.headers.get("access-control-allow-origin"), null);
});

test("products: read without cost, change with a log line, an activity line and a fresh page cache", async () => {
  const t = await token(["products:write"], "catalog sync");
  await db.prepare("UPDATE products SET cost_cents = 1234 WHERE slug = ?1").bind(BAR).run();
  const got = await call("GET", `/products/${BAR}`, t.token);
  assert.equal(got.body.product.price_cents, 5900);
  assert.ok(!JSON.stringify(got.body).includes("1234"), "cost per item stays in the admin");
  const before = (await one("SELECT value FROM cms_settings WHERE key = 'html_cache_version'"))?.value;

  const r = await call("PATCH", `/products/${BAR}`, t.token, { price_cents: 6100, compare_at_price_cents: 7000, name: "  New\n name ", description: "Line 1\r\nLine 2", status: "draft" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = await product();
  assert.deepEqual([p.price_cents, p.compare_at_cents, p.name, p.description, p.status, p.cost_cents], [6100, 7000, "New name", "Line 1\nLine 2", "draft", 1234]);
  assert.notEqual((await one("SELECT value FROM cms_settings WHERE key = 'html_cache_version'"))?.value, before);
  const log = await logged();
  assert.equal(log.length, 2);
  assert.match(log[1].change, /price_cents 5900 → 6100/);
  assert.match(log[1].change, /status active → draft/);
  const act = await one("SELECT admin, what FROM cms_activity");
  assert.match(act.admin, /catalog sync/);
  assert.match(act.what, /5900 → 6100/);

  // The same values again change nothing and record no change.
  const same = await call("PATCH", `/products/${BAR}`, t.token, { price_cents: 6100 });
  assert.deepEqual(same.body.changed, []);
  assert.equal((await logged())[2].change, null);
  assert.equal((await product()).updated_at, p.updated_at);

  const stale = await call("PATCH", `/products/${BAR}`, t.token, { price_cents: 6200, if_updated_at: got.body.product.updated_at });
  assert.equal(stale.status, 409);
  assert.equal((await product()).price_cents, 6100);
});

test("products: a refused change writes nothing at all", async () => {
  const t = await token(["products:write"]);
  const patch = async (body: unknown, status = 400) => {
    const r = await call("PATCH", `/products/${BAR}`, t.token, body);
    assert.equal(r.status, status, `${JSON.stringify(body)} → ${JSON.stringify(r.body)}`);
  };
  for (const bad of [
    { price_cents: 0 }, { price_cents: -1 }, { price_cents: 1.5 }, { price_cents: "100" }, { price_cents: 100_000_001 }, { price_cents: null },
    { compare_at_price_cents: 5900 }, { compare_at_price_cents: 1 }, { name: "" }, { name: "x".repeat(121) }, { description: "x".repeat(5001) }, { status: "deleted" },
    { cost_cents: 1 }, { gift_card: 1 }, { slug: "other" }, { name: "ok", price_unit: "btc" }, { variants: [{ id: "deadbeef", price_cents: 5 }] }, { variants: {} },
    { custom_fields: { nope: "1" } }, [], "x", "{",
  ]) await patch(bad);
  assert.equal((await call("PATCH", `/products/${BAR}`, t.token, "{}", { "content-type": "text/plain" })).status, 415);
  await patch(JSON.stringify({ description: "x".repeat(70_000) }));
  assert.equal((await call("PATCH", "/products/no-such-thing", t.token, {})).status, 404);

  await db.prepare("UPDATE products SET price_unit = 'btc', price_cents = 100000 WHERE slug = ?1").bind(BAR).run();
  await patch({ price_cents: 5 }, 403);
  await db.prepare("UPDATE products SET price_unit = 'fiat', pwyw = 1, price_cents = 500 WHERE slug = ?1").bind(BAR).run();
  await patch({ price_cents: 5 }, 403);
  await db.prepare("UPDATE products SET pwyw = 0, kind = 'digital', gift_card = 1 WHERE slug = ?1").bind(BAR).run();
  await patch({ price_cents: 5 }, 403);
  await patch({ name: "Renamed" }, 403);
  assert.equal((await call("PATCH", `/inventory/${BAR}`, (await token(["inventory:write"])).token, { adjust: 1 })).status, 403);

  const p = await product();
  assert.deepEqual([p.price_cents, p.name, p.status], [500, "Bar", "active"]);
  assert.equal((await logged()).filter((l) => l.change).length, 0);
  assert.equal(await one("SELECT * FROM cms_activity"), null);
});

test("products: variants and custom fields", async () => {
  await db.batch([
    db.prepare("INSERT INTO products (slug, name, price_cents, description, status, options, created_at, updated_at) VALUES ('tee', 'Tee', 1000, '', 'active', ?1, 1, 1)").bind(JSON.stringify([{ name: "Size", values: ["S", "M"] }])),
    db.prepare("INSERT INTO product_variants (product_slug, id, position, option1, price_cents, sku) VALUES ('tee', 'aaaaaaa1', 0, 'S', 1000, 'TEE-S')"),
    db.prepare("INSERT INTO product_variants (product_slug, id, position, option1, price_cents, sku) VALUES ('tee', 'aaaaaaa2', 1, 'M', 1100, 'TEE-M')"),
    db.prepare("INSERT INTO custom_field_defs (resource, key, label, type, position, created_at) VALUES ('product', 'boxed', 'Boxed', 'yes_no', 0, 0)"),
    db.prepare("INSERT INTO custom_field_defs (resource, key, label, type, position, created_at) VALUES ('product', 'sheet', 'Sheet', 'url', 1, 0)"),
  ]);
  const t = await token(["products:write", "inventory:write"]);
  assert.equal((await call("PATCH", "/products/tee", t.token, { price_cents: 900 })).status, 400, "a product with variants is priced by variant");
  assert.equal((await call("PATCH", "/products/tee", t.token, { custom_fields: { sheet: "javascript:alert(1)" } })).status, 400);
  assert.equal((await call("PATCH", "/products/tee", t.token, { variants: [{ id: "aaaaaaa1", price_cents: 1200 }, { id: "aaaaaaa1", sku: "x" }] })).status, 400);
  // One bad variant refuses the whole change.
  assert.equal((await call("PATCH", "/products/tee", t.token, { name: "Shirt", variants: [{ id: "aaaaaaa1", price_cents: 1200 }, { id: "aaaaaaa2", compare_at_price_cents: 5 }] })).status, 400);

  const r = await call("PATCH", "/products/tee", t.token, { variants: [{ id: "aaaaaaa1", price_cents: 1200, compare_at_price_cents: 1500, sku: " NEW-S " }], custom_fields: { boxed: true, sheet: "/pages/care" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.product.custom_fields, { boxed: true, sheet: "/pages/care" });
  assert.deepEqual(r.body.product.variants.map((v: any) => [v.price_cents, v.compare_at_price_cents, v.sku]), [[1200, 1500, "NEW-S"], [1100, null, "TEE-M"]]);
  const cleared = await call("PATCH", "/products/tee", t.token, { custom_fields: { boxed: null } });
  assert.deepEqual(cleared.body.product.custom_fields, { sheet: "/pages/care" });

  // Stock is by variant.
  assert.equal((await call("PATCH", "/inventory/tee", t.token, { adjust: 1 })).status, 404);
  assert.equal((await call("PATCH", "/inventory/tee:ffffffff", t.token, { adjust: 1 })).status, 404);
  assert.deepEqual((await call("PATCH", "/inventory/tee:aaaaaaa2", t.token, { adjust: 4 })).body, { key: "tee:aaaaaaa2", available: 4 });
  const list = (await call("GET", "/inventory?limit=2", t.token)).body;
  assert.equal(list.inventory.length, 2);
  assert.ok(list.next_after);
});

test("inventory: a count is set only from the expected one, and never leaves the range", async () => {
  const t = await token(["inventory:write"], "warehouse");
  const patch = (body: unknown) => call("PATCH", `/inventory/${BAR}`, t.token, body);
  assert.deepEqual((await patch({ adjust: -3 })).body, { key: BAR, available: 7 });
  assert.deepEqual((await patch({ available: 25, expected: 7 })).body, { key: BAR, available: 25 });
  const stale = await patch({ available: 99, expected: 7 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.available, 25);
  assert.equal((await patch({ adjust: -26 })).status, 409);
  assert.equal((await patch({ adjust: 100_000 })).status, 409);
  for (const bad of [{}, { adjust: 0 }, { adjust: 1.5 }, { adjust: "1" }, { available: 5 }, { available: -1, expected: 25 }, { available: 100_001, expected: 25 }, { adjust: 1, available: 3, expected: 25 }]) {
    assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(await qty(), 25);
  assert.deepEqual((await logged()).filter((l) => l.change).map((l) => l.change), [`stock ${BAR}: 10 → 7`, `stock ${BAR}: 7 → 25`]);
  assert.equal((await db.prepare("SELECT what FROM cms_activity").all()).results.length, 2);
});

test("orders: what was bought and for how much, never who bought it", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const id = createOrderId();
    ids.push(id);
    await reserveOrder(db as never, {
      id, lines: [{ slug: BAR, quantity: 2 }], buyerName: "Secret Person", buyerEmail: "secret.person@example.com", buyerCountry: "Portugal",
      buyerAddress: "1 Hidden Street", buyerCity: "Quietville", buyerPostalCode: "9999-999", buyerPhone: "+351 000 000 000", buyerNote: "leave at the back door",
      seal: orderSealKeys(),
    });
  }
  await db.prepare("INSERT INTO cms_order_meta (order_id, source, shipping_cents, tracking_number, updated_at) VALUES (?1, 'web', 500, 'TRACKSECRET', 1)").bind(ids[0]).run();
  const t = await token(["orders:read"]);
  const single = await call("GET", `/orders/${ids[0]}`, t.token);
  assert.equal(single.status, 200, JSON.stringify(single.body));
  const o = single.body.order;
  assert.deepEqual([o.status, o.total_cents, o.shipping_cents, o.amount_total_cents, o.country], ["reserved", 11800, 500, 12300, "Portugal"]);
  assert.deepEqual(o.items, [{ key: BAR, sku: null, title: null, quantity: 2, unit_price_cents: 5900, line_cents: 11800 }]);

  const seen: string[] = [];
  let before = "";
  for (;;) {
    const r: any = await call("GET", `/orders?limit=2&status=reserved${before ? `&before=${before}` : ""}`, t.token);
    seen.push(...r.body.orders.map((x: any) => x.id));
    const all = JSON.stringify(r.body) + JSON.stringify(single.body);
    for (const word of ["Secret", "secret", "Hidden", "Quietville", "9999-999", "+351", "back door", "TRACKSECRET", "[sealed]", "buyer", "email"]) assert.ok(!all.includes(word), word);
    if (!r.body.next_before) break;
    before = r.body.next_before;
  }
  assert.deepEqual([...seen].sort(), [...ids].sort());
  assert.deepEqual((await call("GET", "/orders?status=paid", t.token)).body.orders, []);
  assert.equal((await call("GET", "/orders?status=nope", t.token)).status, 400);
  assert.equal((await call("GET", "/orders?before=nope", t.token)).status, 400);
  assert.equal((await call("GET", "/orders/nope", t.token)).status, 404);
});

test("a change is logged with it or not made", async () => {
  const t = await token(["inventory:write", "products:write"]);
  await db.prepare("CREATE TRIGGER no_log BEFORE INSERT ON api_token_log BEGIN SELECT RAISE(ABORT, 'log down'); END").run();
  try {
    assert.equal((await call("PATCH", `/inventory/${BAR}`, t.token, { adjust: 1 })).status, 500);
    assert.equal((await call("PATCH", `/products/${BAR}`, t.token, { price_cents: 100 })).status, 500);
    const read = await call("GET", "/products", t.token);
    assert.equal(read.status, 500, "nothing is read without a log line either");
    assert.equal(read.body.products, undefined);
  } finally {
    await db.prepare("DROP TRIGGER no_log").run();
  }
  assert.equal(await qty(), 10);
  assert.equal((await product()).price_cents, 5900);
});

test("a product can be scheduled to go live; the date belongs to a draft and never comes back", async () => {
  const t = await token(["products:write", "products:read"]);
  const at = new Date(Date.now() + 86_400_000).toISOString();
  const patch = (body: object) => call("PATCH", `/products/${BAR}`, t.token, body);
  for (const bad of [{ publish_at: at }, { status: "draft", publish_at: "tomorrow" }, { status: "draft", publish_at: "2027-03-31T09:00" }, { status: "draft", publish_at: "2020-01-01T00:00:00Z" }, { status: "draft", publish_at: 5 }]) {
    assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  }
  let r = await patch({ status: "draft", publish_at: at });
  assert.deepEqual([r.status, r.body.product.status, r.body.product.publish_at], [200, "draft", at]);
  r = await patch({ name: "Bar two" });
  assert.equal(r.body.product.publish_at, at, "another change leaves it");
  assert.equal((await patch({ publish_at: at })).body.changed.length, 0);
  r = await patch({ status: "active" });
  assert.deepEqual([r.body.product.status, r.body.product.publish_at, (await product()).publish_at], ["active", null, null]);
  // On sale by its date, not written down yet: back to draft must stay a draft.
  await db.prepare("UPDATE products SET status = 'draft', publish_at = ?1 WHERE slug = ?2").bind(Date.now() - 1000, BAR).run();
  assert.equal((await call("GET", `/products/${BAR}`, t.token)).body.product.status, "active");
  r = await patch({ status: "draft" });
  assert.deepEqual([r.body.product.status, (await product()).publish_at], ["draft", null]);
});

test("quantity rules are read and changed, one at a time or together", async () => {
  const t = await token(["products:write", "products:read"]);
  const patch = (body: object) => call("PATCH", `/products/${BAR}`, t.token, body);
  const rule = async () => { const p = await product(); return [p.min_qty, p.qty_step, p.max_qty]; };
  let r = await patch({ min_quantity: 24, case_size: 12, max_quantity: 240 });
  assert.deepEqual([r.status, r.body.product.min_quantity, r.body.product.case_size, r.body.product.max_quantity], [200, 24, 12, 240], JSON.stringify(r.body));
  assert.deepEqual(r.body.changed, ["quantity min 1, case 1, max shop limit → min 24, case 12, max 240"]);
  r = await patch({ max_quantity: null });
  assert.deepEqual(await rule(), [24, 12, null], "null puts one back, and the others stay");
  for (const bad of [{ min_quantity: 30 }, { case_size: "12" }, { case_size: 0 }, { max_quantity: 12 }]) assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await patch({ min_quantity: 24 })).body.changed.length, 0);
  await patch({ min_quantity: null, case_size: null });
  assert.deepEqual(await rule(), [1, 1, null]);
});

test("retention: lines that only read go after 30 days, changes after a year", async () => {
  const day = 86_400_000, now = Date.now();
  const add = (at: number, change: string | null) => db.prepare("INSERT INTO api_token_log (at, token_id, token_name, method, path, status, change) VALUES (?1, 'i', 'n', 'GET', '/p', 200, ?2)").bind(at, change).run();
  await add(now - 31 * day, null);
  await add(now - 29 * day, null);
  await add(now - 31 * day, "kept");
  await add(now - 366 * day, "old");
  await runRetention({ DB: db } as never, DEFAULT_SETTINGS, now);
  assert.deepEqual((await logged()).map((l) => l.change), [null, "kept"]);
});

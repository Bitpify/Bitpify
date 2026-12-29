// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Apps: what a manifest may say, the handover of the token, renewal, pausing, removal, and the example app against a real shop. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
// @ts-expect-error plain JavaScript, for people who write an app
import { createApp, isPublic, opened, signed } from "../examples/app/app.mjs";
import { checkAppUrl, manifestChanges, readManifest, type AppManifest } from "../src/core/apps.ts";
import { b64url } from "../src/core/seal.ts";
import { initPii } from "../src/lib/pii.ts";
import type { Env } from "../src/types.ts";
import { SHOP_URL } from "../src/core/store.ts";
import { API_BASE, createToken, listTokens, revokeToken } from "../src/lib/apiTokens.ts";
import { addApp, APP_TOKEN_DAYS, appLinks, connectApp, fetchManifest, getApp, listApps, openLink, pauseApp, removeApp, renewApps } from "../src/lib/apps.ts";
import { loadSettings } from "../src/lib/settings.ts";
import { deliverDueWebhooks, emitEvent } from "../src/lib/webhooks.ts";
import { required } from "../src/lib/permissions.ts";
import { sha256Hex } from "../src/lib/crypto.ts";
import adminApi from "../src/routes/adminApi.ts";

const URL_ = "https://app.example.com/bitpify-app.json", DAY = 86_400_000;
let mf: Miniflare, db: any, env: any;
const shop = new Hono<any>();
shop.use("*", async (c, next) => { c.set("settings", await loadSettings(c.env.DB)); await next(); });
shop.route(API_BASE, adminApi);

before(async () => {
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  for (const id of ["own", "two"]) await db.prepare("INSERT INTO cms_admins (id, email, password_hash, role, created_at) VALUES (?1, ?1 || '@example.com', 'x', 'owner', 0)").bind(id).run();
  // Addresses are counted by a keyed hash.
  const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey }, jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
  await initPii({ PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop", PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) } as unknown as Env);
  env = { DB: db, PASSWORD_PEPPER: "test-pepper-0123456789abcdefghijklmnop" };
});
after(async () => { await mf.dispose(); });
beforeEach(async () => { await db.batch(["apps", "api_tokens", "api_token_log", "webhook_deliveries", "webhook_endpoints", "cms_login_attempts"].map((t) => db.prepare(`DELETE FROM ${t}`))); });

const one = async (sql: string, ...a: unknown[]) => (await db.prepare(sql).bind(...a).first()) as any;
const raw = (over: object = {}) => ({
  format: "bitpify-app", version: 1, id: "labels", name: "Labels", about: "Prints labels", developer: { name: "Example Apps", support: "help@example.com", privacy: "https://example.com/privacy" },
  scopes: ["orders:read"], connect_url: "https://app.example.com/connect", ...over,
});
const read = (over: object = {}, local = false) => readManifest(raw(over), URL_, local);
const good = (over: object = {}): AppManifest => { const r = read(over); assert.ok(r.ok, r.ok ? "" : r.error); return r.app; };
const why = (over: object) => { const r = read(over); return r.ok ? "accepted" : r.error; };

/** An app that says yes, and remembers what it was sent. */
function fake(answer: () => number = () => 204) {
  const got: { url: string; body: any; headers: Headers }[] = [];
  const fetchImpl = (async (url: string, init: any) => { got.push({ url, body: JSON.parse(init.body), headers: new Headers(init.headers) }); return new Response(null, { status: answer() }); }) as unknown as typeof fetch;
  return { got, fetchImpl };
}
const call = (path: string, token: string, init: RequestInit = {}) => shop.request(`${SHOP_URL}${API_BASE}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "cf-connecting-ip": "192.0.2.1" } }, env);

test("a manifest: what is taken and what is refused, with the reason", () => {
  const a = good({ scopes: ["orders:write", "orders:read"], events: ["order.paid"], webhook_url: "https://app.example.com/hook", why: { "orders:write": " To\u202e tag \n them ", nope: "x" }, links: [{ place: "order", label: "Print", url: "https://app.example.com/print" }] });
  assert.deepEqual([a.scopes, a.events, a.why, a.links.length], [["orders:read", "orders:write"], ["order.paid"], { "orders:write": "To tag them" }, 1]);
  assert.match(why({ format: "x" }), /does not answer with an app/);
  assert.match(why({ version: 2 }), /newer Bitpify/);
  for (const id of ["A", "ab", "-ab", "a_b", "x".repeat(41), 5]) assert.match(why({ id }), /no valid id/, String(id));
  assert.match(why({ scopes: [] }), /does not say what it wants/);
  assert.match(why({ scopes: ["settings:write"] }), /does not know: settings:write/);
  assert.match(why({ events: ["order.exploded"] }), /does not send: order.exploded/);
  assert.match(why({ events: ["constructor"] }), /does not send/);
  assert.match(why({ scopes: ["products:read"], events: ["order.paid"], webhook_url: "https://app.example.com/h" }), /ask for orders:read/);
  assert.match(why({ events: ["order.paid"] }), /webhook_url is missing/);
  assert.match(why({ connect_url: "https://other.example.com/connect" }), /not on app.example.com/, "another host");
  assert.match(why({ connect_url: "http://app.example.com/connect" }), /connect_url/);
  assert.match(why({ open_url: "javascript:alert(1)" }), /open_url/);
  assert.match(why({ links: [{ place: "product", label: "x", url: "https://app.example.com/" }] }), /ask for products:read/);
  assert.match(why({ links: [{ place: "checkout", label: "x", url: "https://app.example.com/" }] }), /A link of the app/);
  assert.match(why({ developer: { name: "X" } }), /no way to reach/);
  assert.match(why({ developer: { name: "X", support: "help?cc=x@example.com" } }), /no way to reach/);
  assert.match(why({ developer: { name: "X", support: "https://example.com" }, scopes: ["buyers:read"] }), /privacy policy/);
  assert.equal(good({ developer: { name: "X", support: "https://example.com", website: "javascript:1" } }).developer.website, "");
  for (const bad of ["http://app.example.com/a", "https://127.0.0.1/a", "https://localhost/a", "https://shop.internal/a", "x"]) assert.ok(checkAppUrl(bad), bad);
  assert.equal(checkAppUrl("http://127.0.0.1:9922/a", true), null, "only a shop in development");
  assert.ok(checkAppUrl("http://192.168.1.2/a", true));
});

test("what a new version changes is said in words", () => {
  assert.deepEqual(manifestChanges(good(), good()), []);
  const more = manifestChanges(good(), good({ scopes: ["orders:read", "buyers:read"] }));
  assert.ok(more.length === 1 && more[0]!.startsWith("New: See the name"));
  assert.match(manifestChanges(good(), good({ about: "Else" }))[0]!, /asks for nothing more/);
});

test("fetching a manifest: no redirects, no large answers, not this shop", async () => {
  const get = (r: Response | (() => never), url = URL_) => fetchManifest(url, { fetchImpl: (async () => (typeof r === "function" ? r() : r)) as unknown as typeof fetch });
  const ok = await get(Response.json(raw()));
  assert.ok(ok.ok && ok.hash.length === 64);
  assert.match(JSON.stringify(await get(new Response(null, { status: 302, headers: { location: "https://x.example" } }))), /sends you on/);
  assert.match(JSON.stringify(await get(new Response("x".repeat(70_000)))), /does not answer with an app/);
  assert.match(JSON.stringify(await get(new Response("<html>"))), /does not answer with an app/);
  assert.match(JSON.stringify(await get(() => { throw new Error("no"); })), /could not be reached/);
  assert.match(JSON.stringify(await get(Response.json(raw()), `${SHOP_URL}/x.json`)), /this shop/);
});

test("the app gets a token with what was approved, works while the API is off, and its webhook is its own", async () => {
  const { got, fetchImpl } = fake(), app = good({ events: ["order.paid"], webhook_url: "https://app.example.com/hook" });
  const made = await addApp(env, { url: URL_, app, by: "own" }, fetchImpl) as { id: string; error: string | null };
  assert.equal(made.error, null);
  const m = got[0]!.body;
  assert.deepEqual([got[0]!.url, m.type, m.shop, m.scopes, m.installation], [app.connectUrl, "app.connected", SHOP_URL, ["orders:read"], made.id]);
  assert.ok(await signed(m.secret, got[0]!.headers.get("bitpify-signature"), JSON.stringify(m)));
  assert.equal((await loadSettings(db)).api_enabled, 0);
  const me = await (await call("", m.token)).json() as any;
  assert.deepEqual([me.token.name, me.token.scopes, me.shop.url], ["Labels", ["orders:read"], SHOP_URL]);
  assert.equal((await call("/orders", m.token)).status, 200);
  assert.equal((await call("/products", m.token)).status, 403, "nothing beyond what was approved");
  assert.equal((await call("/orders", `bp_api_${"a".repeat(43)}`)).status, 404, "for others the API is still off");
  const mine = await createToken(db, { name: "Labels", scopes: ["orders:read"], days: 7, by: "own" });
  assert.ok(mine.ok, "a token of the owner's may have the same name");
  assert.equal((await call("/orders", mine.token)).status, 404);
  assert.deepEqual((await listTokens(db)).map((t) => t.id), [mine.id], "an app's token is not among the owner's");
  assert.equal(await revokeToken(db, (await one("SELECT id FROM api_tokens WHERE app_id IS NOT NULL")).id), null);
  const dump = JSON.stringify([(await db.prepare("SELECT * FROM apps").all()).results, (await db.prepare("SELECT * FROM api_tokens").all()).results, (await db.prepare("SELECT * FROM webhook_endpoints").all()).results]);
  assert.ok(!dump.includes(m.token) && !dump.includes(m.secret), "neither the token nor the secret is stored in the clear");
  assert.ok("refused" in await addApp(env, { url: URL_, app, by: "own" }, fetchImpl), "one of each");
  await db.prepare("UPDATE cms_admins SET role = 'staff' WHERE id = 'own'").run();
  assert.equal((await call("/orders", m.token)).status, 401, "the owner who let it in is no owner any more");
  await db.prepare("UPDATE cms_admins SET role = 'owner' WHERE id = 'own'").run();
});

test("an app that doesn't answer is not connected, and its token is dead", async () => {
  let up = false;
  const { got, fetchImpl } = fake(() => (up ? 200 : 500));
  const made = await addApp(env, { url: URL_, app: good(), by: "own" }, fetchImpl) as { id: string; error: string | null };
  assert.match(made.error!, /error \(500\)/);
  assert.equal((await getApp(db, made.id))!.status, "failed");
  assert.equal((await call("/orders", got[0]!.body.token)).status, 401);
  up = true;
  assert.equal(await connectApp(env, made.id, "own", null, fetchImpl), null);
  assert.equal((await getApp(db, made.id))!.status, "on");
  assert.equal((await call("/orders", got[1]!.body.token)).status, 200);
});

test("a new version counts only once the app took it; then the old rights end at once", async () => {
  let up = true;
  const { got, fetchImpl } = fake(() => (up ? 200 : 503)), t0 = Date.now() - 1000;
  const { id } = await addApp(env, { url: URL_, app: good({ scopes: ["orders:read", "products:read"] }), by: "own" }, fetchImpl, t0) as { id: string };
  up = false;
  assert.ok(await connectApp(env, id, "two", good({ scopes: ["orders:read", "buyers:read"] }), fetchImpl, t0 + 1));
  assert.deepEqual((await getApp(db, id))!.manifest.scopes, ["products:read", "orders:read"], "what is shown is what the token can do");
  assert.equal((await getApp(db, id))!.status, "on");
  up = true;
  assert.equal(await connectApp(env, id, "two", good({ scopes: ["orders:read"] }), fetchImpl, t0 + 2), null);
  assert.equal((await call("/products", got[0]!.body.token)).status, 401);
  assert.equal((await call("/products", got[2]!.body.token)).status, 403);
  assert.equal((await getApp(db, id))!.createdBy, "two");
  assert.ok(await connectApp(env, id, "two", good({ id: "other" }), fetchImpl), "another app can't take its place");
});

test("paused, removed", async () => {
  const { got, fetchImpl } = fake(), { id } = await addApp(env, { url: URL_, app: good({ scopes: ["products:read"], events: ["review.submitted"], webhook_url: "https://app.example.com/hook" }), by: "own" }, fetchImpl) as { id: string };
  const token = got[0]!.body.token;
  assert.equal(await pauseApp(db, id, true), true);
  const r = await call("/products", token);
  assert.deepEqual([r.status, (await r.json() as any).error], [403, "app_paused"]);
  await emitEvent(env, "review.submitted", { id: 1 });
  assert.equal((await one("SELECT COUNT(*) n FROM webhook_deliveries")).n, 0, "and it is told nothing");
  await pauseApp(db, id, false);
  assert.equal((await call("/products", token)).status, 200);
  await emitEvent(env, "review.submitted", { id: 2 });
  await deliverDueWebhooks(env, Date.now(), fetchImpl);
  assert.deepEqual([got[1]!.url, got[1]!.headers.get("bitpify-endpoint")], ["https://app.example.com/hook", id]);
  await removeApp(env, (await getApp(db, id))!, null, fetchImpl);
  assert.equal(got.at(-1)!.body.type, "app.removed");
  assert.ok(!("token" in got.at(-1)!.body) && !("secret" in got.at(-1)!.body));
  assert.equal((await call("/products", token)).status, 404);
  for (const t of ["apps", "api_tokens", "webhook_endpoints", "webhook_deliveries"]) assert.equal((await one(`SELECT COUNT(*) n FROM ${t}`)).n, 0, t);
  assert.ok((await one("SELECT COUNT(*) n FROM api_token_log")).n > 0, "what it did stays in the log");
});

test("a new version that can't be saved after the app took it: the wider token ends by itself, and the old one goes on", async () => {
  const { got, fetchImpl } = fake(), now = Date.now();
  const { id } = await addApp(env, { url: URL_, app: good({ scopes: ["orders:read"] }), by: "own" }, fetchImpl, now) as { id: string };
  await db.exec("CREATE TRIGGER no_save BEFORE UPDATE OF manifest ON apps BEGIN SELECT RAISE(ABORT, 'no'); END");
  try { await assert.rejects(connectApp(env, id, "own", good({ scopes: ["orders:read", "buyers:read"] }), fetchImpl, now)); } finally { await db.exec("DROP TRIGGER no_save"); }
  assert.deepEqual((await getApp(db, id))!.manifest.scopes, ["orders:read"]);
  const ends = async (n: number) => (await one("SELECT expires_at e FROM api_tokens WHERE token_hash = ?1", await sha256Hex(got[n]!.body.token))).e - now;
  assert.ok((await ends(1)) <= 2 * 60_000, "the one with more rights");
  assert.equal(await ends(0), APP_TOKEN_DAYS * DAY, "the one in use");
  assert.equal((await call("/orders", got[0]!.body.token)).status, 200);
});

test("the owner who let it in leaves: it stops, says so, and another owner connects it again; waiting events stay", async () => {
  const { got, fetchImpl } = fake(), { id } = await addApp(env, { url: URL_, app: good({ scopes: ["products:read"], events: ["review.submitted"], webhook_url: "https://app.example.com/hook" }), by: "two" }, fetchImpl, Date.now() - 61 * DAY) as { id: string };
  await emitEvent(env, "review.submitted", { id: 1 });
  await db.prepare("UPDATE cms_admins SET role = 'staff' WHERE id = 'two'").run();
  try {
    assert.equal((await getApp(db, id))!.ownerThere, false);
    assert.equal(await renewApps(env, Date.now(), fetchImpl), 0);
    assert.match((await getApp(db, id))!.lastError, /no owner any more/);
    assert.equal(got.length, 1, "no token that would not work is handed out");
    await emitEvent(env, "review.submitted", { id: 8 });
    assert.equal((await one("SELECT COUNT(*) n FROM webhook_deliveries")).n, 1, "and it is told nothing new");
    await deliverDueWebhooks(env, Date.now() + DAY / 2, fetchImpl);
    assert.equal(got.length, 1, "what waited goes on waiting");
    assert.equal(await connectApp(env, id, "own", null, fetchImpl), null);
    assert.equal((await call("/products", got[1]!.body.token)).status, 200);
    assert.deepEqual([(await getApp(db, id))!.createdBy, (await getApp(db, id))!.lastError], ["own", ""]);
    assert.equal((await one("SELECT COUNT(*) n FROM webhook_deliveries WHERE status = 'pending'")).n, 1);
  } finally { await db.prepare("UPDATE cms_admins SET role = 'owner' WHERE id = 'two'").run(); }
});

test("the token is renewed before it ends; while the app is down the old one goes on", async () => {
  let up = true;
  const { got, fetchImpl } = fake(() => (up ? 200 : 500)), t0 = Date.now() - 61 * DAY;
  const { id } = await addApp(env, { url: URL_, app: good(), by: "own" }, fetchImpl, t0) as { id: string };
  assert.equal(await renewApps(env, t0 + 59 * DAY, fetchImpl), 0);
  up = false;
  assert.equal(await renewApps(env, t0 + 60 * DAY, fetchImpl), 0);
  assert.equal(await renewApps(env, t0 + 60 * DAY + 5, fetchImpl), 0);
  assert.equal(got.length, 2, "once a day");
  assert.equal((await call("/orders", got[0]!.body.token)).status, 200);
  assert.match((await getApp(db, id))!.lastError, /500/);
  up = true;
  const now = t0 + 61 * DAY;
  assert.equal(await renewApps(env, now, fetchImpl), 1);
  assert.equal(got[2]!.body.type, "app.renewed");
  assert.ok(!("secret" in got[2]!.body));
  assert.equal((await getApp(db, id))!.lastError, "");
  assert.equal((await call("/orders", got[2]!.body.token)).status, 200);
  assert.equal((await call("/orders", got[0]!.body.token)).status, 200, "for a day both work");
  const ends = (await db.prepare("SELECT expires_at e FROM api_tokens WHERE revoked_at IS NULL ORDER BY e").all()).results.map((r: any) => r.e);
  assert.deepEqual(ends, [now + DAY, now + APP_TOKEN_DAYS * DAY]);
});

test("the example app: connected, told, and opened by a person; forgeries are refused", async () => {
  const toShop = (async (url: string, init: any) => shop.request(url, init, env)) as unknown as typeof fetch;
  const store = new Map<string, any>(), handle = createApp({ base: "https://app.example.com", store, fetchImpl: toShop });
  const toApp = (async (url: string, init: any) => handle(new Request(url, init))) as unknown as typeof fetch;
  const got = await fetchManifest(URL_, { fetchImpl: toApp });
  assert.ok(got.ok, got.ok ? "" : got.error);
  const made = await addApp(env, { url: URL_, app: got.app, by: "own" }, toApp) as { id: string; error: string | null };
  assert.equal(made.error, null);
  assert.equal(store.size, 1);
  const kept = store.get(made.id);

  for (const no of ["http://shop.example.com", "https://127.0.0.1", "https://[::1]", "https://10.0.0.1", "https://localhost", "https://db.internal", "https://intranet", "https://shop.example.com:8443", "https://a@shop.example.com", "x"]) assert.equal(isPublic(no), false, no);
  assert.equal(isPublic("https://shop.example.com"), true);
  const forged = (body: object, headers = {}) => handle(new Request("https://app.example.com/connect", { method: "POST", body: JSON.stringify(body), headers }));
  assert.equal((await forged({ type: "app.connected", installation: "x", shop: SHOP_URL, api: `${SHOP_URL}${API_BASE}`, token: `bp_api_${"a".repeat(43)}`, secret: "s" })).status, 400, "a token the shop doesn't know");
  assert.equal((await forged({ type: "app.connected", installation: "y", shop: "https://10.0.0.1", api: "https://10.0.0.1/x", token: "t", secret: "s" })).status, 400, "an address in its own network");
  assert.equal((await forged({ type: "app.removed", installation: made.id }, { "bitpify-signature": `t=${Math.floor(Date.now() / 1000)},v1=00` })).status, 401);
  assert.equal((await handle(new Request("https://app.example.com/events", { method: "POST", body: "{}", headers: { "bitpify-endpoint": made.id } }))).status, 401);

  const a = (await getApp(db, made.id))!, link = (await openLink(env, a, a.manifest.links[0]!.url, "order", "BP-1"))!;
  assert.equal(await opened(kept.secret, new URL(link).searchParams), true);
  assert.match(await (await handle(new Request(link))).text(), /You came from order BP-1/);
  assert.equal((await handle(new Request(link.replace("ref=BP-1", "ref=BP-2")))).status, 401);
  const old = (await openLink(env, a, a.manifest.openUrl, "", "", Date.now() - 6 * 60_000))!;
  assert.equal((await handle(new Request(old))).status, 401, "an old link");
  assert.ok(!link.includes(kept.secret) && !link.includes(kept.token));

  assert.deepEqual((await appLinks(db, "order")).map((l) => [l.label, l.index]), [["See the count", 0]]);
  assert.deepEqual(await appLinks(db, "product"), []);
  await pauseApp(db, made.id, true);
  assert.deepEqual(await appLinks(db, "order"), [], "a paused app has no links");
  await removeApp(env, a, null, toApp);
  assert.equal(store.size, 0, "and it forgets the shop when it is removed");
  assert.equal((await listApps(db)).length, 0);
});

test("who may open what", () => {
  assert.equal(required("/settings/apps"), "owner");
  assert.equal(required("/settings/apps/x/remove"), "owner");
  assert.equal(required("/apps/x/open"), "owner");
  assert.deepEqual(required("/apps/x/order/0/BP-1"), ["orders"]);
  assert.deepEqual(required("/apps/x/product/0/bar"), ["products"]);
  assert.equal(required("/apps/x/customer/0/bar"), "owner");
});

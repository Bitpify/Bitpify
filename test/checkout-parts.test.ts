// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The shop's own checkout blocks and rules: conditions, answers, what a program may send, and an app's words waiting for a yes. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { answersText, holds, leftOf, outcomeOf, partJson, partKey, partTexts, plainLabel, readAnswers, readPart, whenText, withWay, type CheckoutFacts, type Known, type Part, type PartIf } from "../src/core/checkoutParts.ts";
import { answerPending, countParts, factsOf, listParts, liveParts, movePart, programParts, replaceParts, savePart, setPartOn } from "../src/lib/checkoutParts.ts";
import { b64url } from "../src/core/seal.ts";
import { API_BASE, createToken } from "../src/lib/apiTokens.ts";
import { required } from "../src/lib/permissions.ts";
import { initPii } from "../src/lib/pii.ts";
import { loadSettings } from "../src/lib/settings.ts";
import adminApi from "../src/routes/adminApi.ts";

const facts = (x: Partial<CheckoutFacts> = {}): CheckoutFacts => ({
  country: "DE", postal: "10115", way: "ship", goodsCents: 5000, company: false, account: false,
  lines: [{ slug: "mug", quantity: 2, tags: ["fragile"], collections: ["kitchen"] }, { slug: "print", quantity: 1, tags: [], collections: ["art"] }], ...x,
});
const known: Known = { countries: new Set(["DE", "FR", "US"]), products: new Set(["mug", "print"]), collections: new Set(["kitchen"]), rates: new Set([1, 2, 3]) };
const part = (x: Partial<Part>): Part => ({ id: 1, appId: null, ext: null, kind: "text", content: {}, if: {}, position: 1, enabled: true, rev: 36, pending: null, ...x });

test("conditions: each that is set has to hold, and what is not known yet does not", () => {
  const yes = (x: PartIf, f = facts()) => assert.equal(holds(x, f), true, JSON.stringify(x)), no = (x: PartIf, f = facts()) => assert.equal(holds(x, f), false, JSON.stringify(x));
  yes({});
  yes({ countries: ["DE", "FR"] }); no({ countries: ["FR"] }); yes({ countries: ["FR"], except: true }); no({ countries: ["DE"], except: true });
  // No country yet: neither "in" nor "not in".
  no({ countries: ["DE"] }, facts({ country: null })); no({ countries: ["FR"], except: true }, facts({ country: null }));
  yes({ countries: ["DE"], postal: ["10"] }); no({ postal: ["20"] }); no({ postal: ["10"] }, facts({ postal: null })); yes({ postal: ["SW1A"] }, facts({ postal: "sw1a 1aa" }));
  yes({ products: ["mug"] }); no({ products: ["hat"] }); yes({ tags: ["fragile"] }); yes({ collections: ["art"] }); yes({ products: ["hat"], tags: ["fragile"] });
  no({ products: ["mug"], only: true }); yes({ products: ["mug"], collections: ["art"], only: true });
  // Units: of the items named, or of everything.
  yes({ minQty: 3 }); no({ products: ["mug"], minQty: 3 }); yes({ products: ["mug"], minQty: 2, maxQty: 2 }); no({ maxQty: 2 });
  yes({ min: 5000, max: 5000 }); no({ min: 5001 }); no({ max: 4999 });
  yes({ delivery: ["ship", "local"] }); no({ delivery: ["pickup"] }); no({ delivery: ["ship"] }, facts({ way: null }));
  yes({ company: "no", account: "no" }); no({ company: "yes" }); no({ account: "yes" });
});

test("a pickup, a locker and a download have no postal code", () => {
  const { way: _, ...f } = facts();
  assert.deepEqual((["ship", "local", "pickup", "locker", "digital", null] as const).map((w) => withWay(f, w).postal), ["10115", "10115", null, null, null, "10115"]);
});

test("hiding: by option and by way of delivery, only when the rule holds", () => {
  const rates = [{ id: 1, kind: "ship" as const }, { id: 2, kind: "ship" as const, local: [] }, { id: 3, kind: "pickup" as const }], ids = (parts: Part[]) => leftOf(parts, facts(), rates).map((r) => r.id);
  assert.deepEqual(ids([]), [1, 2, 3]);
  assert.deepEqual(ids([part({ kind: "hide", content: { rates: [1] } })]), [2, 3]);
  // The shop's own delivery is not "shipped".
  assert.deepEqual(ids([part({ kind: "hide", content: { ways: ["ship"] } })]), [2, 3]);
  assert.deepEqual(ids([part({ kind: "hide", content: { ways: ["local"] } }), part({ kind: "hide", content: { ways: ["pickup"] } })]), [1]);
  assert.deepEqual(ids([part({ kind: "hide", content: { rates: [1, 2, 3] }, if: { countries: ["US"] } })]), [1, 2, 3]);
});

test("the outcome: blocks for this order, and each reason once", () => {
  const got = outcomeOf([
    part({ id: 1 }), part({ id: 2, if: { countries: ["US"] } }), part({ id: 3, kind: "stop", content: { message: "Too many." }, if: { minQty: 3 } }), part({ id: 4, kind: "stop", content: { message: "Too many." }, if: { minQty: 2 } }),
    part({ id: 5, kind: "stop", content: { message: "Not there." }, if: { countries: ["US"] } }), part({ id: 6, kind: "hide", content: { ways: ["ship"] } }),
  ], facts());
  assert.deepEqual(got.blocks.map((b) => b.id), [1]);
  assert.deepEqual(got.stops, ["Too many."]);
});

test("answers: required ones, choices, dates, lengths, and nothing that was not asked", () => {
  const q = (id: number, content: Part["content"]) => part({ id, kind: "question", content }), blocks = [
    q(1, { label: "Gift message", input: "long" }), q(2, { label: "Size of the frame", input: "choice", choices: ["A3", "A2"], required: true }), q(3, { label: "Needed by", input: "date" }),
    part({ id: 4, kind: "tick", content: { label: "I agree to the [rules](/pages/rules)", required: true }, appId: "app1", ext: "rules" }), part({ id: 5, kind: "tick", content: { label: "Call me" } }), part({ id: 6, content: { text: "Hello" } }),
  ], k = (id: number) => `${id}-10`, good = { [k(1)]: " Happy\r\nbirthday\u0007 ", [k(2)]: "A2", [k(3)]: "2027-02-28", [k(4)]: true };
  assert.equal(partKey(blocks[0]!), k(1));
  const got = readAnswers(blocks, { ...good, [k(9)]: "not asked", [k(6)]: "a text has no answer" });
  assert.deepEqual(got, { ok: true, answers: [
    { label: "Gift message", value: "Happy\nbirthday" }, { label: "Size of the frame", value: "A2" }, { label: "Needed by", value: "2027-02-28" },
    { label: "I agree to the rules", value: "Yes", tick: true, app: "app1", ext: "rules" }, { label: "Call me", value: "No", tick: true },
  ] });
  assert.equal(answersText(got.ok ? got.answers.slice(0, 2) : []), "Gift message: Happy / birthday; Size of the frame: A2");
  for (const [raw, id] of [[{ ...good, [k(2)]: "" }, 2], [{ ...good, [k(2)]: "A1" }, 2], [{ ...good, [k(3)]: "2027-02-30" }, 3], [{ ...good, [k(4)]: "yes" }, 4], [{ ...good, [k(1)]: "x".repeat(1001) }, 1], [null, 2], [[], 2], [{ ...good, [k(1)]: { toString: 1 } , [k(2)]: 7 }, 2]] as const) {
    const r = readAnswers(blocks, raw);
    assert.equal(r.ok ? "" : r.key, k(id), JSON.stringify(raw));
  }
  // The page showed other words: nobody's yes is kept for a question they did not read.
  const old = readAnswers(blocks, { ...good, [k(4)]: undefined, "4-z": true });
  assert.ok(!old.ok && old.changed);
});

test("what a part may say", () => {
  const ok = (raw: object) => { const r = readPart(raw, known); assert.ok(r.ok, r.ok ? "" : `${r.field}: ${r.error}`); return r.part; };
  const no = (raw: unknown, field: string) => { const r = readPart(raw, known); assert.equal(r.ok ? "(fine)" : r.field, field, JSON.stringify(raw)); };
  assert.deepEqual(ok({ kind: "text", text: " Hello **you** " }), { kind: "text", content: { place: "top", text: "Hello **you**" }, if: {} });
  assert.deepEqual(ok({ kind: "tick", label: "I am 18\u202e", required: true, when: { countries: ["DE"], postal_codes: ["10 1"], tags: ["Wine"], signed_in: false } }), {
    kind: "tick", content: { place: "send", label: "I am 18", required: true }, if: { countries: ["DE"], postal: ["101"], tags: ["wine"], account: "no" },
  });
  no(null, ""); no({ kind: "script" }, "kind"); no({ kind: "text", text: "x", html: "<b>" }, "html"); no({ kind: "text", text: "" }, "text"); no({ kind: "text", text: "See ![x](https://spy.example.com/a.png)" }, "text"); no({ kind: "text", text: "x", place: "footer" }, "place");
  no({ kind: "question", label: "x", place: "summary" }, "place"); no({ kind: "question", label: "x", input: "file" }, "input"); no({ kind: "question", label: "x", input: "choice", choices: ["one"] }, "choices"); no({ kind: "question", label: "x", choices: ["a", "b"] }, "choices");
  no({ kind: "tick", label: "  " }, "label"); no({ kind: "tick", label: "x", required: "yes" }, "required");
  // A stop without a condition would close the shop.
  no({ kind: "stop", name: "x", message: "No." }, "when"); no({ kind: "stop", name: "x", when: { min_quantity: 3 } }, "message"); no({ kind: "stop", message: "No.", when: { min_quantity: 3 } }, "name");
  no({ kind: "hide", name: "x" }, "rates"); no({ kind: "hide", name: "x", rates: [9] }, "rates"); no({ kind: "hide", name: "x", ways: ["digital"] }, "ways"); no({ kind: "hide", name: "x", ways: ["ship"], when: { delivery: ["ship"] } }, "when.delivery");
  for (const [when, field] of [[{ colour: 1 }, "colour"], [{ countries: ["XX"] }, "countries"], [{ countries: "DE" }, "countries"], [{ countries: ["DE"], except_countries: ["FR"] }, "except_countries"], [{ postal_codes: ["10"] }, "postal_codes"], [{ products: ["hat"] }, "products"],
    [{ collections: ["hats"] }, "collections"], [{ only_these: true }, "only_these"], [{ min_quantity: 1.5 }, "min_quantity"], [{ min_quantity: NaN }, "min_quantity"], [{ min_quantity: 3, max_quantity: 2 }, "max_quantity"], [{ min_cents: -1 }, "min_cents"], [{ delivery: ["drone"] }, "delivery"], [{ company: "yes" }, "company"]] as const) {
    no({ kind: "text", text: "x", when }, `when.${field}`);
  }
  // Out as it came in.
  for (const raw of [
    { id: "a", kind: "question", place: "details", label: "Size", input: "choice", choices: ["A3", "A2"], required: true, when: { except_countries: ["US"], company: true } },
    { id: "b", kind: "hide", name: "No pickup", rates: [2], ways: ["pickup"], when: { min_quantity: 10, products: ["mug"], only_these: true } }, { id: "c", kind: "stop", name: "Max", message: "No.", when: { max_cents: 100, delivery: ["ship"], signed_in: false } },
  ]) { const { kind, content, if: x } = ok(raw); assert.deepEqual(partJson(part({ ext: raw.id, kind, content, if: x })), raw); }
});

test("words: labels without marks, what can be translated, and the conditions as a sentence", () => {
  assert.equal(plainLabel("I agree to the [**house** rules](/pages/rules)"), "I agree to the house rules");
  assert.deepEqual(partTexts(part({ kind: "question", content: { label: "Size", help: "Of the frame", choices: ["A3", "42"], name: "staff" } })).map((t) => t.text), ["Size", "Of the frame", "A3"]);
  assert.deepEqual(whenText({ countries: ["DE", "FR"], except: true, products: ["mug"], minQty: 3, min: 5000, delivery: ["pickup"], account: "no" }, { money: (c) => `€${c / 100}`, product: () => "Mug", collection: (h) => h }), [
    "the buyer is not in Germany or France", "the cart has Mug", "there are 3 or more of those", "the items come to €50 or more", "the delivery is pickup", "the buyer is not signed in",
  ]);
});

// ── With a database ─────────────────────────────────────────────────────
let mf: Miniflare, db: any, env: any;
const shop = new Hono<any>();
shop.use("*", async (c, next) => { c.set("settings", await loadSettings(c.env.DB)); await next(); });
shop.route(API_BASE, adminApi);
before(async () => {
  mf = newMiniflare({ modules: true, script: "export default {fetch(){return new Response()}}", d1Databases: ["DB"] });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await db.prepare("INSERT INTO cms_admins (id, email, password_hash, role, created_at) VALUES ('own', 'own@example.com', 'x', 'owner', 1)").run();
  await db.prepare("INSERT INTO cms_settings (key, value) VALUES ('api_enabled', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run();
  await db.prepare("INSERT INTO apps (id, handle, manifest_url, manifest, secret, status, created_by, created_at, updated_at, renew_at) VALUES ('app1', 'extras', 'https://app.example.com/a.json', ?1, 'x', 'on', 'own', 1, 1, 1)").bind(JSON.stringify({ name: "Extras", scopes: ["checkout:write"] })).run();
  const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
  await initPii({ PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdef", PII_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey))) } as any);
  env = { DB: db };
});
beforeEach(async () => { await db.prepare("DELETE FROM checkout_parts").run(); await db.prepare("UPDATE apps SET status = 'on', manifest = json_set(manifest, '$.scopes', json('[\"checkout:write\"]'))").run(); });
after(async () => { await mf.dispose(); });

const text = (t: string, when: PartIf = {}) => ({ kind: "text" as const, content: { place: "top" as const, text: t }, if: when });
const send = (app: string | null, ...l: { ext: string; part: ReturnType<typeof text> }[]) => db.batch(replaceParts(db, app, l));
const live = async () => (await liveParts(db)).map((p) => p.content.text);

test("the owner's own: saved, moved, turned off", async () => {
  const [a, b] = [(await savePart(db, null, text("one")))!, (await savePart(db, null, text("two")))!];
  assert.deepEqual(await live(), ["one", "two"]);
  await movePart(db, b, true, await listParts(db));
  assert.deepEqual(await live(), ["two", "one"]);
  await savePart(db, a, text("uno"));
  await setPartOn(db, b, false);
  assert.deepEqual(await live(), ["uno"]);
  // Damaged: left out, not shown to everyone.
  await db.prepare("UPDATE checkout_parts SET conditions = 'oops' WHERE id = ?1").bind(a).run();
  assert.deepEqual(await live(), []);
});

test("an app's words wait for a yes, the first time and each time they change", async () => {
  await send("app1", { ext: "hello", part: text("Hello") });
  assert.deepEqual(await live(), []);
  const now = async () => (await programParts(db, "app1"))[0]!, seen = async () => JSON.stringify((await now()).pending);
  assert.equal(await answerPending(db, await now(), true, JSON.stringify({ content: { text: "something else" } })), false, "only what was read");
  assert.equal(await answerPending(db, await now(), true, await seen()), true);
  assert.deepEqual(await live(), ["Hello"]);
  // The same again changes nothing; when it applies follows at once.
  const rev = (await now()).rev;
  await send("app1", { ext: "hello", part: text("Hello", { countries: ["DE"] }) });
  assert.deepEqual([await live(), (await now()).pending, (await now()).if, (await now()).rev], [["Hello"], null, { countries: ["DE"] }, rev]);
  // New words: the old ones go on until the yes. Back to the old: nothing waits.
  await send("app1", { ext: "hello", part: text("Pay here instead") });
  assert.deepEqual([await live(), (await now()).pending?.content.text], [["Hello"], "Pay here instead"]);
  await send("app1", { ext: "hello", part: text("Hello") });
  assert.equal((await now()).pending, null);
  // No to a change keeps what was there.
  await send("app1", { ext: "hello", part: text("Pay here instead") });
  await answerPending(db, await now(), false, await seen());
  assert.deepEqual([await live(), (await now()).pending], [["Hello"], null]);
  // No to something new: off, and the same words don't ask again.
  await send("app1", { ext: "hello", part: text("Hello") }, { ext: "b", part: text("Second") });
  const b = (await programParts(db, "app1")).find((p) => p.ext === "b")!;
  await answerPending(db, b, false, JSON.stringify(b.pending));
  await send("app1", { ext: "b", part: text("Second") });
  assert.deepEqual((await programParts(db, "app1")).map((p) => [p.ext, p.enabled, p.pending]), [["b", false, null]], "and what it no longer sends is gone");
});

test("an app's rule waits with when it applies", async () => {
  const stop = (n: number) => ({ ext: "max", part: { kind: "stop" as const, content: { name: "Max", message: "Too many." }, if: { minQty: n } } }), send = (n: number) => db.batch(replaceParts(db, "app1", [stop(n)]));
  const now = async () => (await programParts(db, "app1"))[0]!, on = async () => (await liveParts(db)).map((p) => p.if);
  await send(6);
  assert.deepEqual([await on(), (await now()).pending?.if], [[], { minQty: 6 }]);
  await answerPending(db, await now(), true, JSON.stringify((await now()).pending));
  assert.deepEqual(await on(), [{ minQty: 6 }]);
  // Aimed at every order now: the one approved goes on.
  await send(1);
  assert.deepEqual([await on(), (await now()).pending?.if], [[{ minQty: 6 }], { minQty: 1 }]);
  await answerPending(db, await now(), false, JSON.stringify((await now()).pending));
  assert.deepEqual([await on(), (await now()).pending], [[{ minQty: 6 }], null]);
  await send(4);
  await answerPending(db, await now(), true, JSON.stringify((await now()).pending));
  await send(4);
  assert.deepEqual([await on(), (await now()).pending], [[{ minQty: 4 }], null]);
});

test("a paused app, one without the right any more, and a removed one say nothing at checkout", async () => {
  await send("app1", { ext: "a", part: text("Hi") });
  const p = (await programParts(db, "app1"))[0]!;
  await answerPending(db, p, true, JSON.stringify(p.pending));
  assert.deepEqual(await live(), ["Hi"]);
  await db.prepare("UPDATE apps SET status = 'paused'").run();
  assert.deepEqual(await live(), []);
  await db.prepare("UPDATE apps SET status = 'on', manifest = json_set(manifest, '$.scopes', json('[\"orders:read\"]'))").run();
  assert.deepEqual(await live(), []);
  // The owner who let it in is gone: its tokens stopped, and so did this.
  await db.prepare("UPDATE apps SET manifest = json_set(manifest, '$.scopes', json('[\"checkout:write\"]'))").run();
  assert.deepEqual(await live(), ["Hi"]);
  await db.prepare("UPDATE cms_admins SET role = 'staff' WHERE id = 'own'").run();
  assert.deepEqual(await live(), []);
  await db.prepare("UPDATE cms_admins SET role = 'owner' WHERE id = 'own'").run();
  await db.prepare("INSERT INTO apps (id, handle, manifest_url, manifest, secret, status, created_by, created_at, updated_at, renew_at) VALUES ('app2', 'gone', 'https://app.example.com/b.json', '{}', 'x', 'on', 'own', 1, 1, 1)").run();
  await send("app2", { ext: "a", part: text("Bye") });
  await db.prepare("DELETE FROM apps WHERE id = 'app2'").run();
  assert.equal(await countParts(db), 1);
});

test("facts of a cart: units of all variants, tags, and the collections only when asked for", async () => {
  const p = (slug: string, tags: string[]) => ({ slug, tags }) as any;
  const f = await factsOf(db, [], { country: "Germany", postal: " 10115 ", goodsCents: 1, company: false, account: true, lines: [{ slug: "mug:red", quantity: 1 }, { slug: "mug:blue", quantity: 2 }], products: [p("mug", ["fragile"])] });
  assert.deepEqual(f, { country: "DE", postal: "10115", goodsCents: 1, company: false, account: true, lines: [{ slug: "mug", quantity: 3, tags: ["fragile"], collections: [] }] });
});

test("the admin API: a scope of its own, all parts at once, and only those of the caller", async () => {
  const mine = await createToken(db, { name: "Mine", scopes: ["checkout:write"], days: 30, by: "own" } as any), reader = await createToken(db, { name: "Reader", scopes: ["checkout:read"], days: 30, by: "own" } as any), other = await createToken(db, { name: "Other", scopes: ["orders:write"], days: 30, by: "own" } as any);
  assert.ok(mine.ok && reader.ok && other.ok);
  const call = async (token: string, method: string, body?: unknown) => { const r = await shop.request(`${API_BASE}/checkout`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, env); return { status: r.status, body: (await r.json()) as any }; };
  await savePart(db, null, text("The owner's own"));
  await send("app1", { ext: "a", part: text("The app's") });
  const parts = [{ id: "gift", kind: "question", label: "Gift message", input: "long" }, { id: "max", kind: "stop", name: "Max 5", message: "At most 5.", when: { min_quantity: 6 } }];
  assert.equal((await call(other.token, "GET")).status, 403);
  assert.equal((await call(reader.token, "PUT", { parts })).status, 403);
  const put = await call(mine.token, "PUT", { parts });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body.parts.map((p: any) => [p.id, p.kind, p.state, p.live]), [["gift", "question", "on", true], ["max", "stop", "on", true]]);
  assert.ok(put.body.delivery_options.every((o: any) => Number.isInteger(o.id) && o.way));
  assert.deepEqual((await call(reader.token, "GET")).body, put.body);
  for (const [bad, said] of [[{ parts: [{ kind: "text", text: "x" }] }, /parts\[0\]\.id/], [{ parts: [parts[0], parts[0]] }, /parts\[1\]\.id/], [{ parts: [{ ...parts[1], when: {} }] }, /parts\[0\]\.when/], [{ parts: Array(21).fill(parts[0]) }, /at most 20/], [{ part: [] }, /Unknown field/], [{ parts: [null] }, /parts\[0\]/]] as const) {
    const r = await call(mine.token, "PUT", bad);
    assert.equal(r.status, 400); assert.match(r.body.message, said);
  }
  assert.equal((await call(mine.token, "PUT", { parts: [] })).status, 200);
  assert.deepEqual((await listParts(db)).map((p) => p.ext), [null, "a"], "the owner's and the app's stay");
  const said = (await db.prepare("SELECT what FROM cms_activity WHERE what LIKE 'checkout:%' ORDER BY id").all()).results.map((r: any) => r.what);
  assert.deepEqual(said, ["checkout: gift, max", "checkout: all of its questions and rules removed"]);
});

test("the admin API for an app: its words wait, its kind stays, and it sees nobody else's", async () => {
  const t = await createToken(db, { name: "Extras", scopes: ["checkout:write"], days: 30, by: "own" } as any);
  assert.ok(t.ok);
  await db.prepare("UPDATE api_tokens SET app_id = 'app1' WHERE id = ?1").bind(t.id).run();
  const put = async (parts: unknown[]) => { const r = await shop.request(`${API_BASE}/checkout`, { method: "PUT", headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json" }, body: JSON.stringify({ parts }) }, env); return { status: r.status, body: (await r.json()) as any }; };
  await savePart(db, null, text("The owner's own"));
  let r = await put([{ id: "a", kind: "text", text: "Hello" }]);
  assert.deepEqual(r.body.parts.map((p: any) => [p.id, p.text, p.state, p.live]), [["a", "Hello", "waiting", false]]);
  const p = (await programParts(db, "app1"))[0]!;
  await answerPending(db, p, true, JSON.stringify(p.pending));
  r = await put([{ id: "a", kind: "text", text: "Hello again" }]);
  assert.deepEqual(r.body.parts.map((x: any) => [x.text, x.state, x.live]), [["Hello again", "waiting", true]]);
  assert.deepEqual(await live(), ["The owner's own", "Hello"]);
  r = await put([{ id: "a", kind: "tick", label: "Yes" }]);
  assert.equal(r.status, 400); assert.match(r.body.message, /another id/);
});

test("only an owner opens the page", () => {
  for (const p of ["/admin/settings/checkout-blocks", "/admin/settings/checkout-blocks/3/yes", "/admin/settings/checkout-blocks/text/translate"]) assert.equal(required(p), "owner", p);
});

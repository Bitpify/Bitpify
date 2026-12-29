// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Rules that run by themselves (core/rules.ts, lib/rules.ts, migrations/0096). */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { matches, parseRule, ruleText, withTags, type OrderFacts, type RuleDraft } from "../src/core/rules.ts";
import { b64url } from "../src/core/seal.ts";
import { createOrderId, ensureStockRows, reserveOrder } from "../src/core/stock.ts";
import { eidx, initPii, openNote, orderSealKeys, sealNote } from "../src/lib/pii.ts";
import { deleteRule, getRule, runRules, saveRule, setRuleOn, tryRule } from "../src/lib/rules.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { emitWebhook } from "../src/lib/webhooks.ts";
import { orderTagsOf } from "../src/lib/orderTags.ts";
import type { Env } from "../src/types.ts";
import { applyMigrations } from "./sql.ts";

const FACTS: OrderFacts = { totalCents: 10_000, country: "DE", products: new Set(["bar"]), company: false, delivery: "ship", codes: ["TEN"], buyer: { before: 2, orders: 3, spentCents: 30_000 } };
test("conditions: every one that is set has to hold", () => {
  const yes = [{}, { min: 10_000, max: 10_000 }, { countries: ["FR", "DE"] }, { products: ["x", "bar"] }, { buyer: "returning" }, { orders: 3 }, { spent: 30_000 }, { company: "no" }, { delivery: ["ship", "local"] }, { code: "ten" }, { min: 1, countries: ["DE"], orders: 1 }];
  const no = [{ min: 10_001 }, { max: 9_999 }, { countries: ["FR"] }, { products: ["x"] }, { buyer: "first" }, { orders: 4 }, { spent: 30_001 }, { company: "yes" }, { delivery: ["counter"] }, { code: "TWENTY" }, { min: 1, countries: ["FR"] }];
  for (const x of yes) assert.ok(matches(x as any, FACTS), JSON.stringify(x));
  for (const x of no) assert.ok(!matches(x as any, FACTS), JSON.stringify(x));
  const walkIn = { ...FACTS, buyer: null, country: null };
  assert.ok(matches({ min: 1 }, walkIn));
  for (const x of [{ buyer: "first" }, { orders: 1 }, { spent: 1 }, { countries: ["DE"] }]) assert.ok(!matches(x as any, walkIn), JSON.stringify(x));
});

test("tags are added once, and never past the room there is", () => {
  assert.equal(withTags("", ["vip"]), "vip");
  assert.equal(withTags("Collector, VIP", ["vip", "regular"]), "Collector, VIP, regular");
  assert.equal(withTags("vip", ["vip"]), null);
  assert.equal(withTags("x".repeat(198), ["vip"]), null);
});

const FORM = { name: "Large", event: "order.paid", stockAt: "", min: "", max: "", countries: [] as string[], products: [] as string[], buyer: "", orders: "", spent: "", company: "", delivery: [] as string[], code: "", owner: true, staff: [] as string[], note: "", orderTags: "", customerTags: "" };
const KNOWN = { money: (v: string) => (/^\d+$/.test(v) ? Number(v) * 100 : null), countries: new Set(["DE"]), products: new Set(["bar"]), staff: new Set(["a1"]) };
test("the form: what it takes, and what it says is wrong", () => {
  const ok = (over: object) => { const r = parseRule({ ...FORM, ...over }, KNOWN); assert.ok(r.ok, JSON.stringify(r)); return r.rule; };
  assert.deepEqual(ok({ min: "500", countries: ["DE", "XX"], products: ["bar", "gone"], staff: ["a1", "nobody"], note: " Look ", orderTags: "Large, GIFT", code: "ten" }),
    { name: "Large", event: "order.paid", stockAt: null, if: { products: ["bar"], min: 50_000, countries: ["DE"], code: "TEN" }, then: { orderTags: ["large", "gift"], owner: true, staff: ["a1"], note: "Look" } });
  // Fields of the other kind of rule are left out.
  assert.deepEqual(ok({ event: "stock.low", stockAt: "5", min: "500", orderTags: "x" }), { name: "Large", event: "stock.low", stockAt: 5, if: {}, then: { owner: true } });
  assert.deepEqual(ok({ owner: false, customerTags: "vip", note: "never sent" }).then, { customerTags: ["vip"] });
  for (const [over, why] of [[{ name: " " }, "name"], [{ event: "constructor" }, "starts"], [{ event: "stock.low" }, "how many"], [{ min: "x" }, "smallest"], [{ min: "5", max: "4" }, "above"], [{ orders: "0" }, "whole number"], [{ code: "a b" }, "code"], [{ owner: false }, "at least one"], [{ owner: false, event: "stock.low", stockAt: "0", orderTags: "x" }, "who gets"]] as const) {
    const r = parseRule({ ...FORM, ...over }, KNOWN);
    assert.ok(!r.ok && r.error.includes(why), `${JSON.stringify(over)} ${JSON.stringify(r)}`);
  }
  const say = { money: (n: number) => `€${n / 100}`, product: (s: string) => s.toUpperCase(), staff: (id: string) => (id === "a1" ? "Ann" : null) };
  assert.deepEqual(ruleText({ event: "stock.low", stockAt: 5, if: { products: ["bar"] }, then: { owner: true, staff: ["a1", "gone"] } }, say), { when: "An item falls to 5 or fewer", conditions: ["it is BAR"], actions: ["email the shop’s alert addresses and Ann"] });
});

const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = { PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop", PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }) };
const BAR = "silver-bar-1oz";
let mf: Miniflare, db: any, sent: { to: string; subject: string; text: string; html: string }[] = [], broken = false;
const env = () => ({ DB: db, PUBLIC_URL: "https://shop.example.com", ...SEAL }) as unknown as Env;
const run = (t = Date.now()) => runRules(env(), DEFAULT_SETTINGS, t, (async (_: any, m: any) => { if (broken) return { ok: false, error: "resend 500" }; sent.push(m); return { ok: true }; }) as any);
const rule = async (over: Partial<RuleDraft>) => (await saveRule(db, null, { name: "Rule", event: "order.paid", if: {}, then: { owner: true }, stockAt: null, ...over }, "Ann"))!;
async function paid(email: string | null = "kit@example.com", quantity = 1) {
  const o = await reserveOrder(db, { id: createOrderId(), lines: [{ slug: BAR, quantity }], buyerName: "Kit Example", buyerEmail: email ?? "", buyerCountry: "Germany", seal: orderSealKeys(), ...(email ? {} : { channel: "pos" }) } as never);
  await db.prepare("INSERT OR IGNORE INTO cms_order_meta (order_id, source, paid_at, updated_at) VALUES (?1, 'web', ?2, ?2)").bind(o.id, Date.now()).run();
  await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(o.id).run();
  await emitWebhook(env() as never, "order.paid", o.id);
  return o.id;
}
const waiting = async () => (await db.prepare("SELECT COUNT(*) AS n FROM rule_events").first()).n;
const events = async (id: string) => (await db.prepare("SELECT message FROM cms_order_events WHERE order_id = ?1").bind(id).all()).results.map((r: any) => r.message);
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "rules" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db); await seedCatalog(db); await ensureStockRows(db); await initPii(SEAL as never);
  await db.prepare("INSERT INTO cms_admins (id, email, name, password_hash, role, created_at) VALUES ('o1', 'owner@example.com', 'Owner', 'x', 'owner', 0), ('a1', 'ann@example.com', 'Ann', 'x', 'staff', 0)").run();
});
beforeEach(async () => {
  sent = []; broken = false;
  for (const t of ["rule_events", "auto_rules", "order_tags", "cms_customer_notes", "cms_order_events", "order_stock", "order_lines", "cms_order_meta", "orders"]) await db.prepare(`DELETE FROM ${t}`).run();
  await db.prepare("UPDATE stock SET qty = 100").run();
  await db.prepare("DELETE FROM rule_events").run();
});
after(() => mf.dispose());

test("a paid order: checked, tagged and emailed once, without the buyer in the email", async () => {
  const r = await rule({ name: "Large <b>", if: { min: 10_000, countries: ["DE"] }, then: { owner: true, staff: ["a1", "gone"], note: "Pack well", orderTags: ["large"], customerTags: ["regular"] } });
  await rule({ name: "Elsewhere", if: { countries: ["FR"] } });
  const small = await paid(), big = await paid("kit@example.com", 3), also = await paid("lea@example.com", 2);
  assert.equal(await waiting(), 6);
  await Promise.all([run(), run()]);
  assert.equal(await waiting(), 0);
  assert.deepEqual(sent.map((m) => m.to).sort(), ["ann@example.com", "owner@example.com"], "one email each, for both orders");
  assert.ok(sent[0].text.includes(big) && sent[0].text.includes(also) && !sent[0].text.includes(small) && sent[0].text.includes("Pack well") && sent[0].text.includes(`https://shop.example.com/admin/orders/${big}`));
  assert.ok(!/Kit|kit@|lea@/.test(JSON.stringify(sent)) && sent[0].html.includes("Large &lt;b&gt;"));
  assert.deepEqual([await orderTagsOf(db, big), await orderTagsOf(db, small)], [["large"], []]);
  const note = await openNote(await db.prepare("SELECT * FROM cms_customer_notes WHERE email = ?1").bind(await eidx("kit@example.com")).first());
  assert.equal(note!.tags, "regular");
  assert.equal((await db.prepare("SELECT tags FROM cms_customer_notes LIMIT 1").first()).tags, "", "sealed");
  assert.match((await events(big)).join(), /Rule “Large <b>”: order tagged large; customer tagged regular; emailed 2 people/);
  assert.deepEqual([(await getRule(db, r))!.runs, (await getRule(db, r))!.lastError], [2, ""]);
  assert.deepEqual(await run(), { done: 0, emails: 0, failed: 0 });
});

test("first order, returning, how many and how much: by the buyer's paid orders", async () => {
  await rule({ name: "First", if: { buyer: "first" }, then: { orderTags: ["first"] } });
  await rule({ name: "Second", if: { orders: 2, spent: 11_800 }, then: { orderTags: ["second"], customerTags: ["regular"] } });
  await db.prepare("INSERT INTO cms_customer_notes (email, note, tags, updated_at, pii) VALUES (?1, '', '', 0, ?2)").bind(await eidx("kit@example.com"), await sealNote(await eidx("kit@example.com"), "Likes silver", "Collector")).run();
  const one = await paid(); await run();
  const two = await paid(); await run();
  const till = await paid(null); await run();
  assert.deepEqual([await orderTagsOf(db, one), await orderTagsOf(db, two), await orderTagsOf(db, till)], [["first"], ["second"], []]);
  const note = await openNote(await db.prepare("SELECT * FROM cms_customer_notes").first());
  assert.deepEqual([note!.note, note!.tags], ["Likes silver", "Collector, regular"]);
  const tried = await tryRule(db, { if: { buyer: "returning" } });
  assert.deepEqual([tried.looked, tried.hits.length], [3, 2], "as things are now");
});

test("an item runs low: once per fall, whichever way, and not when it was filled up meanwhile", async () => {
  await rule({ name: "Low", event: "stock.low", stockAt: 5 });
  await rule({ name: "Rounds only", event: "stock.low", stockAt: 5, if: { products: ["silver-round"] }, then: { staff: ["a1"] } });
  const set = (slug: string, n: number) => db.prepare("UPDATE stock SET qty = ?2 WHERE slug = ?1").bind(slug, n).run();
  await set(BAR, 6); assert.equal(await waiting(), 0);
  await set(BAR, 5); await set(BAR, 4); await set("silver-round", 0);
  await run();
  assert.deepEqual(sent.map((m) => m.to).sort(), ["ann@example.com", "owner@example.com"]);
  const own = sent.find((m) => m.to === "owner@example.com")!, ann = sent.find((m) => m.to === "ann@example.com")!;
  assert.ok(/4 left/.test(own.text) && /sold out/.test(own.text) && own.subject.endsWith("Low (2)") && !/4 left/.test(ann.text));
  sent = [];
  await set(BAR, 3); assert.equal(await waiting(), 0, "still low: no second email");
  await set(BAR, 50); await set(BAR, 2); await set(BAR, 60);
  await run();
  assert.equal(sent.length, 0, "filled up before the rule looked");
  await set(BAR, 1); await run();
  assert.equal(sent.length, 1);
});

test("an email that fails is tried three times and the rule says so; tags are not doubled", async () => {
  const r = await rule({ then: { owner: true, orderTags: ["x"] } }), id = await paid(), t = Date.now();
  broken = true;
  await run(t); assert.equal(await waiting(), 1);
  assert.match((await getRule(db, r))!.lastError, /500/);
  await run(t + 60_000); assert.equal((await db.prepare("SELECT attempts FROM rule_events").first()).attempts, 1, "not before the lease ends");
  await run(t + 400_000); await run(t + 800_000);
  assert.equal(await waiting(), 0);
  assert.deepEqual((await events(id)).filter((m: string) => m.startsWith("Rule")), ["Rule “Rule”: order tagged x"]);
  broken = false;
  await paid(); await run();
  assert.equal((await getRule(db, r))!.lastError, "");
});

test("one of two people gets no email: the timeline says who was emailed once, when it is through", async () => {
  const r = await rule({ then: { owner: true, staff: ["a1"], orderTags: ["x"] } }), id = await paid(), t = Date.now();
  let down = true;
  const half = async (_e: unknown, m: { to: string }) => (down && m.to === "ann@example.com" ? { ok: false, error: "resend 500" } : { ok: true });
  const go = (at: number) => runRules(env(), DEFAULT_SETTINGS, at, half as never);
  const said = async () => (await events(id)).filter((m: string) => m.startsWith("Rule"));
  await go(t);
  assert.deepEqual(await said(), ["Rule “Rule”: order tagged x"]);
  down = false; await go(t + 400_000);
  assert.deepEqual((await said()).sort(), ["Rule “Rule”: emailed 2 people", "Rule “Rule”: order tagged x"]);
  assert.equal((await getRule(db, r))!.lastError, "");
});

test("off, deleted or damaged: nothing happens; an order never fails because of a rule", async () => {
  const r = await rule({ then: { orderTags: ["x"] } }), a = await paid();
  await setRuleOn(db, r, false); await run();
  const b = await paid(); await run();
  await setRuleOn(db, r, true);
  await db.prepare("UPDATE auto_rules SET conditions = 'nope' WHERE id = ?1").bind(r).run();
  const c = await paid(); await run();
  assert.deepEqual([await orderTagsOf(db, a), await orderTagsOf(db, b), await orderTagsOf(db, c)], [[], [], []]);
  await paid(); await deleteRule(db, r);
  assert.deepEqual([await waiting(), await getRule(db, r)], [0, null]);
  await emitWebhook({ DB: { prepare() { throw new Error("down"); } } } as never, "order.paid", a);
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Company accounts (lib/companies.ts): who joins, who may do what, and what an order for a company records. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { seedCatalog } from "../src/core/catalog.ts";
import { placeOrder } from "../src/core/placeOrder.ts";
import { b64url } from "../src/core/seal.ts";
import { ensureStockRows } from "../src/core/stock.ts";
import {
  acceptInvite, addressesOf, cancelInvite, companyOrders, declineInvite, deleteCompany, deleteCompanyAddress, getCompany, inviteToCompany, invitesFor, invitesOf,
  listCompanies, MAX_PEOPLE, membershipOf, membersOf, pruneInvites, removeMember, saveCompany, saveCompanyAddress, setRole,
} from "../src/lib/companies.ts";
import { getOrder } from "../src/lib/orders.ts";
import { eidx, initPii, sealCustomer } from "../src/lib/pii.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import { runSubscriptions } from "../src/lib/subscriptions.ts";
import { applyMigrations } from "./sql.ts";

const SLUG = "silver-bar-1oz";
const PAIR = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
const JWK = await webcrypto.subtle.exportKey("jwk", PAIR.privateKey);
const SEAL = {
  PII_SEAL_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", PAIR.publicKey))), PII_INDEX_KEY: "test-index-key-0123456789abcdefghijklmnop",
  PII_SEAL_PRIVATE_KEY: JSON.stringify({ kty: "OKP", crv: "X25519", x: JWK.x, d: JWK.d }),
};
let mf: Miniflare;
let db: any;
const ACME = { name: "Acme Example GmbH", vatId: "DE123456789", phone: "", note: "good payer", billingEmail: "" };
const PLACE = { label: "Warehouse", name: "Dock 4", phone: "+4930000000", country: "Germany", city: "Berlin", address: "1 Example Street", postal_code: "10115" };

const person = async (id: string) => {
  const email = `${id}@example.com`, key = await eidx(email);
  await db.prepare("INSERT OR IGNORE INTO cms_customers(id, email, password_hash, email_verified_at, created_at, updated_at, pii) VALUES (?1, ?2, 'x', 1, 0, 0, ?3)")
    .bind(id, key, await sealCustomer(id, { email, first_name: id, last_name: "", phone: "" })).run();
  return { id, email, email_key: key };
};
const join = async (company: string, id: string, role: "buyer" | "manager" = "buyer") => {
  const p = await person(id);
  assert.equal(await inviteToCompany(db, company, p.email, role), "ok");
  assert.equal(await acceptInvite(db, p, (await invitesFor(db, p.email_key))[0].id), "ok");
  return p;
};

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "companies" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  await seedCatalog(db);
  await ensureStockRows(db);
  await initPii(SEAL as never);
});
after(() => mf.dispose());
beforeEach(async () => {
  await db.prepare("UPDATE orders SET company_id = NULL").run();
  await db.prepare("DELETE FROM companies").run();
  await db.prepare("UPDATE stock SET qty = 100 WHERE slug = ?1").bind(SLUG).run();
});

test("what names someone is stored sealed", async () => {
  const id = await saveCompany(db, null, ACME);
  await inviteToCompany(db, id, "new.person@example.com", "buyer");
  await saveCompanyAddress(db, id, null, PLACE, false);
  const raw = JSON.stringify([
    ...(await db.prepare("SELECT * FROM companies").all()).results, ...(await db.prepare("SELECT * FROM company_invites").all()).results, ...(await db.prepare("SELECT * FROM company_addresses").all()).results,
  ]);
  for (const s of ["Acme", "DE123456789", "good payer", "new.person", "Berlin", "Dock", "Warehouse"]) assert.ok(!raw.includes(s), s);
  assert.deepEqual({ ...(await getCompany(db, id))!, id: 0, created_at: 0, updated_at: 0 }, { ...ACME, id: 0, catalogId: null, termsDays: null, creditLimitCents: null, termsPause: true, created_at: 0, updated_at: 0 });
});

test("someone joins only by accepting their own open invitation", async () => {
  const id = await saveCompany(db, null, ACME), ann = await person("ann"), eve = await person("eve");
  assert.equal(await inviteToCompany(db, id, ann.email, "manager"), "ok");
  const [inv] = await invitesFor(db, ann.email_key);
  assert.deepEqual([inv.companyName, inv.role, inv.email], [ACME.name, "manager", ann.email]);
  assert.equal(await membershipOf(db, ann.id), null, "an invitation alone changes nothing");
  assert.equal(await acceptInvite(db, eve, inv.id), "gone", "someone else's");
  await db.prepare("UPDATE cms_customers SET email_verified_at = NULL WHERE id = 'ann'").run();
  assert.notEqual(await acceptInvite(db, ann, inv.id), "ok", "not before the email is confirmed");
  assert.equal(await membershipOf(db, ann.id), null);
  await db.prepare("UPDATE cms_customers SET email_verified_at = 1 WHERE id = 'ann'").run();
  assert.equal(await acceptInvite(db, { id: eve.id }, inv.id), "gone");
  assert.equal(await acceptInvite(db, ann, inv.id), "ok");
  assert.deepEqual([(await membershipOf(db, ann.id))!.role, (await membershipOf(db, ann.id))!.company.name], ["manager", ACME.name]);
  assert.equal((await invitesOf(db, id)).length, 0, "used up");
  assert.equal(await inviteToCompany(db, id, ann.email, "buyer"), "member");
});

test("an invitation can be sent again, cancelled, declined, and ends by itself", async () => {
  const id = await saveCompany(db, null, ACME), bob = await person("bob");
  await inviteToCompany(db, id, bob.email, "buyer");
  await inviteToCompany(db, id, bob.email, "manager");
  const list = await invitesOf(db, id);
  assert.deepEqual([list.length, list[0].role], [1, "manager"], "sent again: the same one, with the new role");
  await cancelInvite(db, "co_other", list[0].id);
  assert.equal((await invitesOf(db, id)).length, 1, "another company can't cancel it");
  await cancelInvite(db, id, list[0].id);
  assert.equal(await acceptInvite(db, bob, list[0].id), "gone");
  await inviteToCompany(db, id, bob.email, "buyer");
  await declineInvite(db, "someone-else", (await invitesOf(db, id))[0].id);
  assert.equal((await invitesOf(db, id)).length, 1);
  await declineInvite(db, bob.email_key, (await invitesOf(db, id))[0].id);
  assert.equal((await invitesOf(db, id)).length, 0);
  await inviteToCompany(db, id, bob.email, "buyer");
  const old = (await invitesOf(db, id))[0].id;
  await db.prepare("UPDATE company_invites SET expires_at = ?1").bind(Date.now() - 1).run();
  assert.equal(await acceptInvite(db, bob, old), "gone", "expired");
  assert.equal(await pruneInvites({ DB: db } as never, Date.now()), 1);
});

test("one company per person, and a manager can't tell that someone buys for another", async () => {
  const a = await saveCompany(db, null, ACME), b = await saveCompany(db, null, { ...ACME, name: "Beta Example" });
  const cat = await join(a, "cat");
  assert.equal(await inviteToCompany(db, b, cat.email, "buyer"), "ok");
  const inv = (await invitesFor(db, cat.email_key))[0];
  assert.equal(await acceptInvite(db, cat, inv.id), "elsewhere");
  assert.equal((await membershipOf(db, cat.id))!.company.id, a);
  assert.ok(await removeMember(db, a, cat.id, true), "the only person may leave");
  assert.equal(await acceptInvite(db, cat, inv.id), "ok", "the invitation was kept");
});

test("a company never holds more people than its limit, invitations included", async () => {
  const id = await saveCompany(db, null, ACME);
  await db.batch(Array.from({ length: MAX_PEOPLE - 1 }, (_, i) => db.prepare("INSERT INTO company_invites (id, company_id, email_idx, pii, created_at, expires_at) VALUES (?1, ?2, ?1, 'x', 0, ?3)").bind(`i${i}`, id, Date.now() + 1e6)));
  assert.equal(await inviteToCompany(db, id, "last@example.com", "buyer"), "ok");
  assert.equal(await inviteToCompany(db, id, "toomany@example.com", "buyer"), "full");
  assert.equal(await inviteToCompany(db, id, "last@example.com", "manager"), "ok", "again is not one more");
});

test("the last manager can't leave or step down while others remain; staff can do both", async () => {
  const id = await saveCompany(db, null, ACME), boss = await join(id, "boss", "manager"), dan = await join(id, "dan");
  assert.equal(await setRole(db, id, boss.id, "buyer", true), false);
  assert.equal(await removeMember(db, id, boss.id, true), false);
  assert.equal(await removeMember(db, "co_other", dan.id, false), false, "only its own people");
  assert.ok(await setRole(db, id, dan.id, "manager", true));
  assert.ok(await setRole(db, id, boss.id, "buyer", true));
  assert.deepEqual((await membersOf(db, id)).map((m) => [m.email, m.role]), [[boss.email, "buyer"], [dan.email, "manager"]]);
  assert.ok(await setRole(db, id, dan.id, "buyer"), "staff");
  assert.ok(await removeMember(db, id, boss.id, true), "a buyer may always go");
});

test("addresses: the first is the default, another can take over, and only its own company reaches them", async () => {
  const id = await saveCompany(db, null, ACME), other = await saveCompany(db, null, { ...ACME, name: "Other" });
  await saveCompanyAddress(db, id, null, PLACE, false);
  await saveCompanyAddress(db, id, null, { ...PLACE, label: "Office" }, true);
  let list = await addressesOf(db, id);
  assert.deepEqual(list.map((a) => [a.label, a.is_default]), [["Office", 1], ["Warehouse", 0]]);
  assert.equal(await saveCompanyAddress(db, other, list[0].id, { ...PLACE, label: "Taken" }, true), false);
  await deleteCompanyAddress(db, other, list[0].id);
  list = await addressesOf(db, id);
  assert.deepEqual(list.map((a) => a.label), ["Office", "Warehouse"]);
  assert.ok(await saveCompanyAddress(db, id, list[1].id, { ...PLACE, city: "Hamburg" }, false));
  assert.deepEqual((await addressesOf(db, id)).map((a) => [a.city, a.is_default]), [["Berlin", 1], ["Hamburg", 0]]);
});

async function order(company: { id: string; name: string; vatId: string } | null, verified = true, business: object | null = null, plan?: number) {
  const cu = await person("ann");
  const res = await placeOrder({
    request: new Request("http://shop.test/api/orders", {
      method: "POST", headers: { Origin: "http://shop.test", "Content-Type": "application/json" },
      body: JSON.stringify({
        lines: [{ slug: SLUG, qty: 1, ...(plan ? { plan } : {}) }], acks: { payInvoicedAmount: true, readPayPage: true }, turnstileToken: "", website: "", ...(business ? { business } : {}),
        buyer: { name: "Ann", email: `typed${Math.random().toString(36).slice(2)}@example.com`, country: "Portugal", address: "1 Example Street", city: "Lisbon", postalCode: "1100-001", phone: "+351000000" },
      }),
    }),
    env: { DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" } as never,
    skipTurnstile: true, fetchImpl: (async () => new Response("missing", { status: 404 })) as typeof fetch, autoInvoice: false, ipLimitPerHour: 1000, customer: { id: cu.id, verified }, company,
  });
  assert.equal(res.status, 201, await res.clone().text());
  return (await getOrder(db, ((await res.json()) as any).orderId))!;
}

test("an order for a company carries its own name and number, whatever was typed", async () => {
  const id = await saveCompany(db, null, ACME), co = { id, name: ACME.name, vatId: ACME.vatId };
  const o = await order(co, true, { company: "Somebody Else Ltd", vatId: "FR00000000000" });
  assert.deepEqual([o.company_id, o.buyer_company, o.buyer_vat_id, o.customer_id], [id, ACME.name, ACME.vatId, "ann"]);
  assert.deepEqual((await companyOrders(db, id, 10)).map((x) => x.id), [o.id]);
  assert.deepEqual((await listCompanies(db)).map((x) => [x.name, x.people, x.orders, x.paidCents]), [[ACME.name, 0, 1, 0]]);
  const plain = await order(null);
  assert.deepEqual([plain.company_id, plain.buyer_company], [null, null]);
  assert.equal((await order(co, false)).company_id, null, "an unconfirmed email buys for itself");
});

test("deleting a company keeps its orders and its people's accounts", async () => {
  const id = await saveCompany(db, null, ACME), ann = await join(id, "ann");
  const o = await order({ id, name: ACME.name, vatId: "" });
  await deleteCompany(db, id);
  const after = (await getOrder(db, o.id))!;
  assert.deepEqual([after.company_id, after.buyer_company], [null, ACME.name]);
  assert.equal(await membershipOf(db, ann.id), null);
  assert.ok(await db.prepare("SELECT 1 FROM cms_customers WHERE id = ?1").bind(ann.id).first());
  for (const t of ["company_members", "company_invites", "company_addresses"]) assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()).n, 0, t);
});

test("a renewal is for the company as it is now, and only while the subscriber belongs to it", async () => {
  const id = await saveCompany(db, null, ACME), ann = await join(id, "ann");
  await db.prepare("DELETE FROM subscriptions").run();
  const plan = (await db.prepare("INSERT INTO subscription_plans (product_slug, interval, interval_count, discount_pct, created_at) VALUES (?1, 'month', 1, 0, 0) RETURNING id").bind(SLUG).first()).id;
  const first = await order({ id, name: ACME.name, vatId: ACME.vatId }, true, null, plan);
  const sub = await db.prepare("SELECT id FROM subscriptions WHERE origin_order_id = ?1").bind(first.id).first();
  const renew = async () => {
    const last = (await db.prepare("SELECT last_order_id AS id FROM subscriptions WHERE id = ?1").bind(sub.id).first()).id;
    await db.prepare("UPDATE orders SET status = 'paid' WHERE id = ?1").bind(last).run();
    await db.prepare("UPDATE subscriptions SET status = 'active', next_at = 1 WHERE id = ?1").bind(sub.id).run();
    await runSubscriptions({ DB: db, ...SEAL, PUBLIC_URL: "https://shop.example.com", ORDER_LINK_SECRET: "test_order_link_secret_0123456789abcdef" } as never, DEFAULT_SETTINGS);
    const row = await db.prepare("SELECT last_order_id AS id, pause_reason FROM subscriptions WHERE id = ?1").bind(sub.id).first();
    assert.notEqual(row.id, last, row.pause_reason);
    return (await getOrder(db, row.id))!;
  };
  await saveCompany(db, id, { ...ACME, name: "Acme Renamed GmbH", vatId: "DE999999999" });
  const now = await renew();
  assert.deepEqual([now.company_id, now.buyer_company, now.buyer_vat_id, now.customer_id], [id, "Acme Renamed GmbH", "DE999999999", ann.id]);
  await removeMember(db, id, ann.id);
  const later = await renew();
  assert.deepEqual([later.company_id, later.buyer_company, later.buyer_vat_id], [null, null, null]);
});

test("deleting an account ends its membership", async () => {
  const id = await saveCompany(db, null, ACME), zoe = await join(id, "zoe");
  await db.prepare("DELETE FROM cms_customers WHERE id = ?1").bind(zoe.id).run();
  assert.equal((await membersOf(db, id)).length, 0);
});

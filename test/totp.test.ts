// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import {
  base32, beginTotp, confirmTotp, groupSecret, hasTotp, hotp, issueRecoveryCodes, matchTotp, newRecoveryCodes, normalizeRecovery, otpauthUri,
  pendingTotpSecret, recoveryLeft, removeTotp, unbase32, useRecoveryCode, verifyTotpLogin,
} from "../src/lib/totp.ts";
import { qrMatrix, qrSvg } from "../src/lib/qr.ts";
import { allowed, required } from "../src/lib/permissions.ts";

const PEPPER = "unit-test-pepper-0123456789abcdef0123456789abcdef";
// RFC 6238 appendix B, SHA-1: the key is the ASCII string 12345678901234567890.
const RFC = base32(new TextEncoder().encode("12345678901234567890"));

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
let hasCustomers = false;
before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "totp-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
  hasCustomers = true;
  await db.prepare("INSERT INTO cms_customers(id, email, password_hash, created_at, updated_at) VALUES ('c1','c1-idx','x',0,0)").run();
  await db.prepare("INSERT INTO cms_admins(id, email, name, password_hash, role, permissions, created_at) VALUES ('a1','a1@example.com','A','x','owner','',0)").run();
});
after(async () => { await mf.dispose(); });

test("base32 round-trips and ignores spaces and case", () => {
  assert.equal(RFC, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(new TextDecoder().decode(unbase32(groupSecret(RFC).toLowerCase())), "12345678901234567890");
});

test("codes match the RFC 6238 test vectors", async () => {
  for (const [t, code] of [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"]] as const) {
    assert.equal(await hotp(RFC, Math.floor(t / 30)), code, `t=${t}`);
  }
});

test("a code is accepted one step either side, never twice", async () => {
  const at = 1111111109 * 1000, step = Math.floor(at / 30000);
  assert.equal(await matchTotp(RFC, "081804", 0, at), step);
  assert.equal(await matchTotp(RFC, "081 804", 0, at), step, "spaces are ignored");
  assert.equal(await matchTotp(RFC, await hotp(RFC, step - 1), 0, at), step - 1, "one step late");
  assert.equal(await matchTotp(RFC, await hotp(RFC, step + 1), 0, at), step + 1, "one step early");
  assert.equal(await matchTotp(RFC, await hotp(RFC, step + 2), 0, at), null, "two steps away");
  assert.equal(await matchTotp(RFC, "081804", step, at), null, "already used");
  assert.equal(await matchTotp(RFC, "12345", 0, at), null);
  assert.equal(await matchTotp(RFC, "abcdef", 0, at), null);
});

test("the otpauth link carries issuer, label and the secret", () => {
  const u = new URL(otpauthUri("ABCDEFGHIJKLMNOP", "Example Mint", "owner@example.com"));
  assert.equal(u.protocol, "otpauth:");
  assert.equal(u.host, "totp");
  assert.equal(decodeURIComponent(u.pathname), "/Example Mint:owner@example.com");
  assert.equal(u.searchParams.get("secret"), "ABCDEFGHIJKLMNOP");
  assert.equal(u.searchParams.get("issuer"), "Example Mint");
});

test("enrolment: unconfirmed until a right code, secret sealed, one use per step", async () => {
  assert.equal(await hasTotp(db, "a1"), false);
  const secret = await beginTotp(db, PEPPER, "a1");
  const stored = (await db.prepare("SELECT secret FROM cms_admin_totp WHERE owner_id = 'a1'").first<{ secret: string }>())!.secret;
  assert.ok(!stored.includes(secret), "the secret is not stored in the clear");
  assert.equal(await pendingTotpSecret(db, PEPPER, "a1"), secret);
  assert.equal(await confirmTotp(db, PEPPER, "a1", "000000"), false, "a wrong code does not confirm");
  assert.equal(await hasTotp(db, "a1"), false);
  const step = Math.floor(Date.now() / 30000);
  assert.equal(await confirmTotp(db, PEPPER, "a1", await hotp(secret, step)), true);
  assert.equal(await hasTotp(db, "a1"), true);
  assert.equal(await pendingTotpSecret(db, PEPPER, "a1"), null, "no longer pending");
  assert.equal(await verifyTotpLogin(db, PEPPER, "a1", await hotp(secret, step)), false, "the code that confirmed it is spent");
  assert.equal(await verifyTotpLogin(db, PEPPER, "a1", await hotp(secret, step + 1)), true, "the next step works");
  assert.equal(await verifyTotpLogin(db, PEPPER, "a1", await hotp(secret, step + 1)), false, "and only once");
  assert.equal(await verifyTotpLogin(db, PEPPER + "x", "a1", await hotp(secret, step + 1)), false, "another pepper can not open it");
});

test("recovery codes: ten, hashed, each works once, new set replaces the old", async () => {
  const codes = await issueRecoveryCodes(db, "a1");
  assert.equal(codes.length, 10);
  assert.ok(codes.every((c) => /^[a-z2-7]{5}-[a-z2-7]{5}$/.test(c)) && new Set(codes).size === 10);
  const hashes = (await db.prepare("SELECT code_hash FROM cms_admin_recovery WHERE owner_id = 'a1'").all<{ code_hash: string }>()).results.map((x) => x.code_hash).join();
  assert.ok(codes.every((c) => !hashes.includes(normalizeRecovery(c))), "stored hashed");
  assert.equal(await recoveryLeft(db, "a1"), 10);
  assert.equal(await useRecoveryCode(db, "a1", codes[0].toUpperCase().replace("-", " ")), true, "case, dash and spaces do not matter");
  assert.equal(await useRecoveryCode(db, "a1", codes[0]), false, "once only");
  assert.equal(await recoveryLeft(db, "a1"), 9);
  assert.equal(await useRecoveryCode(db, "a2", codes[1]), false, "tied to its owner");
  assert.equal(await useRecoveryCode(db, "a1", "short"), false);
  const fresh = await issueRecoveryCodes(db, "a1");
  assert.equal(await useRecoveryCode(db, "a1", codes[1]), false, "old codes stop working");
  assert.equal(await useRecoveryCode(db, "a1", fresh[0]), true);
  assert.equal(newRecoveryCodes().length, 10);
});

test("shoppers have their own tables: nothing crosses between staff and shoppers", async () => {
  assert.ok(hasCustomers);
  const secret = await beginTotp(db, PEPPER, "c1", "customer");
  const step = Math.floor(Date.now() / 30000);
  assert.equal(await confirmTotp(db, PEPPER, "c1", await hotp(secret, step), "customer"), true);
  assert.equal(await hasTotp(db, "c1", "customer"), true);
  assert.equal(await hasTotp(db, "c1"), false, "not a staff member");
  assert.equal(await verifyTotpLogin(db, PEPPER, "c1", await hotp(secret, step + 1)), false, "the staff check does not see it");
  const codes = await issueRecoveryCodes(db, "c1", "customer");
  assert.equal(await useRecoveryCode(db, "c1", codes[0]), false, "a shopper code is not a staff code");
  assert.equal(await useRecoveryCode(db, "c1", codes[0], "customer"), true);
  assert.equal(await recoveryLeft(db, "c1", "customer"), 9);
  await removeTotp(db, "c1", "customer");
  assert.equal(await hasTotp(db, "c1", "customer"), false);
  assert.equal(await recoveryLeft(db, "c1", "customer"), 0);
});

test("turning it off removes the secret and the codes", async () => {
  await removeTotp(db, "a1");
  assert.equal(await hasTotp(db, "a1"), false);
  assert.equal(await recoveryLeft(db, "a1"), 0);
});

test("QR codes have the right size for their length", () => {
  assert.equal(qrMatrix("hi").length, 21);
  assert.equal(qrMatrix("x".repeat(100)).length, 41);
  assert.throws(() => qrMatrix("x".repeat(300)));
  const svg = qrSvg("otpauth://totp/x?secret=ABCD");
  assert.ok(svg.startsWith("<svg") && svg.includes('role="img"') && !svg.includes("<script"));
});

test("every staff member can manage their own authenticator; unknown paths stay owner-only", () => {
  assert.equal(required("/settings/totp/setup"), null);
  assert.equal(allowed({ role: "staff", permissions: "" }, "/settings/totp/disable"), true);
  assert.equal(required("/settings/totp-other"), "owner");
});

test("money and irreversible actions are the owner's, whatever area a staff member has", () => {
  const staff = { role: "staff" as const, permissions: "orders,customers,products,export" };
  for (const p of ["/orders/EXM-20261121-2a2b2c2d/refund", "/orders/EXM-20261121-2a2b2c2d/mark-paid", "/orders/EXM-20261121-2a2b2c2d/erase", "/orders/EXM-20261121-2a2b2c2d/refunds/7/release", "/customers/delete"]) {
    assert.equal(required(p), "owner", p);
    assert.equal(allowed(staff, p), false, p);
  }
  assert.equal(allowed(staff, "/orders/EXM-20261121-2a2b2c2d"), true, "viewing an order is still theirs");
  assert.equal(allowed(staff, "/customers"), true);
});

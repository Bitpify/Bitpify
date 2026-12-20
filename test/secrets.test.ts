// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Miniflare } from "miniflare";
import { newMiniflare } from "./miniflare.ts";
import { applyMigrations } from "./sql.ts";
import { checkSecret, forgetSecrets, openSecret, savedSecrets, sealSecret, SECRET_FIELDS, withSecrets } from "../src/lib/secrets.ts";
import { allowed, required } from "../src/lib/permissions.ts";

const PEPPER = "unit-test-pepper-0123456789abcdef0123456789abcdef";
let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;

before(async () => {
  mf = newMiniflare({ modules: true, script: `export default { async fetch() { return new Response("ok"); } }`, d1Databases: { DB: "secrets-unit" }, d1Persist: false });
  db = await mf.getD1Database("DB");
  await applyMigrations(db);
});
after(async () => { await mf.dispose(); });

test("a sealed value opens only with the same pepper and the same name", async () => {
  const sealed = await sealSecret(PEPPER, "RESEND_API_KEY", "re_abcdefghijkl");
  assert.ok(!sealed.includes("re_abcdefghijkl"));
  assert.equal(await openSecret(PEPPER, "RESEND_API_KEY", sealed), "re_abcdefghijkl");
  assert.equal(await openSecret(PEPPER + "x", "RESEND_API_KEY", sealed), null, "another pepper");
  assert.equal(await openSecret(PEPPER, "NP_API_KEY", sealed), null, "a row moved under another name");
  const [iv, ct] = sealed.split(".");
  // Change the last tag byte for certain: the second-to-last character carries its top 6 bits (unpadded base64url).
  // Writing "AA" over the end left it unchanged whenever that byte was already 0 (about 1 run in 256).
  const flipped = ct.at(-2) === "A" ? "B" : "A";
  assert.equal(await openSecret(PEPPER, "RESEND_API_KEY", `${iv}.${ct.slice(0, -2)}${flipped}${ct.at(-1)}`), null, "tampered");
  assert.equal(await openSecret(PEPPER, "RESEND_API_KEY", "garbage"), null);
});

test("each seal uses a fresh IV", async () => {
  assert.notEqual(await sealSecret(PEPPER, "NP_API_KEY", "abcdefghijklmnop"), await sealSecret(PEPPER, "NP_API_KEY", "abcdefghijklmnop"));
});

test("only the listed integration names can be stored", async () => {
  for (const n of ["BTCPAY_API_KEY", "BTCPAY_WEBHOOK_SECRET", "PASSWORD_PEPPER", "PII_SEAL_PRIVATE_KEY", "TURNSTILE_SECRET_KEY", "ORDER_LINK_SECRET", "ADMIN_SETUP_TOKEN", "CF_ACCESS_AUD", "DB"]) {
    assert.equal(SECRET_FIELDS.has(n), false, n);
    assert.equal(await checkSecret(n, "whatever12345"), "Unknown setting.");
  }
});

test("values are validated per key", async () => {
  const good: Record<string, string> = {
    RESEND_API_KEY: "re_AbCdEf123456_xyz",
    NTFY_TOPIC_URL: "https://ntfy.example.com/my-long-random-topic",
    NTFY_TOKEN: "tk_abcdefghijk1234",
    TELEGRAM_BOT_TOKEN: "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0",
    TELEGRAM_CHAT_ID: "-1001234567890",
    NP_API_KEY: "0123456789abcdef0123456789abcdef",
  };
  for (const [n, v] of Object.entries(good)) assert.equal(await checkSecret(n, v), null, n);
  assert.equal(await checkSecret("TELEGRAM_CHAT_ID", "@mychannel"), null);
  const bad: [string, string][] = [
    ["RESEND_API_KEY", "sk_live_nope12345"], ["RESEND_API_KEY", "re_ has space"], ["RESEND_API_KEY", " re_abcdefghijk"],
    ["NTFY_TOPIC_URL", "http://ntfy.example.com/t"], ["NTFY_TOPIC_URL", "https://127.0.0.1/t"], ["NTFY_TOPIC_URL", "https://localhost/t"],
    ["NTFY_TOPIC_URL", "https://user:pw@ntfy.example.com/t"], ["NTFY_TOPIC_URL", "https://intranet.internal/t"], ["NTFY_TOPIC_URL", "not a url"],
    ["TELEGRAM_BOT_TOKEN", "abc"], ["TELEGRAM_CHAT_ID", "hello"], ["NP_API_KEY", "short"], ["NP_API_KEY", "a".repeat(400)],
  ];
  for (const [n, v] of bad) assert.notEqual(await checkSecret(n, v), null, `${n}=${v}`);
});

test("the published example key is refused, and the error never echoes the value", async () => {
  // .dev.vars.example's NP_API_KEY is a published placeholder.
  const { readFileSync } = await import("node:fs");
  const m = readFileSync(".dev.vars.example", "utf8").match(/^NP_API_KEY=(.*)$/m);
  assert.ok(m, "example has NP_API_KEY");
  const v = m![1].replace(/^["']|["']$/g, "");
  const msg = await checkSecret("NP_API_KEY", v);
  if (/^[A-Za-z0-9]{16,100}$/.test(v)) assert.match(String(msg), /example value/);
  assert.ok(!String(msg).includes(v));
});

test("saved values load, win over the Worker variable, and are skipped when unreadable", async () => {
  forgetSecrets();
  const env = { DB: db, PASSWORD_PEPPER: PEPPER, RESEND_API_KEY: "re_fromworkerconfig" } as never as Parameters<typeof withSecrets>[0] & { RESEND_API_KEY: string };
  assert.equal((await withSecrets(env)).RESEND_API_KEY, "re_fromworkerconfig");
  await db.prepare("INSERT INTO integration_secrets(name, value, updated_at) VALUES (?, ?, 1)").bind("RESEND_API_KEY", await sealSecret(PEPPER, "RESEND_API_KEY", "re_savedinsettings")).run();
  await db.prepare("INSERT INTO integration_secrets(name, value, updated_at) VALUES (?, ?, 1)").bind("NP_API_KEY", await sealSecret(PEPPER + "old", "NP_API_KEY", "0123456789abcdef0123")).run();
  await db.prepare("INSERT INTO integration_secrets(name, value, updated_at) VALUES (?, ?, 1)").bind("BTCPAY_API_KEY", await sealSecret(PEPPER, "BTCPAY_API_KEY", "should-not-load")).run();
  await db.prepare("INSERT INTO integration_secrets(name, value, updated_at) VALUES (?, ?, 1)").bind("PASSWORD_PEPPER", await sealSecret(PEPPER, "PASSWORD_PEPPER", "never-loaded")).run();
  forgetSecrets();
  const merged = await withSecrets(env);
  assert.equal(merged.RESEND_API_KEY, "re_savedinsettings");
  const saved = await savedSecrets(env);
  assert.deepEqual(Object.keys(saved).sort(), ["BTCPAY_API_KEY", "RESEND_API_KEY"], "wrong-pepper rows are ignored; the BTCPay connection rows load (saved by its own form)");
  assert.equal((merged as Record<string, unknown>).BTCPAY_API_KEY, "should-not-load");
  assert.equal((merged as Record<string, unknown>).PASSWORD_PEPPER, PEPPER, "no other name can be overlaid, even if a row is planted");
  forgetSecrets();
  assert.deepEqual(await savedSecrets({ DB: db } as never), {}, "without a pepper nothing is opened");
  forgetSecrets();
});

test("the generic key form still refuses the payment connection and everything outside its list", async () => {
  for (const name of ["BTCPAY_API_KEY", "BTCPAY_URL", "BTCPAY_WEBHOOK_SECRET", "PASSWORD_PEPPER", "PII_SEAL_PRIVATE_KEY", "TURNSTILE_SECRET_KEY"]) {
    assert.equal(await checkSecret(name, "x".repeat(30)), "Unknown setting.", name);
  }
});

test("only the owner can reach the key forms", () => {
  assert.equal(required("/settings/integrations/email"), "owner");
  const every = { role: "staff" as const, permissions: "settings,orders,products,customers,export,discounts,content,theme,shipping,analytics,newsletter" };
  assert.equal(allowed(every, "/settings/integrations/email"), false);
  assert.equal(allowed({ role: "owner", permissions: "" }, "/settings/integrations/email"), true);
});

test("a saved BTCPay value that cannot be opened disconnects payments instead of falling back to the Worker config", async () => {
  forgetSecrets();
  await db.prepare("DELETE FROM integration_secrets").run();
  await db.prepare("INSERT INTO integration_secrets(name, value, updated_at) VALUES (?, ?, 1)").bind("BTCPAY_URL", await sealSecret(PEPPER + "rotated", "BTCPAY_URL", "https://pay.example.com")).run();
  const env = { DB: db, PASSWORD_PEPPER: PEPPER, BTCPAY_URL: "https://worker-config.example.com", BTCPAY_API_KEY: "workerkey" } as never as Parameters<typeof withSecrets>[0] & Record<string, string>;
  const merged = await withSecrets(env);
  assert.equal(merged.BTCPAY_URL, "", "the saved row is unreadable: no fallback to the Worker's URL");
  forgetSecrets();
});

test("a database error reads as 'BTCPay not connected', never as the Worker config", async () => {
  forgetSecrets();
  const broken = { prepare: () => ({ all: async () => { throw new Error("D1_ERROR: network connection lost"); } }) };
  const env = { DB: broken, PASSWORD_PEPPER: PEPPER, BTCPAY_URL: "https://worker-config.example.com", BTCPAY_STORE_ID: "s", BTCPAY_API_KEY: "k", BTCPAY_WEBHOOK_SECRET: "w" } as never as Parameters<typeof withSecrets>[0] & Record<string, string>;
  const merged = await withSecrets(env);
  for (const n of ["BTCPAY_URL", "BTCPAY_STORE_ID", "BTCPAY_API_KEY", "BTCPAY_WEBHOOK_SECRET"]) assert.equal(merged[n], "", n);
  forgetSecrets();
  const noTable = { prepare: () => ({ all: async () => { throw new Error("D1_ERROR: no such table: integration_secrets"); } }) };
  assert.equal((await withSecrets({ ...env, DB: noTable } as never) as Record<string, string>).BTCPAY_URL, "https://worker-config.example.com", "before the migration the Worker config is used");
  forgetSecrets();
});

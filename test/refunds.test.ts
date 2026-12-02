// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRefund, refundable, refundAmountString } from "../src/core/refunds.ts";
import { createRefund } from "../src/lib/btcpay.ts";

test("what is left to refund never goes below zero", () => {
  assert.equal(refundable(10_000, 2_500), 7_500);
  assert.equal(refundable(10_000, 12_000), 0);
});

test("checkRefund accepts up to what is left and refuses the rest", () => {
  assert.deepEqual(checkRefund(7_500, 10_000, 2_500), { ok: true, cents: 7_500 });
  for (const bad of [null, 0, -5, 1.5, NaN]) assert.equal(checkRefund(bad as number | null, 10_000, 0).ok, false, String(bad));
  const over = checkRefund(7_501, 10_000, 2_500);
  assert.equal(over.ok, false);
  const full = checkRefund(100, 10_000, 10_000);
  assert.equal(full.ok === false && /in full/.test(full.error), true);
});

test("amounts are sent as exact decimal strings", () => {
  assert.equal(refundAmountString(1250), "12.50");
  assert.equal(refundAmountString(5), "0.05");
  assert.equal(refundAmountString(100_000), "1000.00");
});

const AUTH = { BTCPAY_URL: "https://pay.example.com", BTCPAY_STORE_ID: "store1", BTCPAY_API_KEY: "k", BTCPAY_PAYMENT_METHODS: "BTC-CHAIN" } as any;

test("createRefund posts a custom-amount refund to the invoice and returns the claim link", async () => {
  let seen: { url: string; body: any } | null = null;
  const f = (async (url: any, init: any) => { seen = { url: String(url), body: JSON.parse(init.body) }; return new Response(JSON.stringify({ id: "PP1", viewLink: "https://pay.example.com/pull-payments/PP1" }), { status: 200 }); }) as typeof fetch;
  const r = await createRefund(AUTH, "INV 1", { amount: "12.50", currency: "EUR", name: "Refund X", description: "d" }, f);
  assert.deepEqual(r, { id: "PP1", viewLink: "https://pay.example.com/pull-payments/PP1" });
  assert.equal(seen!.url, "https://pay.example.com/api/v1/stores/store1/invoices/INV%201/refund");
  assert.equal(seen!.body.refundVariant, "Custom");
  assert.equal(seen!.body.customAmount, "12.50");
  assert.equal(seen!.body.customCurrency, "EUR");
  assert.equal(seen!.body.payoutMethodId, "BTC-CHAIN");
});

test("createRefund fails loudly on a refusal or an answer without a pull payment", async () => {
  await assert.rejects(createRefund(AUTH, "I", { amount: "1.00", currency: "EUR", name: "n", description: "d" }, (async () => new Response("nope", { status: 403 })) as typeof fetch), /403/);
  await assert.rejects(createRefund(AUTH, "I", { amount: "1.00", currency: "EUR", name: "n", description: "d" }, (async () => new Response("{}", { status: 200 })) as typeof fetch), /no pull payment/);
});

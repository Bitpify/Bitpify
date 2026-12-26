// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { holdsPermission, isPaymentAppId, PAYMENT_APPS, paymentAppById, paymentAppOf } from "../src/core/paymentApps.ts";
import { connectionChecks, testConnection } from "../src/lib/btcpayConnect.ts";
import { createInvoice } from "../src/lib/btcpay.ts";
import { issueRefund } from "../src/lib/refunds.ts";
import { refundIssue } from "../src/lib/issues.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";
import type { Env, OrderView } from "../src/types.ts";

const ID = "8fYMy3S2qEMYvL5vK3A9bd5jBQKjSTYxXKYCrXZBEvq1";
const OTK = `otk_${"aB3-_".repeat(8)}`;
const wh = "https://shop.example.com/api/cms/btcpay/webhook";
const J = (o: unknown, status = 200) => () => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const respond = (routes: Record<string, () => Response>) => (async (input: any) => {
  const f = routes[new URL(String(input)).pathname];
  return f ? f() : new Response("{}", { status: 404 });
}) as unknown as typeof fetch;

test("both apps are listed, Bitpify Payments first, and neither is a fallback for the other", () => {
  assert.deepEqual(PAYMENT_APPS.map((a) => a.id), ["opentill", "btcpay"]);
  assert.ok(isPaymentAppId("opentill") && isPaymentAppId("btcpay"));
  assert.equal(isPaymentAppId("stripe"), false);
  assert.equal(isPaymentAppId(undefined), false);
  assert.equal(paymentAppById("opentill").refunds, false, "Bitpify Payments is watch-only");
  assert.equal(paymentAppById("btcpay").refunds, true);
});

test("the saved choice wins; without one the API key says which app it is", () => {
  assert.equal(paymentAppOf("opentill", "x".repeat(30)).id, "opentill");
  assert.equal(paymentAppOf("btcpay", OTK).id, "btcpay");
  assert.equal(paymentAppOf("", OTK).id, "opentill");
  assert.equal(paymentAppOf(undefined, "x".repeat(40)).id, "btcpay");
  assert.equal(paymentAppOf("", "").id, "btcpay", "an existing shop with nothing saved keeps behaving as before");
  assert.equal(paymentAppOf("junk", OTK).id, "opentill", "an unknown saved value is ignored");
});

test("key shapes: a Bitpify Payments key may contain _ and -, a BTCPay key may not", () => {
  const ot = connectionChecks("opentill");
  const bp = connectionChecks("btcpay");
  assert.equal(ot.BTCPAY_API_KEY(OTK), null);
  assert.ok(ot.BTCPAY_API_KEY("a".repeat(40)), "no otk_ prefix");
  assert.ok(ot.BTCPAY_API_KEY("otk_short"));
  assert.ok(ot.BTCPAY_API_KEY(`${OTK} x`), "no spaces");
  assert.ok(bp.BTCPAY_API_KEY(OTK), "BTCPay keys are letters and digits only");
  assert.equal(bp.BTCPAY_API_KEY("a".repeat(40)), null);
  assert.equal(ot.BTCPAY_STORE_ID("store-01_abc"), null);
  assert.ok(ot.BTCPAY_STORE_ID("short"));
  assert.ok(bp.BTCPAY_STORE_ID("store-01_abc"), "BTCPay store ids are letters and digits");
  assert.equal(ot.BTCPAY_WEBHOOK_SECRET(`whsec_${"a1".repeat(32)}`), null);
});

test("a permission that includes another counts for it, in this store only", () => {
  assert.equal(holdsPermission(["btcpay.store.canmodifyinvoices"], "btcpay.store.cancreateinvoice", ID), true);
  assert.equal(holdsPermission([`btcpay.store.canmodifyinvoices:${ID}`], "btcpay.store.canviewinvoices", ID), true);
  assert.equal(holdsPermission(["btcpay.store.canmodifyinvoices:OTHERSTORE"], "btcpay.store.canviewinvoices", ID), false, "another store's scope grants nothing");
  assert.equal(holdsPermission(["btcpay.store.canviewinvoices"], "btcpay.store.cancreateinvoice", ID), false, "view does not include create");
  assert.equal(holdsPermission(["btcpay.store.cancreateinvoice"], "btcpay.store.canmodifyinvoices", ID), false, "create does not include modify");
  assert.equal(holdsPermission(["unrestricted"], "btcpay.store.canviewinvoices", ID), false, "as before, unrestricted is not accepted as a stand-in");
  assert.equal(holdsPermission([], "btcpay.store.canviewinvoices", ID), false);
});

const ot = { url: "https://till.example.com", storeId: "store-01_abc", apiKey: OTK };
const GOOD = ["btcpay.store.cancreateinvoice", "btcpay.store.canviewinvoices", "btcpay.store.canmodifyinvoices"];
const routes = (extra: Record<string, () => Response> = {}) => ({
  "/api/v1/api-keys/current": J({ permissions: GOOD }),
  "/api/v1/stores/store-01_abc": J({ id: "store-01_abc" }),
  "/api/v1/stores/store-01_abc/webhooks": J([{ enabled: true, url: wh }]),
  ...extra,
});

test("Bitpify Payments connection test: passes, names Bitpify Payments, and says whether the shop is a return address", async () => {
  const shop = "https://shop.example.com";
  let r = await testConnection(ot, { webhookUrl: wh, app: "opentill", shopOrigin: shop, fetchImpl: respond(routes({ "/api/v1/stores/store-01_abc/checkout-redirects": J({ origins: [shop], max: 10 }) })) });
  assert.equal(r.ok, true);
  assert.match(r.notes.join(" "), /Bitpify Payments has a webhook pointing at this shop/);
  assert.match(r.notes.join(" "), /This shop is on the Bitpify Payments list of return addresses/);

  r = await testConnection(ot, { webhookUrl: wh, app: "opentill", shopOrigin: shop, fetchImpl: respond(routes({ "/api/v1/stores/store-01_abc/checkout-redirects": J({ origins: ["https://other.example.com"], max: 10 }) })) });
  assert.equal(r.ok, true, "a missing return address is a note, not a failure: the shop still sells");
  assert.match(r.notes.join(" "), /not on the Bitpify Payments list of return addresses yet\. Add https:\/\/shop\.example\.com in the Bitpify Payments dashboard/);

  r = await testConnection(ot, { webhookUrl: wh, app: "opentill", shopOrigin: shop, fetchImpl: respond(routes({ "/api/v1/stores/store-01_abc/checkout-redirects": J({ code: "missing-permission" }, 403) })) });
  assert.equal(r.ok, true);
  assert.match(r.notes.join(" "), /Could not read the Bitpify Payments list of return addresses.*Add https:\/\/shop\.example\.com/);
});

test("the return-address check is Bitpify Payments only, and BTCPay's wording is unchanged", async () => {
  let asked = false;
  const spy = respond(routes({ "/api/v1/stores/store-01_abc/checkout-redirects": () => { asked = true; return new Response("{}"); } }));
  const r = await testConnection({ ...ot, storeId: "store-01_abc" }, { webhookUrl: wh, fetchImpl: spy, shopOrigin: "https://shop.example.com" });
  assert.equal(r.ok, true);
  assert.equal(asked, false);
  assert.match(r.notes.join(" "), /BTCPay has a webhook pointing at this shop/);
});

test("Bitpify Payments: a key with only 'modify invoices' passes, a key that cannot create is told what is missing", async () => {
  let r = await testConnection(ot, { webhookUrl: wh, app: "opentill", fetchImpl: respond(routes({ "/api/v1/api-keys/current": J({ permissions: ["btcpay.store.canmodifyinvoices"] }) })) });
  assert.equal(r.ok, true);
  r = await testConnection(ot, { webhookUrl: wh, app: "opentill", fetchImpl: respond(routes({ "/api/v1/api-keys/current": J({ permissions: ["btcpay.store.canviewinvoices"] }) })) });
  assert.equal(r.ok, false);
  assert.match(r.problems.join(" "), /missing: btcpay\.store\.cancreateinvoice, btcpay\.store\.canmodifyinvoices/);
  r = await testConnection(ot, { webhookUrl: wh, app: "opentill", fetchImpl: respond({ "/api/v1/api-keys/current": () => new Response("x", { status: 500 }) }) });
  assert.match(r.problems.join(" "), /Is this a Bitpify Payments address\?/);
});

const create = (fetchImpl: typeof fetch) => createInvoice(
  { BTCPAY_URL: "https://till.example.com", BTCPAY_STORE_ID: "store-01_abc", BTCPAY_API_KEY: OTK },
  { amountCents: 1000, currency: "EUR", orderId: "ORD1", itemDesc: "1× Bar", redirectURL: "https://shop.example.com/account/order/ORD1?t=x", expirationMinutes: 60, speedPolicy: "MediumSpeed" },
  fetchImpl,
);

test("an app that refuses the shop's return address still gets the invoice, without the return link", async () => {
  const bodies: any[] = [];
  const inv = await create((async (_u: any, init: any) => {
    const b = JSON.parse(init.body); bodies.push(b);
    if (b.checkout.redirectURL) return new Response(JSON.stringify({ code: "redirect-url-not-allowed", message: "x" }), { status: 422 });
    return new Response(JSON.stringify({ id: "INV1", storeId: "store-01_abc", status: "New", additionalStatus: "None", amount: "10.00", currency: "EUR", checkoutLink: "https://till.example.com/i/INV1" }), { status: 200 });
  }) as typeof fetch);
  assert.equal(inv.id, "INV1");
  assert.equal(inv.noReturnAddress, true);
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].checkout.redirectURL && bodies[0].checkout.redirectAutomatically);
  assert.equal("redirectURL" in bodies[1].checkout, false);
  assert.equal("redirectAutomatically" in bodies[1].checkout, false);
  assert.equal(bodies[1].checkout.expirationMinutes, 60, "everything else is kept");
  assert.equal(bodies[1].metadata.orderId, "ORD1");
});

test("any other 422, and a first-try success, behave as before", async () => {
  await assert.rejects(create((async () => new Response(JSON.stringify({ code: "amount-too-large" }), { status: 422 })) as typeof fetch), /create invoice 422.*amount-too-large/);
  let calls = 0;
  const inv = await create((async () => { calls++; return new Response(JSON.stringify({ id: "INV2", storeId: "s", status: "New", additionalStatus: "None", amount: "10.00", currency: "EUR", checkoutLink: "https://till.example.com/i/INV2" }), { status: 200 }); }) as typeof fetch);
  assert.equal(calls, 1);
  assert.equal(inv.noReturnAddress, undefined);
});

test("Bitpify Payments is watch-only: refunds say so instead of calling it", async () => {
  let called = false;
  const prev = globalThis.fetch;
  globalThis.fetch = (async () => { called = true; return new Response("{}"); }) as typeof fetch;
  try {
    const env = { BTCPAY_URL: "https://till.example.com", BTCPAY_STORE_ID: "store-01_abc", BTCPAY_API_KEY: OTK } as unknown as Env;
    const o = { id: "ORD1", status: "paid", btcpay_invoice_id: "INV1", total_cents: 1000, shipping_cents: 0, issue: "overpaid", issue_invoice: "INV1" } as unknown as OrderView;
    const a = await issueRefund(env, DEFAULT_SETTINGS, o, { cents: 500, note: "", by: "Staff", emailBuyer: false });
    assert.equal(a.ok, false);
    assert.match(String(!a.ok && a.error), /Bitpify Payments never holds your funds/);
    const b = await refundIssue(env, DEFAULT_SETTINGS, o, { note: "", by: "Staff", emailBuyer: false });
    assert.equal(b.ok, false);
    assert.match(String(!b.ok && b.error), /Bitpify Payments never holds your funds/);
    assert.equal(called, false);
    // The same shop with BTCPay chosen is not blocked by this rule.
    const c = await issueRefund({ ...env, BTCPAY_API_KEY: "k".repeat(40) } as Env, DEFAULT_SETTINGS, { ...o, status: "cancelled" } as OrderView, { cents: 500, note: "", by: "Staff", emailBuyer: false });
    assert.match(String(!c.ok && c.error), /Only a paid order/);
  } finally { globalThis.fetch = prev; }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fill, parseCustom, templateBody, templateSubject, unknownPlaceholders } from "../src/core/emailTemplates.ts";
import { orderPaidEmail, orderShippedEmail, refundEmail } from "../src/lib/mail.ts";
import { DEFAULT_SETTINGS } from "../src/lib/settings.ts";

const o = { id: "BP-1", buyer_email: "a@example.com", total_cents: 1000, shipping_cents: 0, tracking_carrier: "dhl", tracking_number: "T123" } as any;
const withTpl = (t: object) => ({ ...DEFAULT_SETTINGS, store_name: "Shop", email_templates: JSON.stringify(t) });

test("fill replaces known names and leaves unknown ones", () => {
  assert.equal(fill("Hi {order} {nope}", { order: "BP-1" }), "Hi BP-1 {nope}");
  assert.equal(fill("{constructor}", {}), "{constructor}");
});

test("unknownPlaceholders flags names a template does not offer", () => {
  assert.deepEqual(unknownPlaceholders("paid", "Order {order} {tracking} {}"), ["tracking", ""]);
});

test("parseCustom survives junk and clips long text", () => {
  assert.deepEqual(parseCustom("not json"), {});
  assert.deepEqual(parseCustom('{"paid":{"subject":5},"zzz":{"body":"x"}}'), {});
  assert.equal(parseCustom(JSON.stringify({ paid: { body: "x".repeat(5000) } })).paid!.body!.length, 1500);
});

test("with nothing customised the emails read as before", () => {
  const m = orderPaidEmail(DEFAULT_SETTINGS, o, [], "https://x.example/s");
  assert.equal(m.subject, "Payment received — order BP-1");
  assert.match(m.html, /Order <b>BP-1<\/b> is paid\./);
  assert.match(orderShippedEmail(DEFAULT_SETTINGS, o, "l", "part").subject, /Part of order BP-1 has shipped/);
});

test("a custom subject and text replace the defaults, values filled in and escaped", () => {
  const s = withTpl({ paid: { subject: "Paid! {order} at {store}", body: "Thanks <b>so</b> much.\n\nOrder {order} is in." } });
  const m = orderPaidEmail(s, o, [], "https://x.example/s");
  assert.equal(m.subject, "Paid! BP-1 at Shop");
  assert.match(m.html, /Thanks &lt;b&gt;so&lt;\/b&gt; much\./);
  assert.match(m.html, /<p>Order <b>BP-1<\/b> is in\.<\/p>/);
  assert.match(m.html, /View order status/, "the status button stays");
  assert.match(m.text, /^Thanks <b>so<\/b> much\./);
});

test("buyer-controlled values cannot inject HTML through a template", () => {
  const s = withTpl({ shipped: { body: "Tracking {tracking}" } });
  const m = orderShippedEmail(s, { ...o, tracking_number: "<img src=x>" }, "https://x.example/s");
  assert.ok(!m.html.includes("<img"));
});

test("a custom shipped subject also applies to part shipments", () => {
  const s = withTpl({ shipped: { subject: "On its way: {order}" } });
  assert.equal(orderShippedEmail(s, o, "l", "part").subject, "On its way: BP-1");
});

test("the refund email keeps its claim link whatever the wording", () => {
  const s = withTpl({ refund: { body: "Sorry about that." } });
  const m = refundEmail(s, o, "€5.00", "https://pay.example/pp/1");
  assert.match(m.html, /https:\/\/pay\.example\/pp\/1/);
  assert.match(m.text, /pp\/1/);
});

test("templateSubject strips line breaks", () => {
  assert.equal(templateSubject(JSON.stringify({ paid: { subject: "a\nb" } }), "paid", {}), "a b");
  assert.ok(templateBody("", "paid", { order: "X", store: "S" }, (s) => s).html.includes("X"));
});

test("the built-in wording in lib/mail.ts says exactly what TEMPLATES says in English", async () => {
  const { TEMPLATES, TEMPLATE_KEYS } = await import("../src/core/emailTemplates.ts");
  const { builtInTemplate } = await import("../src/lib/mail.ts");
  for (const k of TEMPLATE_KEYS) {
    const b = builtInTemplate(k);
    assert.equal(b.subject, TEMPLATES[k].subject, `${k} subject`);
    assert.equal(b.body.replace(/’/g, "'"), TEMPLATES[k].body.replace(/’/g, "'"), `${k} body`);
  }
});

test("order emails speak the order's language, or the default when it is missing or off", async () => {
  const { orderLang } = await import("../src/lib/mail.ts");
  const s = { ...DEFAULT_SETTINGS, store_name: "Shop", default_language: "en", languages: "fr,de" };
  assert.equal(orderLang(s, { lang: "fr" }), "fr");
  assert.equal(orderLang(s, { lang: null }), "en");
  assert.equal(orderLang(s, { lang: "it" }), "en", "a language that is off falls back to the default");
  assert.equal(orderLang({ ...s, default_language: "de", languages: "en" }, {}), "de");
  const fr = orderPaidEmail(s, { ...o, lang: "fr" }, [], "https://x.example/s");
  assert.doesNotMatch(fr.subject, /Payment received/);
  assert.match(orderPaidEmail(s, o, [], "https://x.example/s").subject, /Payment received — order BP-1/);
});

test("an email the owner reworded keeps the owner's wording in every language", async () => {
  const s = { ...withTpl({ paid: { subject: "Paid {order}" } }), languages: "fr" };
  assert.equal(orderPaidEmail(s, { ...o, lang: "fr" }, [], "https://x.example/s").subject, "Paid BP-1");
});

test("buyer values are filled in once: a name or tracking number that looks like a placeholder stays as typed", async () => {
  const { recoveryEmail, orderLang } = await import("../src/lib/mail.ts");
  const s = { ...DEFAULT_SETTINGS, store_name: "Shop", contact_email: "shop@example.com" };
  const m = recoveryEmail(s, "{store} {email}", [], "https://x.example/c");
  assert.match(m.text, /Hi \{store\}, your cart at Shop/);
  const sh = orderShippedEmail(s, { ...o, tracking_number: "{order}<b>" }, "l");
  assert.match(sh.text, /Tracking: \{order\}<b>/);
  assert.match(sh.html, /\{order\}&lt;b&gt;/);
  for (const bad of ["fr;", "../x", "FR", "", "constructor", "__proto__"]) assert.equal(orderLang({ ...s, languages: "fr" }, { lang: bad }), "en", bad);
});

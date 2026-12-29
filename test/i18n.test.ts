// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { AVAILABLE, CATALOGUES, LANG_CODES, clientStrings, currentLang, numberLocale, shopLanguages, t, tj, withLang } from "../src/i18n/index.ts";
import { CLIENT_KEYS } from "../src/i18n/client.ts";
import { alternates, localizable, localizeAbsolute, localizeHref, prefixFor, splitLangPath, switcherHtml } from "../src/i18n/routing.ts";

// ── Source scan: every t('…'), tj('…') in src and tr('…') in shop.js ─────
const lit = /\b(t|tj|tr)\('((?:[^'\\]|\\.)*)'/g;
const unq = (s: string) => s.replace(/\\(.)/g, "$1");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : []; });
const srcFiles = walk("src").filter((f) => !f.startsWith(join("src", "i18n")));
const serverKeys = new Set<string>();
for (const f of srcFiles) for (const m of readFileSync(f, "utf8").matchAll(lit)) if (m[1] !== "tr") serverKeys.add(unq(m[2]));
const shopJs = readFileSync("public/js/shop.js", "utf8");
const clientKeys = new Set([...shopJs.matchAll(lit)].filter((m) => m[1] === "tr").map((m) => unq(m[2])));
const allSource = srcFiles.map((f) => readFileSync(f, "utf8")).join("\n") + shopJs;

test("CLIENT_KEYS lists exactly the tr('…') texts in shop.js", () => {
  assert.deepEqual([...CLIENT_KEYS].sort(), [...clientKeys].sort());
});

test("every catalogue key is a text the code still uses", () => {
  for (const [lang, cat] of Object.entries(CATALOGUES)) {
    for (const k of Object.keys(cat ?? {})) {
      const quoted = `'${k.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
      assert.ok(allSource.includes(quoted), `${lang}: "${k}" is not in the code any more`);
    }
  }
});

for (const lang of ["fr", "de", "es", "pt", "it", "uk"] as const) {
  test(`the ${lang} catalogue covers every storefront text, with the same placeholders`, () => {
    const cat = CATALOGUES[lang] ?? {};
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    for (const k of [...serverKeys, ...clientKeys]) {
      assert.ok(k in cat, `${lang} is missing "${k}"`);
      assert.ok(cat[k].trim(), `${lang} has an empty "${k}"`);
      assert.equal(ph(cat[k]), ph(k), `${lang} placeholders differ for "${k}"`);
    }
  });
}

// ── t(), tj(), withLang ─────────────────────────────────────────────────
test("t() is English outside a request and in English, translated inside withLang", () => {
  assert.equal(currentLang(), "en");
  assert.equal(t("Sold out"), "Sold out");
  assert.equal(withLang("fr", () => t("Sold out")), "Épuisé");
  assert.equal(withLang("fr", () => currentLang()), "fr");
  assert.equal(currentLang(), "en");
});

test("t() fills placeholders and falls back to English for unknown text", () => {
  assert.equal(t("Limited to {n}", { n: 50 }), "Limited to 50");
  assert.equal(t("Limited to {n}", { n: 50 }, "fr"), "Limité à 50");
  assert.equal(t("Not in any catalogue {x}", { x: 1 }, "fr"), "Not in any catalogue 1");
  assert.equal(t("Keep {missing}", {}, "en"), "Keep {missing}");
});

test("tj() puts elements where the translation places them", () => {
  const link = { el: "a" };
  assert.deepEqual(tj("I've read {link}", { link }, "en"), ["I've read ", link]);
  assert.deepEqual(tj("I've read {link}", { link }, "fr"), ["J’ai lu ", link]);
  assert.deepEqual(tj("{link} and we’ll let you know when it opens.", { link }, "en"), [link, " and we’ll let you know when it opens."]);
});

test("withLang keeps the language across awaits", async () => {
  const got = await withLang("fr", async () => { await new Promise((r) => setTimeout(r, 1)); return t("Cart"); });
  assert.equal(got, "Panier");
});

test("numberLocale and clientStrings follow the language", () => {
  assert.equal(numberLocale("en"), "en-US");
  assert.equal(numberLocale("fr"), "fr-FR");
  assert.deepEqual(clientStrings("en"), {});
  const fr = clientStrings("fr");
  assert.equal(fr["Sold out"], "Épuisé");
  for (const k of Object.keys(fr)) assert.ok(CLIENT_KEYS.includes(k));
});

// ── Shop settings ───────────────────────────────────────────────────────
test("shopLanguages keeps only available languages and never lists the default twice", () => {
  assert.ok(AVAILABLE.includes("en") && AVAILABLE.includes("fr"));
  assert.deepEqual(shopLanguages({}), { def: "en", others: [] });
  assert.deepEqual(shopLanguages({ default_language: "en", languages: "fr, fr,en,xx" }), { def: "en", others: ["fr"] });
  assert.deepEqual(shopLanguages({ default_language: "fr", languages: "en" }), { def: "fr", others: ["en"] });
  assert.deepEqual(shopLanguages({ default_language: "zz", languages: "fr" }), { def: "en", others: ["fr"] });
  // A language with no catalogue yet is not offered.
  if (!AVAILABLE.includes("de")) assert.deepEqual(shopLanguages({ languages: "de" }).others, []);
});

// ── Routing ─────────────────────────────────────────────────────────────
test("splitLangPath reads a language prefix", () => {
  assert.deepEqual(splitLangPath("/fr/shop/a"), { lang: "fr", rest: "/shop/a" });
  assert.deepEqual(splitLangPath("/fr"), { lang: "fr", rest: "/" });
  assert.deepEqual(splitLangPath("/fr/"), { lang: "fr", rest: "/" });
  assert.equal(splitLangPath("/xx/shop"), null);
  assert.equal(splitLangPath("/shop"), null);
  assert.equal(splitLangPath("/french"), null);
  assert.equal(prefixFor("en", "en"), "");
  assert.equal(prefixFor("fr", "en"), "/fr");
});

test("localizeHref prefixes storefront links only", () => {
  for (const [href, want] of [
    ["/", "/fr/"], ["/shop", "/fr/shop"], ["/shop/a?x=1", "/fr/shop/a?x=1"], ["/collections/x", "/fr/collections/x"],
    ["/account/login?next=/shop", "/fr/account/login?next=/shop"], ["/search?q=a", "/fr/search?q=a"],
    ["/admin", "/admin"], ["/api/cart", "/api/cart"], ["/media/x.webp", "/media/x.webp"], ["/js/shop.js", "/js/shop.js"],
    ["/shopping", "/shopping"], ["//evil.example.com/shop", "//evil.example.com/shop"], ["/\\evil.example.com", "/\\evil.example.com"],
    ["https://example.com/shop", "https://example.com/shop"], ["#main", "#main"], ["mailto:a@example.com", "mailto:a@example.com"],
  ] as const) assert.equal(localizeHref(href, "/fr"), want, href);
  assert.equal(localizeHref("/shop", ""), "/shop");
  for (const p of ["//evil.example.com", "//evil.example.com/shop", "/\\evil.example.com", "/\\/evil.example.com"]) assert.equal(localizable(p), false, p);
  assert.equal(localizable("/"), true);
  assert.equal(localizable("/info/makers/ann"), true);
});

test("localizeAbsolute only touches this origin", () => {
  assert.equal(localizeAbsolute("https://shop.example.com/shop/a", "https://shop.example.com", "/fr"), "https://shop.example.com/fr/shop/a");
  assert.equal(localizeAbsolute("https://other.example.com/shop/a", "https://shop.example.com", "/fr"), "https://other.example.com/shop/a");
  assert.equal(localizeAbsolute("https://shop.example.com.evil.example/shop", "https://shop.example.com", "/fr"), "https://shop.example.com.evil.example/shop");
});

test("alternates lists each language and x-default", () => {
  assert.deepEqual(alternates("https://shop.example.com", "/shop/a", "en", ["fr"]), [
    { lang: "en", href: "https://shop.example.com/shop/a" },
    { lang: "fr", href: "https://shop.example.com/fr/shop/a" },
    { lang: "x-default", href: "https://shop.example.com/shop/a" },
  ]);
});

test("switcherHtml marks the current language and escapes the path", () => {
  const html = switcherHtml("fr", "en", ["fr"], '/shop?q="><x>', "Langue");
  assert.match(html, /<nav class="lang-switch" aria-label="Langue">/);
  assert.match(html, /<a aria-current="true" lang="fr">Français<\/a>/);
  assert.match(html, /href="\/shop\?q=&quot;&gt;&lt;x&gt;" hreflang="en" lang="en">English<\/a>/);
  assert.doesNotMatch(html, /"><x>/);
});

test("shop.js knows every language code (its link prefix comes only from this list)", () => {
  const m = /var LANG_CODES = \[([^\]]*)\]/.exec(shopJs);
  assert.ok(m, "LANG_CODES list in shop.js");
  assert.deepEqual(m[1].split(",").map((x) => x.trim().replace(/'/g, "")).sort(), [...LANG_CODES].sort());
});

// Labels shown to shoppers through t(variable): no source scan sees them, so list every value here.
test("French covers the order badges and subscription statuses", async () => {
  const { paymentBadge, fulfillmentBadge } = await import("../src/lib/orders.ts");
  const { statusText } = await import("../src/core/subscriptions.ts");
  const labels = new Set<string>();
  const statuses = ["reserved", "awaiting_payment", "paid", "shipped", "cancelled", "expired"] as const;
  for (const status of statuses) {
    for (const flag of [null, "needs_attention", "processing", "invoice_expired"]) {
      labels.add(paymentBadge({ status, flag, invoice_hold: "pending", invoice_status: "New" } as never)[0]);
      labels.add(paymentBadge({ status, flag } as never)[0]);
    }
    for (const shipping_kind of ["pickup", null]) for (const parcels of [0, 1]) for (const delivered_at of [null, 1]) {
      const b = fulfillmentBadge({ status, delivered_at, parcels, shipping_kind } as never);
      if (b) labels.add(b[0]);
    }
  }
  for (const s of ["pending", "active", "paused", "cancelled"] as const)
    for (const r of [null, "unpaid", "stock", "shipping", "staff"]) labels.add(statusText(s, r as never));
  const fr = CATALOGUES.fr ?? {};
  const missing = [...labels].filter((l) => !(l in fr));
  assert.deepEqual(missing, []);
});

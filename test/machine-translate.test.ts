// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { charCount, GOOGLE_ENDPOINT, googleTranslator, protect, restore, splitText, TranslateError, translatorFor } from "../src/lib/machineTranslate.ts";
import { checkSecret } from "../src/lib/secrets.ts";

const KEY = "AIza" + "x".repeat(35);

/** A stand-in for Google: upper-cases the text outside tags and records each request. */
function fakeGoogle(opts: { status?: number; body?: unknown; spaces?: boolean } = {}) {
  const calls: { url: string; headers: Record<string, string>; body: { q: string[]; source: string; target: string; format: string } }[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, headers: init.headers as Record<string, string>, body });
    if (opts.status) return new Response(JSON.stringify(opts.body ?? {}), { status: opts.status });
    const translatedText = body.q.map((h: string) => {
      const up = h.replace(/(^|>)([^<]*)/g, (_m: string, a: string, t: string) => a + t.toUpperCase());
      // Google often puts spaces around tags it kept.
      return opts.spaces ? up.replace(/<span translate="no">/g, ' <span translate="no">').replace(/<\/span>/g, '</span> ') : up;
    });
    return new Response(JSON.stringify(opts.body ?? { data: { translations: translatedText.map((t: string) => ({ translatedText: t })) } }), { status: 200 });
  };
  return { calls, fetchFn };
}

test("a failure after some requests were answered reports the characters Google already billed", async () => {
  let calls = 0;
  const tr = googleTranslator("AIza" + "k".repeat(35), async (_u, init) => {
    calls += 1;
    if (calls === 2) return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
    const q = (JSON.parse(String(init.body)) as { q: string[] }).q;
    return new Response(JSON.stringify({ data: { translations: q.map((t) => ({ translatedText: t })) } }));
  });
  const big = "word ".repeat(5000).trim(); // about 25,000 characters: more than one request
  const err = await tr.translate([big, big], "en", "fr").then(() => null, (e) => e);
  assert.ok(err instanceof TranslateError);
  assert.ok(err.billedChars > 0 && err.billedChars < big.length * 2, `billed ${err.billedChars}`);
  const first = await googleTranslator("AIza" + "k".repeat(35), async () => new Response("{}", { status: 500 })).translate(["hi"], "en", "fr").then(() => null, (e) => e);
  assert.equal(first.billedChars, 0, "nothing answered, nothing billed");
});

test("no key, no translator", () => {
  assert.equal(translatorFor({}), null);
  assert.ok(translatorFor({ GOOGLE_TRANSLATE_API_KEY: KEY }));
});

test("the key is checked when saved", async () => {
  assert.equal(await checkSecret("GOOGLE_TRANSLATE_API_KEY", KEY), null);
  assert.match(String(await checkSecret("GOOGLE_TRANSLATE_API_KEY", "not-a-key")), /AIza/);
});

test("the request: key in a header, never in the address; HTML format; Google's language codes", async () => {
  const g = fakeGoogle();
  const out = await googleTranslator(KEY, g.fetchFn).translate(["Silver bar", "One ounce."], "en", "pt");
  assert.deepEqual(out, ["SILVER BAR", "ONE OUNCE."]);
  assert.equal(g.calls.length, 1);
  assert.equal(g.calls[0].url, GOOGLE_ENDPOINT);
  assert.ok(!g.calls[0].url.includes(KEY));
  assert.equal(g.calls[0].headers["x-goog-api-key"], KEY);
  assert.deepEqual([g.calls[0].body.source, g.calls[0].body.target, g.calls[0].body.format], ["en", "pt-PT", "html"]);
});

test("Markdown comes back intact: line breaks, indentation, code, link targets, addresses, tags", async () => {
  const md = "# Care\n\nRead [the guide](https://example.com/guide \"Guide\") first.\n\n- one\n  - nested `keep_me`\n\n```\ncode block\n```\n\nSee https://example.com/x and <b>bold</b> & more.";
  for (const spaces of [false, true]) {
    const g = fakeGoogle({ spaces });
    const [out] = await googleTranslator(KEY, g.fetchFn).translate([md], "en", "fr");
    assert.equal(out, "# CARE\n\nREAD [THE GUIDE](https://example.com/guide \"Guide\") FIRST.\n\n- ONE\n  - NESTED `keep_me`\n\n```\ncode block\n```\n\nSEE https://example.com/x AND <b>BOLD</b> & MORE.", `spaces: ${spaces}`);
  }
});

test("protect and restore round-trip, entities included", () => {
  const text = "Fish & chips < 5 \"cheap\"\n\tindented &amp; done";
  const p = protect(text);
  assert.ok(!p.html.includes("\n"));
  assert.equal(restore(p.html, p.kept), text);
  assert.equal(restore("It&#39;s &quot;fine&quot; &#x263A;", []), "It's \"fine\" ☺");
});

test("long texts are cut at paragraph ends and put back together", async () => {
  const para = "Word ".repeat(200).trim();
  const long = Array.from({ length: 30 }, () => para).join("\n\n");
  const parts = splitText(long);
  assert.ok(parts.length > 1 && parts.every((x) => x.length <= 4500) && parts.join("") === long);
  const unbroken = "x".repeat(10_000);
  assert.equal(splitText(unbroken).join(""), unbroken);
  const g = fakeGoogle();
  const [out] = await googleTranslator(KEY, g.fetchFn).translate([long], "en", "de");
  assert.equal(out, long.toUpperCase());
  assert.ok(g.calls.every((c) => c.body.q.length <= 100 && c.body.q.join("").length <= 20_000 + 4500));
  assert.equal(charCount([long, "ab"]), long.length + 2);
});

test("errors are plain and never carry the key", async () => {
  const g = fakeGoogle({ status: 403, body: { error: { message: `API key ${KEY} not valid` } } });
  await assert.rejects(googleTranslator(KEY, g.fetchFn).translate(["a"], "en", "fr"), (e: Error) => e instanceof TranslateError && /refused the key/.test(e.message) && !e.message.includes(KEY));
  await assert.rejects(googleTranslator(KEY, fakeGoogle({ status: 429 }).fetchFn).translate(["a"], "en", "fr"), /quota/);
  await assert.rejects(googleTranslator(KEY, fakeGoogle({ body: { data: { translations: [] } } }).fetchFn).translate(["a"], "en", "fr"), /could not read/);
  await assert.rejects(googleTranslator(KEY, async () => { throw new Error("down"); }).translate(["a"], "en", "fr"), /could not be reached/);
});

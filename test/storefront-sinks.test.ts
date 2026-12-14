// Storefront pages send `require-trusted-types-for 'script'` with no policy (src/lib/csp.ts), so the browser throws
// on any string written to one of these. Catch a new use here, before a shop's cart or gallery stops working.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const SINKS = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|srcdoc|createContextualFragment|DOMParser|new Function|importScripts|serviceWorker)\b|\bdocument\.write|\beval\(|createElement\(\s*['"]script|setAttribute\(\s*['"]on|new (?:Shared)?Worker\(/;

test('scripts on storefront pages never write HTML or script from a string', () => {
  for (const f of ['shop.js', 'account.js', 'passkey.js']) {
    const hit = fs.readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8').split('\n').find((l) => SINKS.test(l));
    assert.equal(hit, undefined, `public/js/${f}: ${hit?.trim().slice(0, 160)}`);
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLines, isCheckoutToken, MAX_CHECKOUT_LINES } from '../src/lib/checkouts.ts';
import { TEMPLATES, templateSubject } from '../src/core/emailTemplates.ts';

test('a saved checkout keeps only well-formed lines', () => {
  assert.deepEqual(cleanLines([
    { slug: 'silver-bar', qty: 2 },
    { slug: 'gold-coin:0a1b2c3d', quantity: 1, plan: 3 },
    { slug: 'Bad Slug', qty: 1 },
    { slug: 'x', qty: 0 },
    { slug: 'y', qty: 1.5 },
    { slug: 'z', qty: 10_001 },
    { slug: 'w', qty: 1, plan: -1 },
    null, 'text',
  ]), [
    { slug: 'silver-bar', quantity: 2 },
    { slug: 'gold-coin:0a1b2c3d', quantity: 1, plan: 3 },
    { slug: 'w', quantity: 1 },
  ]);
  assert.deepEqual(cleanLines('nope'), []);
  assert.equal(cleanLines(Array.from({ length: 80 }, () => ({ slug: 'a', qty: 1 }))).length, MAX_CHECKOUT_LINES);
});

test('a checkout token is a long random string, nothing else', () => {
  assert.equal(isCheckoutToken('A'.repeat(43)), true);
  for (const bad of ['', 'short', 'A'.repeat(65), 'has spaces in it and is long enough to pass', 42, null]) assert.equal(isCheckoutToken(bad), false, String(bad));
});

test('the cart recovery email has an editable template', () => {
  assert.ok(TEMPLATES.recovery);
  assert.equal(templateSubject('', 'recovery', { store: 'Example Mint', name: 'Mara' }), 'You left something in your cart');
  assert.equal(templateSubject(JSON.stringify({ recovery: { subject: 'Still thinking, {name}?' } }), 'recovery', { store: 'Example Mint', name: 'Mara' }), 'Still thinking, Mara?');
});

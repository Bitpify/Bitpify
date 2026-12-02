// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStorefrontPassword, passwordMatches, safeNext } from '../src/lib/storefrontLock.ts';

test('the password page only sends visitors back to a path on this store', () => {
  assert.equal(safeNext('/shop/silver-bar'), '/shop/silver-bar');
  assert.equal(safeNext('/collections/all?sort=price'), '/collections/all?sort=price');
  for (const bad of ['//evil.example.com', '/\\evil.example.com', 'https://evil.example.com', 'javascript:alert(1)', '', undefined, 42, '/a b', '/password', '/password?next=/x']) {
    assert.equal(safeNext(bad), '/', String(bad));
  }
});

test('a store password must be set, short and on one line', () => {
  assert.equal(checkStorefrontPassword('sesame'), null);
  assert.match(checkStorefrontPassword('') ?? '', /Enter a password/);
  assert.match(checkStorefrontPassword('x'.repeat(101)) ?? '', /at most 100/);
  assert.match(checkStorefrontPassword('two\nlines') ?? '', /line breaks/);
});

test('the password check is exact, and an empty store password lets nobody in', async () => {
  assert.equal(await passwordMatches('sesame', 'sesame'), true);
  assert.equal(await passwordMatches('Sesame', 'sesame'), false);
  assert.equal(await passwordMatches('sesame ', 'sesame'), false);
  assert.equal(await passwordMatches('', ''), false);
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStorefrontPassword, hashStorefrontPassword, isHashedPassword, passwordMatches, safeNext, upgradeStorefrontPassword } from '../src/lib/storefrontLock.ts';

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
  const pepper = 'test-pepper-0123456789abcdef';
  const stored = await hashStorefrontPassword('sesame', pepper);
  assert.ok(isHashedPassword(stored) && !stored.includes('sesame'), 'stored as a hash, never as the text');
  assert.equal(await passwordMatches('sesame', stored, pepper), true);
  assert.equal(await passwordMatches('Sesame', stored, pepper), false);
  assert.equal(await passwordMatches('sesame ', stored, pepper), false);
  assert.equal(await passwordMatches('sesame', stored, 'another-pepper-0123456789'), false, 'the hash needs the pepper');
  assert.equal(await passwordMatches('', ''), false);
  assert.equal(await passwordMatches('', stored, pepper), false);
});

test('a plain-text store password from before 1.6.0 still matches exactly', async () => {
  assert.equal(isHashedPassword('sesame'), false);
  assert.equal(await passwordMatches('sesame', 'sesame'), true);
  assert.equal(await passwordMatches('Sesame', 'sesame'), false);
  assert.equal(await passwordMatches('sesame ', 'sesame'), false);
});

/** Just enough of D1 for the one settings row. `between` runs after the read and before the UPDATE, like a concurrent write. */
function fakeDb(value: string, between?: (set: (v: string) => void) => void) {
  let row = value;
  const set = (v: string) => { row = v; };
  return {
    get value() { return row; },
    prepare(sql: string) {
      return {
        bind(...args: string[]) {
          return {
            first: async () => (row ? { value: row } : null),
            run: async () => {
              between?.(set);
              const [next, , expected] = args;
              const hit = /^UPDATE/.test(sql) && row === expected;
              if (hit) row = next!;
              return { meta: { changes: hit ? 1 : 0 } };
            },
          };
        },
      };
    },
  };
}

test('a plain-text store password is replaced by its hash, unless the row changed in between', async () => {
  const pepper = 'test-pepper-0123456789abcdef';
  const db = fakeDb('sesame');
  const up = await upgradeStorefrontPassword(db as unknown as D1Database, pepper);
  assert.ok(up.changed && isHashedPassword(db.value) && up.value === db.value);
  assert.equal(await passwordMatches('sesame', db.value, pepper), true);
  assert.deepEqual(await upgradeStorefrontPassword(db as unknown as D1Database, pepper), { value: db.value, changed: false }, 'a hash is left alone');

  // The owner saves a new password while the old one is being hashed: theirs stays, and is what the call reports.
  const newer = await hashStorefrontPassword('new sesame', pepper);
  const raced = fakeDb('sesame', (set) => set(newer));
  const r = await upgradeStorefrontPassword(raced as unknown as D1Database, pepper, 'sesame');
  assert.deepEqual(r, { value: newer, changed: false });
  assert.equal(await passwordMatches('sesame', r.value, pepper), false, 'the old password does not open the new one');
});

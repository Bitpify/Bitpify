// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pwnedCount } from '../src/lib/pwned.ts';

// SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
const reply = (body: string, ok = true) => (async (url: any, init: any) => {
  reply.last = { url: String(url), init };
  return new Response(body, { status: ok ? 200 : 503 });
}) as unknown as typeof fetch;
reply.last = {} as any;

test('only the first five hash characters are sent', async () => {
  const f = reply('0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\n');
  assert.equal(await pwnedCount('password', f), 9545824);
  assert.equal(reply.last.url, 'https://api.pwnedpasswords.com/range/5BAA6');
  assert.ok(reply.last.url.endsWith('/5BAA6') && !reply.last.url.includes('1E4C9B'));
  assert.equal(reply.last.init.headers['add-padding'], 'true');
});

test('a password not in the list is 0, and padded decoys count as 0', async () => {
  assert.equal(await pwnedCount('correct horse battery staple 9!', reply('ABCDE0000000000000000000000000000AA:2\r\n')), 0);
  assert.equal(await pwnedCount('password', reply('1E4C9B93F3F0682250B6CF8331B7EE68FD8:0\r\n')), 0);
});

test('an outage says nothing (null) instead of blocking the password', async () => {
  assert.equal(await pwnedCount('password', reply('', false)), null);
  assert.equal(await pwnedCount('password', (async () => { throw new Error('offline'); }) as unknown as typeof fetch), null);
});

test('security.txt follows RFC 9116 and has not expired', () => {
  const t = readFileSync(new URL('../public/.well-known/security.txt', import.meta.url), 'utf8');
  assert.match(t, /^Contact: https:\/\/\S+/m);
  const exp = /^Expires: (\S+)/m.exec(t)?.[1];
  assert.ok(exp && Date.parse(exp) > Date.now() + 30 * 86400_000, 'Expires must be more than 30 days away: renew it');
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { clientIp } from '../src/lib/util.ts';

const app = new Hono<any>();
app.get('/ip', (c) => c.text(clientIp(c)));
const ip = async (url: string, headers: Record<string, string>, env: Record<string, string> = {}) =>
  (await app.request(url, { headers }, env)).text();

test('the IP comes from Cloudflare’s header, never from X-Forwarded-For on a public host', async () => {
  assert.equal(await ip('https://shop.example.com/ip', { 'cf-connecting-ip': '192.0.2.1', 'x-forwarded-for': '198.51.100.7' }), '192.0.2.1');
  // Without the Cloudflare header, a forged X-Forwarded-For must not pick a fresh address for each request.
  assert.equal(await ip('https://shop.example.com/ip', { 'x-forwarded-for': '198.51.100.7' }), '0.0.0.0');
  assert.equal(await ip('https://shop.example.com/ip', { 'x-forwarded-for': '198.51.100.7' }, { DEV: '1' }), '0.0.0.0', 'DEV=1 alone does not open it on a public host');
  assert.equal(await ip('http://localhost:8787/ip', { 'x-forwarded-for': '198.51.100.7' }), '0.0.0.0', 'localhost without DEV=1 neither');
});

test('local development may still set the address with X-Forwarded-For', async () => {
  assert.equal(await ip('http://localhost:8787/ip', { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }, { DEV: '1' }), '198.51.100.7');
  assert.equal(await ip('http://localhost:8787/ip', { 'cf-connecting-ip': '192.0.2.1', 'x-forwarded-for': '198.51.100.7' }, { DEV: '1' }), '192.0.2.1');
});

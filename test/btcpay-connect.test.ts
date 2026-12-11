// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkApiKey, checkServer, checkStoreId, checkWebhookSecret, isOldServer, parseServerVersion, testConnection, versionNote } from '../src/lib/btcpayConnect.ts';

test('server address: the https origin of a public host, nothing else', () => {
  assert.deepEqual(checkServer('https://pay.example.com/'), { ok: true, value: 'https://pay.example.com' });
  assert.deepEqual(checkServer('  https://Pay.Example.com  '), { ok: true, value: 'https://pay.example.com' });
  for (const bad of [
    '', 'pay.example.com', 'http://pay.example.com', 'ftp://pay.example.com', 'https://user:pw@pay.example.com', 'https://pay.example.com/btcpay',
    'https://pay.example.com?x=1', 'https://pay.example.com#x', 'https://pay.example.com:8443', 'https://169.254.169.254', 'https://10.0.0.5', 'https://[::1]',
    'https://localhost', 'https://127.0.0.1', 'https://pay', 'https://nas.local', 'https://box.internal', 'https://x.home.arpa', 'https://pay.example.com\r\nHost: evil',
    'https://2130706433', 'https://0x7f.0.0.1', 'https://localhost.', 'https://pay.example.com.', 'https://127.1', 'https://[::ffff:7f00:1]', 'https://0177.0.0.1',
  ]) assert.equal(checkServer(bad).ok, false, JSON.stringify(bad));
  assert.equal(checkServer('https://shop.example.com', { ownHost: 'shop.example.com' }).ok, false, "the shop's own host is not a BTCPay server");
});

test('local development may use loopback, and only there', () => {
  assert.equal(checkServer('http://127.0.0.1:9911', { loopbackOk: true }).ok, true);
  assert.equal(checkServer('http://127.0.0.1:9911').ok, false);
  assert.equal(checkServer('http://169.254.169.254', { loopbackOk: true }).ok, false);
});

test('store id, API key and webhook secret formats', () => {
  assert.equal(checkStoreId('8fYMy3S2qEMYvL5vK3A9bd5jBQKjSTYxXKYCrXZBEvq1'), null);
  assert.ok(checkStoreId('short'));
  assert.ok(checkStoreId('has spaces in it 1234567890'));
  assert.equal(checkApiKey('a'.repeat(40)), null);
  assert.ok(checkApiKey('x'.repeat(10)));
  assert.equal(checkWebhookSecret('s3cr3t-with-symbols!#1234'), null);
  assert.ok(checkWebhookSecret('has a space 1234567890'));
});

const ID = 'S'.repeat(20);
const respond = (routes: Record<string, () => Response>, seen: { url: string; init: any }[] = []) => (async (url: any, init: any) => {
  seen.push({ url: String(url), init });
  const path = new URL(String(url)).pathname;
  const f = routes[path];
  return f ? f() : new Response('{}', { status: 404 });
}) as unknown as typeof fetch;
const J = (o: unknown, status = 200) => () => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const GOOD = ['btcpay.store.cancreateinvoice', 'btcpay.store.canviewinvoices', 'btcpay.store.canmodifyinvoices'];
const base = { url: 'https://pay.example.com', storeId: ID, apiKey: 'k'.repeat(40) };
const wh = 'https://shop.example.com/api/cms/btcpay/webhook';

test('connection test: good key and store passes, never follows redirects, only reads', async () => {
  const seen: { url: string; init: any }[] = [];
  const f = respond({ '/api/v1/api-keys/current': J({ permissions: GOOD }), [`/api/v1/stores/${ID}`]: J({ id: ID }), [`/api/v1/stores/${ID}/webhooks`]: J([{ enabled: true, url: wh }]) }, seen);
  const r = await testConnection(base, { webhookUrl: wh, fetchImpl: f });
  assert.equal(r.ok, true);
  assert.match(r.notes.join(' '), /webhook pointing at this shop/);
  for (const s of seen) { assert.equal(s.init.redirect, 'manual'); assert.equal(s.init.method ?? 'GET', 'GET'); assert.equal(s.init.headers.Authorization, `token ${base.apiKey}`); }
});

test('connection test: each failure has a fixed message that echoes nothing the server said', async () => {
  const secret = 'LEAK-ME-12345';
  const run = (routes: Record<string, () => Response>) => testConnection(base, { webhookUrl: wh, fetchImpl: respond(routes) });
  let r = await run({ '/api/v1/api-keys/current': () => new Response(secret, { status: 401 }) });
  assert.equal(r.ok, false); assert.match(r.problems[0], /did not accept this API key/);
  r = await run({ '/api/v1/api-keys/current': J({ permissions: ['btcpay.store.canviewinvoices'] }), [`/api/v1/stores/${ID}`]: J({ id: ID }) });
  assert.match(r.problems.join(), /missing: btcpay\.store\.cancreateinvoice, btcpay\.store\.canmodifyinvoices/);
  r = await run({ '/api/v1/api-keys/current': J({ permissions: GOOD }), [`/api/v1/stores/${ID}`]: J({ id: 'DIFFERENT' }) });
  assert.match(r.problems.join(), /different store/);
  r = await run({ '/api/v1/api-keys/current': J({ permissions: GOOD }), [`/api/v1/stores/${ID}`]: () => new Response(secret, { status: 404 }) });
  assert.match(r.problems.join(), /no store with this id/);
  r = await run({ '/api/v1/api-keys/current': () => new Response(null, { status: 302, headers: { location: 'https://evil.example' } }) });
  assert.match(r.problems.join(), /redirected/);
  r = await testConnection(base, { webhookUrl: wh, fetchImpl: (async () => { throw new Error(secret); }) as unknown as typeof fetch });
  assert.match(r.problems.join(), /did not answer/);
  for (const text of [r.problems.join(), r.notes.join()]) assert.ok(!text.includes(secret));
});

test('connection test: permissions scoped to this store count, another store do not; extra power is flagged', async () => {
  const scoped = GOOD.map((p) => `${p}:${ID}`);
  const ok = await testConnection(base, { webhookUrl: wh, fetchImpl: respond({ '/api/v1/api-keys/current': J({ permissions: scoped }), [`/api/v1/stores/${ID}`]: J({ id: ID }), [`/api/v1/stores/${ID}/webhooks`]: J([]) }) });
  assert.equal(ok.ok, true);
  assert.match(ok.notes.join(), /No enabled webhook points at/);
  const other = await testConnection(base, { webhookUrl: wh, fetchImpl: respond({ '/api/v1/api-keys/current': J({ permissions: GOOD.map((p) => `${p}:OTHERSTORE`) }), [`/api/v1/stores/${ID}`]: J({ id: ID }) }) });
  assert.equal(other.ok, false);
  const weird = await testConnection(base, { webhookUrl: wh, fetchImpl: respond({ '/api/v1/api-keys/current': J({ permissions: [...GOOD, 'btcpay.server.<script>alert(1)</script>'] }), [`/api/v1/stores/${ID}`]: J({ id: ID }), [`/api/v1/stores/${ID}/webhooks`]: J([]) }) });
  assert.ok(!weird.notes.join().includes('<script>'), 'an odd permission string from the server is never repeated');
  const broad = await testConnection(base, { webhookUrl: wh, fetchImpl: respond({ '/api/v1/api-keys/current': J({ permissions: [...GOOD, 'btcpay.server.canmodifyserversettings', 'btcpay.store.canmodifystoresettings'] }), [`/api/v1/stores/${ID}`]: J({ id: ID }), [`/api/v1/stores/${ID}/webhooks`]: J([]) }) });
  assert.equal(broad.ok, true);
  assert.match(broad.notes.join(), /more than Bitpify needs/);
});

test('server version: parsed to numbers, old servers flagged, odd text never echoed', async () => {
  assert.deepEqual(parseServerVersion('2.4.7'), [2, 4, 7]);
  assert.deepEqual(parseServerVersion('v2.4.1-beta+x'), [2, 4, 1]);
  for (const bad of [undefined, null, 5, '', 'latest', '2.4', '<script>1.2.3', '1234.1.1']) assert.equal(parseServerVersion(bad), null);
  for (const old of ['2.4.1', '2.3.9', '1.13.5', '0.9.9']) assert.equal(isOldServer(old), true, old);
  for (const fine of ['2.4.2', '2.4.7', '2.10.0', '3.0.0', 'unreadable', null]) assert.equal(isOldServer(fine), false, String(fine));
  assert.match(versionNote('2.4.1'), /2\.4\.1 is older than 2\.4\.2.*Update it now/);
  assert.match(versionNote('2.4.7'), /2\.4\.7: keep it on the latest release/);
  assert.doesNotMatch(versionNote('2.4.7'), /Update it now/);
  assert.doesNotMatch(versionNote('2.4.7<img src=x onerror=alert(1)>'), /<|onerror/);
  assert.match(versionNote('whatever <b>'), /Could not read the server's version/);
  assert.doesNotMatch(versionNote('whatever <b>'), /<b>/);
  for (const v of ['2.4.1', '2.4.7', null]) assert.ok(versionNote(v).length < 110, 'short enough for the 300-character banner');
});

test('connection test: reports the BTCPay version, an old one comes first and never blocks saving', async () => {
  const routes = (version: unknown, info = true): Record<string, () => Response> => ({
    '/api/v1/api-keys/current': J({ permissions: [...GOOD, 'btcpay.store.canmodifystoresettings'] }),
    [`/api/v1/stores/${ID}`]: J({ id: ID }),
    [`/api/v1/stores/${ID}/webhooks`]: J([{ enabled: true, url: wh }]),
    ...(info ? { '/api/v1/server/info': J({ version }) } : {}),
  });
  const old = await testConnection(base, { webhookUrl: wh, fetchImpl: respond(routes('2.4.1')) });
  assert.equal(old.ok, true);
  assert.match(old.notes[0], /BTCPay Server 2\.4\.1 is older than 2\.4\.2/);
  const fine = await testConnection(base, { webhookUrl: wh, fetchImpl: respond(routes('2.4.7')) });
  assert.match(fine.notes.at(-1)!, /BTCPay Server 2\.4\.7: keep it on the latest release/);
  assert.match(fine.notes.join(' '), /webhook pointing at this shop/);
  const hidden = await testConnection(base, { webhookUrl: wh, fetchImpl: respond(routes(null, false)) });
  assert.equal(hidden.ok, true);
  assert.match(hidden.notes.at(-1)!, /Could not read the server's version/);
  const down = await testConnection(base, { webhookUrl: wh, fetchImpl: (async (url: any) => { if (String(url).endsWith('/server/info')) throw new Error('boom'); return respond(routes('2.4.7'))(url, {}); }) as unknown as typeof fetch });
  assert.equal(down.ok, true);
  assert.match(down.notes.at(-1)!, /Could not read the server's version/);
  const ot = await testConnection(base, { webhookUrl: wh, app: 'opentill', fetchImpl: respond(routes('2.4.1')) });
  assert.doesNotMatch(ot.notes.join(' '), /BTCPay Server 2\.4\.1/);
  // The banner is cut at 300 characters: an old server's warning must survive that cut.
  assert.ok(`The server accepted the connection. ${old.notes.join(' ')}`.slice(0, 300).includes('Update it now'));
});

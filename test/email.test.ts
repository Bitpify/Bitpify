// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  applyOp, blocksFromForm, collectLinks, parseBlocks, renderBlocks, safeHref, utmName, withUtm, type Block,
} from '../src/core/emailBlocks.ts';
import { svixVerify } from '../src/core/svix.ts';

const BASE = 'https://shop.example.com';
const ctx = {
  base: BASE,
  product: (slug: string) => (slug === 'mug' ? { name: 'Mug', priceText: '€12.00', image: `${BASE}/media/mug.jpg`, href: `${BASE}/shop/mug` } : null),
};

test('links: https or a shop path; everything else is dropped', () => {
  assert.equal(safeHref('/shop', BASE), `${BASE}/shop`);
  assert.equal(safeHref('https://other.example.com/x', BASE), 'https://other.example.com/x');
  for (const bad of ['javascript:alert(1)', 'http://x.example.com', '//evil.example', 'data:text/html,x', '/\\evil', 'https://u:p@x.example.com']) assert.equal(safeHref(bad, BASE), null, bad);
});

test('UTM tags go on shop links only, and keep existing ones', () => {
  assert.match(withUtm(`${BASE}/shop?x=1`, BASE, 'drop'), /x=1&utm_source=bitpify&utm_medium=email&utm_campaign=drop$/);
  assert.equal(withUtm('https://other.example.com/', BASE, 'drop'), 'https://other.example.com/');
  assert.equal(withUtm(`${BASE}/?utm_source=x`, BASE, 'drop'), `${BASE}/?utm_source=x`);
  assert.equal(utmName('Silver restock!'), 'silver-restock');
  assert.equal(utmName('!!!'), 'email');
});

test('rendering escapes text and drops unsafe links and incomplete blocks', () => {
  const blocks: Block[] = [
    { t: 'heading', text: '<script>x</script>' },
    { t: 'text', text: 'Hi **you**\n\n[ok](/shop) [bad](javascript:alert(1))' },
    { t: 'button', label: 'Go', href: 'javascript:alert(1)' },
    { t: 'image', src: '', alt: 'none', href: '' },
    { t: 'product', slug: 'mug' },
    { t: 'product', slug: 'gone' },
    { t: 'discount', code: 'SAVE10', note: '' },
  ];
  const { html, text } = renderBlocks(blocks, ctx);
  assert.ok(html.includes('&lt;script&gt;') && !html.includes('<script>'));
  assert.ok(html.includes('<b>you</b>') && html.includes(`href="${BASE}/shop"`));
  assert.ok(!html.includes('javascript:'));
  assert.ok(html.includes('Mug') && html.includes('€12.00') && !html.includes('gone'));
  assert.ok(html.includes('SAVE10') && text.includes('Use this code at checkout: SAVE10'));
  assert.ok(text.includes(`ok (${BASE}/shop)`));
});

test('every link goes through the link function, once per address', () => {
  const blocks: Block[] = [{ t: 'button', label: 'Shop', href: '/shop' }, { t: 'text', text: '[again](/shop)' }, { t: 'product', slug: 'mug' }];
  assert.deepEqual(collectLinks(blocks, ctx).map((l) => l.url), [`${BASE}/shop`, `${BASE}/shop/mug`]);
  const { html } = renderBlocks(blocks, { ...ctx, link: (u) => `${BASE}/email/c/x/${u.length}` });
  assert.ok(!html.includes(`href="${BASE}/shop"`) && html.includes(`${BASE}/email/c/x/`));
});

test('stored or posted blocks are cleaned: unknown types dropped, lengths capped', () => {
  assert.deepEqual(parseBlocks('[{"t":"evil"},{"t":"heading","text":"  Hi  "},{"t":"discount","code":"save"}]'), [{ t: 'heading', text: 'Hi' }, { t: 'discount', code: 'SAVE', note: '' }]);
  assert.deepEqual(parseBlocks('not json'), []);
  const long = parseBlocks(JSON.stringify([{ t: 'heading', text: 'x'.repeat(500) }]))[0] as { text: string };
  assert.equal(long.text.length, 150);
  const f = { 'b0.t': 'text', 'b0.text': 'A', 'b1.t': 'divider', 'b3.t': 'text' };
  assert.deepEqual(blocksFromForm(f), [{ t: 'text', text: 'A' }, { t: 'divider' }]);
});

test('editor buttons add, move and remove blocks', () => {
  const two: Block[] = [{ t: 'heading', text: 'A' }, { t: 'divider' }];
  assert.deepEqual(applyOp(two, 'add:button').blocks.at(-1), { t: 'button', label: 'Shop now', href: '/shop' });
  assert.deepEqual(applyOp(two, 'down:0').blocks.map((b) => b.t), ['divider', 'heading']);
  assert.deepEqual(applyOp(two, 'up:1'), { blocks: [{ t: 'divider' }, { t: 'heading', text: 'A' }], focus: 0 });
  assert.equal(applyOp(two, 'remove:0').blocks.length, 1);
  assert.equal(applyOp(two, 'remove:9').blocks.length, 2);
  assert.equal(applyOp(two, 'add:script').blocks.length, 2);
});

test('Resend (Svix) webhook signatures: valid, forged, stale', async () => {
  const key = crypto.randomBytes(24);
  const secret = `whsec_${key.toString('base64')}`;
  const body = '{"type":"email.bounced"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', key).update(`msg_1.${ts}.${body}`).digest('base64');
  const h = { id: 'msg_1', timestamp: ts, signature: `v1,bogus v1,${sig}` };
  assert.equal(await svixVerify(secret, h, body), true);
  assert.equal(await svixVerify(secret, h, body + ' '), false);
  assert.equal(await svixVerify(secret, { ...h, signature: `v1,${sig.slice(1)}x` }, body), false);
  assert.equal(await svixVerify(secret, h, body, Number(ts) + 3600), false);
  assert.equal(await svixVerify('', h, body), false);
});

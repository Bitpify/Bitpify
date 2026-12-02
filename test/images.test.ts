// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageSrcSet, pickFormat, snapWidth, IMAGE_WIDTHS, SIZES } from '../src/core/images';

test('snapWidth rounds up to an allowed width and refuses junk', () => {
  assert.equal(snapWidth('100'), 320);
  assert.equal(snapWidth('320'), 320);
  assert.equal(snapWidth('321'), 640);
  assert.equal(snapWidth('99999'), IMAGE_WIDTHS[IMAGE_WIDTHS.length - 1]);
  for (const bad of ['0', '-5', 'abc', '', '1e3', '12.5', undefined, null]) assert.equal(snapWidth(bad), null, String(bad));
});

test('pickFormat prefers AVIF, then WebP, and leaves GIFs alone', () => {
  assert.equal(pickFormat('image/avif,image/webp,*/*', 'png'), 'image/avif');
  assert.equal(pickFormat('image/webp,*/*', 'jpg'), 'image/webp');
  assert.equal(pickFormat('*/*', 'jpg'), 'original');
  assert.equal(pickFormat(null, 'png'), 'original');
  assert.equal(pickFormat('image/webp', 'gif'), 'original');
});

test('imageSrcSet covers uploads only', () => {
  const s = imageSrcSet('/media/products/silver/0123456789abcdef.png');
  assert.equal(s.split(', ').length, IMAGE_WIDTHS.length);
  assert.ok(s.startsWith('/media/products/silver/0123456789abcdef.png?w=320 320w'));
  assert.equal(imageSrcSet('/media/products/silver/0123456789abcdef.gif'), '');
  assert.equal(imageSrcSet('/img/coin.png'), '');
  assert.equal(imageSrcSet(''), '');
});
test('uploads get a srcset at the four widths; site paths and GIFs stay plain', () => {
  assert.equal(imageSrcSet('/media/theme/abc.jpg'), '/media/theme/abc.jpg?w=320 320w, /media/theme/abc.jpg?w=640 640w, /media/theme/abc.jpg?w=960 960w, /media/theme/abc.jpg?w=1280 1280w');
  assert.equal(imageSrcSet('/products/coin.png'), '');
  assert.equal(imageSrcSet('/media/theme/anim.gif'), '');
});

test('sizes match the theme layout: 860px mobile cutoff and a capped page width', () => {
  for (const k of ['card', 'gallery', 'half', 'column'] as const) {
    assert.match(SIZES[k], /\(min-width: 860px\)/, k);
    assert.match(SIZES[k], /^\(min-width: 1600px\) \d+px/, `${k} is capped above the widest page`);
  }
  assert.equal(SIZES.hero, '100vw');
});

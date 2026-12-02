// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, PRESET_ID_RE } from '../src/theme/presets.ts';
import { LIMITS, normalizeTheme, SECTIONS } from '../src/theme/schema.ts';

const settings = { store_name: 'Example Mint', announcement: '', contact_email: 'shop@example.com' };

test('every built-in theme is valid and within the size limit', () => {
  for (const p of PRESETS) {
    assert.match(p.id, PRESET_ID_RE);
    const t = p.build(settings);
    assert.deepEqual(normalizeTheme(JSON.parse(JSON.stringify(t)), t), t, p.id);
    assert.ok(JSON.stringify(t).length < LIMITS.json, `${p.id} is too large`);
    for (const nodes of Object.values(t.groups)) for (const n of nodes) assert.ok(SECTIONS[n.type], `${p.id}: unknown section ${n.type}`);
  }
});

test('each page a theme creates has its template, and its menu links resolve', () => {
  for (const p of PRESETS) {
    const t = p.build(settings);
    for (const pg of p.pages) {
      assert.match(pg.handle, /^[a-z0-9-]{1,80}$/);
      assert.ok(t.pageTemplates.some((x) => x.id === pg.template), `${p.id}: template ${pg.template}`);
      assert.ok(t.groups[`page-${pg.template}`]?.some((n) => n.type === 'page-content'), `${p.id}: page-${pg.template} has its main section`);
    }
    const header = t.groups.header.find((n) => n.type === 'header')!;
    const handles = new Set(p.pages.map((x) => `/pages/${x.handle}`));
    for (const l of header.settings.menu as { url: string }[]) if (l.url.startsWith('/pages/') && p.id !== 'shop') assert.ok(handles.has(l.url), `${p.id}: ${l.url}`);
  }
});

test('Launch sells nothing, leads with a hero and collects a tagged waitlist', () => {
  const t = PRESETS.find((p) => p.id === 'launch')!.build(settings);
  const header = t.groups.header.find((n) => n.type === 'header')!;
  assert.equal(header.settings.show_cart, false);
  assert.equal(t.groups.home[0].type, 'hero');
  assert.equal(t.groups.home.find((n) => n.type === 'newsletter')?.settings.tag, 'waitlist');
  assert.equal(t.groups.home[0].settings.heading, 'Example Mint is almost here');
});

test('built-in themes ship no pictures and name no other platform', () => {
  const text = JSON.stringify(PRESETS.map((p) => [p.build(settings), p.pages]));
  assert.doesNotMatch(text, /"\/site\//);
  assert.doesNotMatch(text, /shopify/i);
});

test('every theme has a password page template, even one made before it existed', () => {
  for (const p of PRESETS) {
    const t = p.build(settings);
    assert.equal(t.groups.password?.[0]?.type, 'password-main', p.id);
  }
  const shop = PRESETS[0].build(settings);
  const old = JSON.parse(JSON.stringify(shop));
  delete old.groups.password;
  const launch = PRESETS.find((p) => p.id === 'launch')!.build(settings);
  const bare = JSON.parse(JSON.stringify(launch));
  delete bare.groups.password;
  assert.deepEqual(normalizeTheme(old, shop).groups.password.map((n) => n.type), ['password-main'], 'a saved theme without the template gets it');
  assert.deepEqual(normalizeTheme(bare, bare).groups.password.map((n) => n.type), ['password-main'], 'a base without the template still gets the section');
  // Only sections that make sense without a header and a shop: no product grid on the password page.
  const tried = normalizeTheme({ ...old, groups: { ...old.groups, password: [{ id: 'x', type: 'featured-products', settings: {} }, { id: 'y', type: 'rich-text', settings: {} }] } }, shop);
  assert.deepEqual(tried.groups.password.map((n) => n.type), ['password-main', 'rich-text']);
});

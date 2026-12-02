// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySettings, DEFAULT_SETTINGS } from '../src/lib/settings.ts';
import { LIMITS } from '../src/core/orderLimits.ts';
import { SHOP_TZ, STORE_DESCRIPTION, FILE_SHOP_TZ, FILE_STORE_DESCRIPTION } from '../src/core/store.ts';

const FILE = { ...LIMITS };

test('saved settings become the live values the shared code reads', () => {
  applySettings({ ...DEFAULT_SETTINGS, time_zone: 'Europe/Kyiv', store_description: '  Hello  ', max_per_piece: 3, max_open_orders: 4, orders_per_ip_hour: 7 });
  assert.equal(SHOP_TZ, 'Europe/Kyiv');
  assert.equal(STORE_DESCRIPTION, 'Hello');
  assert.deepEqual({ ...LIMITS }, { maxPerPiece: 3, maxOpenOrdersPerEmail: 4, maxOrdersPerIpPerHour: 7 });
});

test('a value outside its range or an unknown zone keeps the file default (a limit cannot be switched off)', () => {
  applySettings({ ...DEFAULT_SETTINGS, time_zone: 'Mars/Olympus', store_description: '', max_per_piece: 0, max_open_orders: -1, orders_per_ip_hour: 100000 });
  assert.equal(SHOP_TZ, FILE_SHOP_TZ);
  assert.equal(STORE_DESCRIPTION, FILE_STORE_DESCRIPTION);
  assert.deepEqual({ ...LIMITS }, FILE);
  applySettings({ ...DEFAULT_SETTINGS, max_per_piece: Number('x') });
  assert.deepEqual({ ...LIMITS }, FILE);
});

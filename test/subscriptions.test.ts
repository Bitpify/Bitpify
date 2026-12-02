// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addInterval, createSubscriptionId, intervalLabel, parsePlanForm, planDiscountCents, planLabel, statusText, SUB_ID_RE,
} from '../src/core/subscriptions.ts';

const at = (iso: string) => Date.parse(iso);

test('weeks add whole weeks', () => {
  assert.equal(addInterval(at('2026-01-01T10:00:00Z'), 'week', 2), at('2026-01-15T10:00:00Z'));
});

test('months are calendar months, clamped to the last day', () => {
  assert.equal(addInterval(at('2026-01-31T09:30:00Z'), 'month', 1), at('2026-02-28T09:30:00Z'));
  assert.equal(addInterval(at('2028-01-31T09:30:00Z'), 'month', 1), at('2028-02-29T09:30:00Z'));
  assert.equal(addInterval(at('2026-11-15T00:00:00Z'), 'month', 3), at('2027-02-15T00:00:00Z'));
  assert.equal(addInterval(at('2026-03-31T00:00:00Z'), 'month', 1), at('2026-04-30T00:00:00Z'));
});

test('an out-of-range count is clamped, never zero (no renewal loop)', () => {
  const t = at('2026-01-01T00:00:00Z');
  assert.equal(addInterval(t, 'week', 0), t + 7 * 86400_000);
  assert.equal(addInterval(t, 'month', 99), at('2027-01-01T00:00:00Z'));
});

test('the saving rounds down and is capped at 50%', () => {
  assert.equal(planDiscountCents(999, 10), 99);
  assert.equal(planDiscountCents(1000, 0), 0);
  assert.equal(planDiscountCents(1000, 90), 500);
  assert.equal(planDiscountCents(-5, 10), 0);
});

test('labels read naturally', () => {
  assert.equal(intervalLabel('week', 1), 'Every week');
  assert.equal(intervalLabel('month', 2), 'Every 2 months');
  assert.equal(planLabel({ interval: 'month', interval_count: 1, discount_pct: 10 }), 'Every month, save 10%');
  assert.equal(planLabel({ interval: 'week', interval_count: 2, discount_pct: 0 }), 'Every 2 weeks');
  assert.equal(statusText('paused', 'unpaid'), 'Paused: a renewal wasn’t paid');
  assert.equal(statusText('pending', ''), 'Waiting for the first payment');
});

test('the plan form refuses bad values with the field to point at', () => {
  assert.deepEqual(parsePlanForm({ interval: 'month', interval_count: '2', discount_pct: '' }), { interval: 'month', count: 2, pct: 0 });
  assert.deepEqual(parsePlanForm({ interval: 'day', interval_count: '1' }), { error: 'Choose weeks or months.', field: 'interval' });
  assert.equal((parsePlanForm({ interval: 'week', interval_count: '13' }) as any).field, 'interval_count');
  assert.equal((parsePlanForm({ interval: 'week', interval_count: '1.5' }) as any).field, 'interval_count');
  assert.equal((parsePlanForm({ interval: 'week', interval_count: '1', discount_pct: '51' }) as any).field, 'discount_pct');
});

test('subscription ids are random and well-formed', () => {
  const a = createSubscriptionId(), b = createSubscriptionId();
  assert.match(a, SUB_ID_RE);
  assert.notEqual(a, b);
});

// Every group of integration keys has a place on the settings page: a group left out can't be filled in by anyone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SECRET_GROUPS } from '../src/lib/secrets.ts';

test('each key group is listed once in the settings page cards', () => {
  const src = readFileSync(new URL('../src/routes/admin/settings.tsx', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('const KEY_CATEGORIES'), src.indexOf('\n];', src.indexOf('const KEY_CATEGORIES')));
  const listed = [...block.matchAll(/groups: \[([^\]]*)\]/g)].flatMap((m) => [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!));
  assert.deepEqual([...listed].sort(), SECRET_GROUPS.map((g) => g.id).sort());
});

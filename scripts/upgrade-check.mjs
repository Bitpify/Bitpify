#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// npm run upgrade:check: run it after `git pull && npm ci`, before `migrations apply` and `deploy` (README, Upgrading).
// Reads only. It says which version is deployed, which migrations `wrangler d1 migrations apply` will run, and which
// CHANGELOG sections you are crossing; it refuses (exit 1) when a migration needs a manual step or the database is
// ahead of this code. Exit 2: it could not check.
//
//   npm run upgrade:check                      # the remote database and PUBLIC_URL from wrangler.toml
//   npm run upgrade:check -- --local           # the local `wrangler dev` database
//   npm run upgrade:check -- --config wrangler.prod.toml --url https://shop.example.com
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { changelogBetween, compare, manualSteps, migrationFiles, plan, readConfig, rowsOf } from './upgrade-lib.mjs';

const args = process.argv.slice(2);
const fail = (s) => { process.stderr.write(`upgrade:check: ${s}\n`); process.exit(2); };
const opt = (k) => {
  const i = args.indexOf(k);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) fail(`${k} needs a value.`);
  return v;
};
const local = args.includes('--local');
const config = opt('--config') ?? ['wrangler.toml', 'wrangler.jsonc', 'wrangler.json'].find((f) => existsSync(f)) ?? 'wrangler.toml';
const say = (s = '') => process.stdout.write(`${s}\n`);

if (!existsSync(config)) fail(`no wrangler.toml, wrangler.jsonc or wrangler.json here. Run this in your Bitpify folder, or pass --config <file>.`);
let w;
try { w = readConfig(config, readFileSync(config, 'utf8')); } catch (e) { fail(`could not read ${config}: ${e.message}`); }
if (!w.database) fail(`no D1 database bound as DB in ${config}.`);
if (!w.nodejsCompat) say(`Warning:   ${config} does not set compatibility_flags = ["nodejs_compat"]. Bitpify needs it from 1.4.0: add it before you deploy, or the build stops.`);
const url = opt('--url')?.replace(/\/+$/, '') ?? w.url;
const code = JSON.parse(readFileSync('package.json', 'utf8')).version;

// 1. The deployed version, from /health (CORE_VERSION; null when the host did not set it).
let deployed = null;
if (!local && url && /^https?:\/\//.test(url)) {
  try {
    const r = await fetch(`${url}/health`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    const v = (await r.json().catch(() => ({}))).version;
    // Free text the host set: keep it printable and short.
    deployed = typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').slice(0, 80) || null : null;
    say(`Deployed:  ${deployed ?? 'unknown (CORE_VERSION is not set)'} at ${url}`);
  } catch (e) {
    say(`Deployed:  unknown (${url}/health did not answer: ${e.message})`);
  }
}
say(`This code: ${code}`);

// 2. What `migrations apply` will run. d1_migrations is wrangler's own table; it does not exist on a new database.
let applied = [];
try {
  // Wrangler's own JS run by this node, with no shell in between: every argument arrives as it is, on Windows too.
  const req = createRequire(join(process.cwd(), 'package.json'));
  const bin = join(dirname(req.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
  const out = execFileSync(process.execPath, [bin, 'd1', 'execute', w.database, local ? '--local' : '--remote', '--config', config, '--json', '--command', `SELECT name FROM ${w.migrationsTable} ORDER BY id`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
  applied = rowsOf(JSON.parse(out.slice(out.indexOf('[')))).map((r) => r.name).filter((n) => typeof n === 'string');
} catch (e) {
  const msg = `${e.stdout ?? ''}${e.stderr ?? ''}${e.message ?? ''}`;
  if (!new RegExp(`no such table: ${w.migrationsTable}`, 'i').test(msg)) fail(`could not read the applied migrations from ${w.database}${local ? ' (local)' : ''}.\n${msg.trim().split('\n').slice(-5).join('\n')}`);
}
let files;
try { files = migrationFiles(readdirSync(w.migrationsDir)); } catch { fail(`the migrations folder ${w.migrationsDir} was not found. Run this in your Bitpify folder.`); }
const { pending, unknown } = plan(files, applied);

let refuse = false;
if (unknown.length) {
  refuse = true;
  say(`\nThe database has ${unknown.length} migration(s) this code does not know: ${unknown.join(', ')}`);
  say('It is ahead of this checkout. Do not deploy older code over it: check out the version it was upgraded to.');
}
say(`\nMigrations: ${applied.length} applied, ${pending.length} to apply${pending.length ? ':' : '.'}`);
for (const f of pending) {
  const steps = manualSteps(readFileSync(join(w.migrationsDir, f), 'utf8'));
  say(`  ${f}${steps.length ? '  ← needs a manual step' : ''}`);
  for (const s of steps) { say(`      ${s}`); refuse = true; }
}

// 3. The CHANGELOG sections being crossed.
const order = compare(deployed, code);
if (order === 1) { refuse = true; say(`\nThe deployed version ${deployed} is newer than this code (${code}). Pull first.`); }
if (order === -1 && existsSync('CHANGELOG.md')) {
  const parts = changelogBetween(readFileSync('CHANGELOG.md', 'utf8'), deployed, code);
  const major = Number(String(code).split('.')[0]) > Number(String(deployed).replace(/^v/, '').split('.')[0]);
  say(`\nYou are crossing ${parts.length} release(s)${major ? ', including a new major version: read its upgrade notes' : ''}. Read each before you deploy:`);
  for (const p of parts) say(`  ${p.split('\n')[0].replace(/^## /, '')}`);
}

if (refuse) {
  say('\nNot ready: deal with the points above, then run this again.');
  process.exit(1);
}
say(`\nReady. Next:${local ? "" : `\n  npx wrangler d1 time-travel info ${w.database}`}${pending.length ? `\n  npx wrangler d1 migrations apply ${w.database} ${local ? '--local' : '--remote'}` : ''}\n  npx wrangler deploy`);

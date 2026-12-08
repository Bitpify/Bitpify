// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Pure helpers for scripts/upgrade-check.mjs (tested in test/upgrade-check.test.ts). No I/O here.

/** A migration that needs more than `wrangler d1 migrations apply` says so in a header line: `-- upgrade: <what to do>`. */
export const MARKER = /^--\s*upgrade:\s*(.+)$/gim;

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The D1 database bound as DB, and PUBLIC_URL, from wrangler.toml. Only what the checker needs; not a TOML parser. */
export function readWrangler(text) {
  const blocks = text.split(/^\s*\[\[d1_databases\]\]\s*$/m).slice(1).map((b) => b.split(/^\s*\[/m)[0]);
  const field = (b, k) => b.match(new RegExp(`^\\s*${k}\\s*=\\s*"([^"]*)"`, 'm'))?.[1];
  const db = blocks.find((b) => field(b, 'binding') === 'DB');
  const database = db ? field(db, 'database_name') : undefined;
  const dir = (db && field(db, 'migrations_dir')) || 'migrations';
  const url = text.match(/^\s*PUBLIC_URL\s*=\s*"(https?:\/\/[^"]+)"/m)?.[1];
  return { database: database && NAME.test(database) ? database : undefined, migrationsDir: dir, url: url?.replace(/\/+$/, '') };
}

/** Migration files in apply order. */
export const migrationFiles = (names) => names.filter((n) => /^\d{4}_[A-Za-z0-9_-]+\.sql$/.test(n)).sort();

/**
 * What `migrations apply` will do: the files not yet in d1_migrations, in order. `unknown` lists rows applied in the
 * database with no file here: the database is ahead of this code (a downgrade, or the wrong checkout).
 */
export function plan(files, applied) {
  const done = new Set(applied);
  const have = new Set(files);
  return { pending: files.filter((f) => !done.has(f)), unknown: applied.filter((a) => !have.has(a)) };
}

/** The `-- upgrade:` lines of one migration file. */
export const manualSteps = (sql) => [...sql.matchAll(MARKER)].map((m) => m[1].trim());

const parse = (v) => {
  const m = String(v ?? '').trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
/** -1, 0 or 1; null when either is not a x.y.z version (CORE_VERSION is free text: a commit is fine). */
export function compare(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/** CHANGELOG sections newer than `from` up to and including `to` (newest first), with their headings. */
export function changelogBetween(changelog, from, to) {
  const parts = changelog.split(/^(?=## )/m).filter((p) => p.startsWith('## '));
  return parts.filter((p) => {
    const v = p.match(/^## \[?v?(\d+\.\d+\.\d+)/)?.[1];
    if (!v) return false;
    const afterFrom = from == null || compare(v, from) === 1;
    const upToTo = to == null || compare(v, to) !== 1;
    return afterFrom && upToTo;
  }).map((p) => p.trimEnd());
}

/** The rows of `wrangler d1 execute --json`, whatever the wrapper looks like. */
export function rowsOf(json) {
  const out = [];
  for (const r of Array.isArray(json) ? json : [json]) if (r && Array.isArray(r.results)) out.push(...r.results);
  return out;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Pure helpers for scripts/upgrade-check.mjs (tested in test/upgrade-check.test.ts). No I/O here.

/** A migration that needs more than `wrangler d1 migrations apply` says so in a header line: `-- upgrade: <what to do>`. */
export const MARKER = /^--[ \t]*upgrade:[ \t]*(.*)$/gim;

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The D1 database bound as DB, and PUBLIC_URL, from wrangler.toml. Only what the checker needs; not a TOML parser. */
export function readWrangler(text) {
  const blocks = text.split(/^\s*\[\[d1_databases\]\]\s*$/m).slice(1).map((b) => b.split(/^\s*\[/m)[0]);
  const field = (b, k) => b.match(new RegExp(`^\\s*${k}\\s*=\\s*"([^"]*)"`, 'm'))?.[1];
  const db = blocks.find((b) => field(b, 'binding') === 'DB');
  const database = db ? field(db, 'database_name') : undefined;
  const dir = (db && field(db, 'migrations_dir')) || 'migrations';
  const table = (db && field(db, 'migrations_table')) || 'd1_migrations';
  // PUBLIC_URL from the top-level [vars] only, not an [env.*.vars] table of another environment.
  const vars = text.split(/^\s*\[vars\]\s*$/m)[1]?.split(/^\s*\[/m)[0] ?? '';
  const url = vars.match(/^\s*PUBLIC_URL\s*=\s*"(https?:\/\/[^"]+)"/m)?.[1];
  // Top-level compatibility_flags only (before the first [table]).
  const top = text.split(/^\s*\[/m)[0];
  const flags = top.match(/^\s*compatibility_flags\s*=\s*\[([^\]]*)\]/m)?.[1] ?? '';
  return clean(database, dir, table, url, /"nodejs_compat(?:_v2)?"/.test(flags));
}

const clean = (database, dir, table, url, nodejsCompat) => ({
  database: typeof database === 'string' && NAME.test(database) ? database : undefined,
  migrationsDir: typeof dir === 'string' && dir ? dir : 'migrations',
  migrationsTable: typeof table === 'string' && NAME.test(table) ? table : 'd1_migrations',
  url: typeof url === 'string' && /^https?:\/\//.test(url) ? url.replace(/\/+$/, '') : undefined,
  /** The `nodejs_compat` flag, which Bitpify needs from 1.4.0 (languages use AsyncLocalStorage). */
  nodejsCompat: nodejsCompat === true,
});

/** JSON with comments and trailing commas, as wrangler.jsonc allows. Strings are kept as they are (a URL's // too). */
export function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** The same fields from wrangler.jsonc or wrangler.json (the Deploy to Cloudflare template ships wrangler.jsonc). */
export function readWranglerJson(text) {
  const j = parseJsonc(text);
  const db = Array.isArray(j?.d1_databases) ? j.d1_databases.find((d) => d?.binding === 'DB') : undefined;
  const flags = Array.isArray(j?.compatibility_flags) ? j.compatibility_flags : [];
  return clean(db?.database_name, db?.migrations_dir, db?.migrations_table, j?.vars?.PUBLIC_URL, flags.includes('nodejs_compat') || flags.includes('nodejs_compat_v2'));
}

/** Pick the reader by file name. */
export const readConfig = (name, text) => (/\.jsonc?$/i.test(name) ? readWranglerJson(text) : readWrangler(text));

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
export const manualSteps = (sql) => [...sql.matchAll(MARKER)].map((m) => m[1].trim() || 'a manual step: read this migration\'s header');

const parse = (v) => {
  const m = String(v ?? '').trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? 0 : 1] : null;
};
/** -1, 0 or 1; null when either is not a x.y.z version (CORE_VERSION is free text: a commit is fine). */
export function compare(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  // A pre-release (1.3.0-rc.1) comes before its release; two pre-releases of one version compare equal.
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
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

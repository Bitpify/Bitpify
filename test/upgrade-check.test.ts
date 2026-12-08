// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// npm run upgrade:check (scripts/upgrade-check.mjs): the pure parts, and the 1.x promise that no migration needs a
// step beyond `wrangler d1 migrations apply`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
// @ts-ignore: a plain .mjs script with no type declarations
import { changelogBetween, compare, manualSteps, migrationFiles, plan, readConfig, readWrangler, rowsOf } from "../scripts/upgrade-lib.mjs";

test("reads the DB binding and PUBLIC_URL from wrangler.toml", () => {
  const w = readWrangler(readFileSync("wrangler.example.toml", "utf8"));
  assert.deepEqual(w, { database: "bitpify", migrationsDir: "migrations", migrationsTable: "d1_migrations", url: "https://shop.example.com", nodejsCompat: true });
  const two = `[[d1_databases]]\nbinding = "OTHER"\ndatabase_name = "x"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "my-shop"\n[vars]\nPUBLIC_URL = "https://a.example.com/"\n`;
  assert.deepEqual(readWrangler(two), { database: "my-shop", migrationsDir: "migrations", migrationsTable: "d1_migrations", url: "https://a.example.com", nodejsCompat: false });
  assert.equal(readWrangler(`[[d1_databases]]\nbinding = "DB"\ndatabase_name = "x; rm -rf /"\n`).database, undefined, "a name that isn't a plain name is refused");
  assert.equal(readWrangler("").database, undefined);
  const envs = `[[d1_databases]]\nbinding = "DB"\ndatabase_name = "s"\n[env.staging.vars]\nPUBLIC_URL = "https://staging.example.com"\n[vars]\nPUBLIC_URL = "https://shop.example.com"\n`;
  assert.equal(readWrangler(envs).url, "https://shop.example.com", "the top-level [vars], not another environment's");
  assert.equal(readWrangler(`compatibility_flags = ["nodejs_compat"]\n[[d1_databases]]\nbinding = "DB"\n`).nodejsCompat, true);
  assert.equal(readWrangler(`[env.x]\ncompatibility_flags = ["nodejs_compat"]\n`).nodejsCompat, false, "another environment's flags do not count");
  assert.equal(readConfig("w.jsonc", `{ "compatibility_flags": ["nodejs_compat_v2"] }`).nodejsCompat, true);
});

test("reads the Deploy to Cloudflare template's wrangler.jsonc", () => {
  assert.deepEqual(readConfig("wrangler.jsonc", readFileSync("deploy/wrangler.jsonc", "utf8")), { database: "bitpify", migrationsDir: "migrations", migrationsTable: "d1_migrations", url: undefined, nodejsCompat: true });
  const j = `{ // c\n "vars": { "PUBLIC_URL": "https://b.example.com/", }, /* block */\n "d1_databases": [{ "binding": "DB", "database_name": "s-shop", "migrations_table": "mig", },],\n}`;
  assert.deepEqual(readConfig("x.jsonc", j), { database: "s-shop", migrationsDir: "migrations", migrationsTable: "mig", url: "https://b.example.com", nodejsCompat: false }, "comments, trailing commas, // inside a string");
});

test("plans the pending migrations and spots a database ahead of the code", () => {
  const files = migrationFiles(["0002_b.sql", "README.md", "0001_a.sql", "0003_c.sql"]);
  assert.deepEqual(files, ["0001_a.sql", "0002_b.sql", "0003_c.sql"]);
  assert.deepEqual(plan(files, ["0001_a.sql"]), { pending: ["0002_b.sql", "0003_c.sql"], unknown: [] });
  assert.deepEqual(plan(files, []), { pending: files, unknown: [] }, "a new database");
  assert.deepEqual(plan(files, ["0001_a.sql", "0002_b.sql", "0003_c.sql", "0004_d.sql"]), { pending: [], unknown: ["0004_d.sql"] });
});

// For 2.0 (a major version may need a manual step): relax the last check to migrations shipped before 2.0.
test("finds manual steps, and no shipped migration has one (the 1.x promise)", () => {
  assert.deepEqual(manualSteps("-- upgrade: run x first\n-- Upgrade:  then y \nSELECT 1; -- upgrade: not a header? still a line start only\n"), ["run x first", "then y"]);
  assert.deepEqual(manualSteps("-- Upgrading notes are fine\nALTER TABLE t ADD c;"), []);
  assert.deepEqual(manualSteps("-- upgrade:\nALTER TABLE t ADD c;"), ["a manual step: read this migration's header"], "a bare marker still stops, without taking the next line");
  for (const f of migrationFiles(readdirSync("migrations")))
    assert.deepEqual(manualSteps(readFileSync(`migrations/${f}`, "utf8")), [], `${f} needs a manual step: that only comes with a new major version`);
});

test("compares versions and picks the CHANGELOG sections crossed", () => {
  assert.equal(compare("1.2.0", "1.10.0"), -1);
  assert.equal(compare("v2.0.0", "1.9.9"), 1);
  assert.equal(compare("1.2.0", "1.2.0"), 0);
  assert.equal(compare("abc1234", "1.2.0"), null, "a commit as CORE_VERSION");
  assert.equal(compare(null, "1.2.0"), null);
  assert.equal(compare("1.3.0-rc.1", "1.3.0"), -1, "a pre-release comes before its release");
  assert.equal(compare("1.3.0", "1.3.0-rc.1"), 1);
  const log = "# Changelog\n\n## Unreleased\n\nx\n\n## 1.2.0 — 2026-12-08\n\nb\n\n## 1.1.0 — 2026-12-07\n\na\n\n## 1.0.0\n\nz\n";
  assert.deepEqual(changelogBetween(log, "1.0.0", "1.2.0").map((p: string) => p.split("\n")[0]), ["## 1.2.0 — 2026-12-08", "## 1.1.0 — 2026-12-07"]);
  assert.deepEqual(changelogBetween(log, "1.2.0", "1.2.0"), []);
  const real = changelogBetween(readFileSync("CHANGELOG.md", "utf8"), "1.0.0", JSON.parse(readFileSync("package.json", "utf8")).version);
  assert.ok(real.length >= 1 && real.every((p: string) => /^## \d+\.\d+\.\d+/.test(p)), "the real CHANGELOG headings parse");
});

test("reads the rows of wrangler's JSON output", () => {
  assert.deepEqual(rowsOf([{ results: [{ name: "0001_a.sql" }], success: true }]), [{ name: "0001_a.sql" }]);
  assert.deepEqual(rowsOf({ results: [{ name: "x" }] }), [{ name: "x" }]);
  assert.deepEqual(rowsOf(null), []);
});

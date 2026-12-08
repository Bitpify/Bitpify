// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Release notes from CHANGELOG.md (scripts/release-notes.mjs, .github/workflows/release.yml).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-ignore: a plain .mjs script with no type declarations
import { releaseNotes, sectionFor, SIGN_OFF } from "../scripts/release-notes.mjs";

const log = "# Changelog\n\n## Unreleased\n\n- next\n\n## 1.3.0 — 2026-12-09\n\nSummary.\n\n### Added\n- UCP\n\n## 1.2.0 — 2026-12-08\n\n- old\n\n## 1.10.0\n\n- tricky\n";

test("takes exactly the section of that version", () => {
  assert.equal(sectionFor(log, "1.3.0"), "Summary.\n\n### Added\n- UCP");
  assert.equal(sectionFor(log, "1.2.0"), "- old");
  assert.equal(sectionFor(log, "1.1.0"), null);
  assert.equal(sectionFor(log, "1.1"), null, "1.1 does not match 1.10.0");
  assert.equal(sectionFor("## 1.4.0\n\n## 1.3.0\n", "1.4.0"), null, "an empty section is no notes");
  assert.equal(sectionFor("## 1.4.0\n\nRun:\n```bash\n## not a heading\nnpm ci\n```\nend\n\n## 1.3.0\n- x\n", "1.4.0"), "Run:\n```bash\n## not a heading\nnpm ci\n```\nend", "a ## line in a code block");
  assert.equal(sectionFor(log, "1.3.0\\"), null, "anything but x.y.z finds nothing");
  assert.equal(sectionFor("## 1.4.0\n```\nopen fence\n## 1.3.0\n- x\n", "1.4.0"), null, "an unclosed fence is refused, not run to the end of the file");
});

test("refuses a version package.json does not have, and signs off every release", () => {
  assert.match(releaseNotes(log, "1.2.0", "1.3.0").error, /package.json says 1.2.0/);
  assert.match(releaseNotes(log, "1.3.0", "1.3").error, /not a version/);
  assert.match(releaseNotes(log, "1.4.0", "1.4.0").error, /no "## 1.4.0" section/);
  const r = releaseNotes(log, "1.3.0", "1.3.0");
  assert.ok(r.notes.startsWith("Summary.") && r.notes.endsWith(`---\n${SIGN_OFF}\n`));
  assert.match(SIGN_OFF, /^Author: MrCryptHODL Coding and others\nCo-authored-by: Claude/);
});

test("the current package.json version has its CHANGELOG section", () => {
  const v = JSON.parse(readFileSync("package.json", "utf8")).version;
  assert.ok(releaseNotes(readFileSync("CHANGELOG.md", "utf8"), v, v).notes, `CHANGELOG.md needs "## ${v}"`);
});

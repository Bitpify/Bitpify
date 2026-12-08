#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Release notes for one version, from its CHANGELOG.md section (used by .github/workflows/release.yml).
//   node scripts/release-notes.mjs 1.3.0 > notes.md
// Exits 1, with the reason on stderr, when package.json is not at that version or the CHANGELOG has no section for it.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SIGN_OFF = 'Author: MrCryptHODL Coding and others\nCo-authored-by: Claude (Anthropic)';

/** The body of the `## <version>` section (heading line dropped), or null when there is none or it is empty. */
export function sectionFor(changelog, version) {
  const esc = version.replace(/\./g, '\\.');
  const parts = changelog.split(/^(?=## )/m);
  const part = parts.find((p) => new RegExp(`^## \\[?v?${esc}\\]?(\\s|$)`).test(p));
  if (!part) return null;
  const body = part.split('\n').slice(1).join('\n').trim();
  return body || null;
}

/** The full notes: the section, then the sign-off every release carries. */
export function releaseNotes(changelog, pkgVersion, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return { error: `"${version}" is not a version like 1.3.0` };
  if (pkgVersion !== version) return { error: `package.json says ${pkgVersion}, not ${version}: bump it in the release pull request first` };
  const body = sectionFor(changelog, version);
  if (!body) return { error: `CHANGELOG.md has no "## ${version}" section with notes` };
  return { notes: `${body}\n\n---\n${SIGN_OFF}\n` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const version = String(process.argv[2] ?? '').replace(/^v/, '');
  const r = releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), JSON.parse(readFileSync('package.json', 'utf8')).version, version);
  if (r.error) { process.stderr.write(`release-notes: ${r.error}\n`); process.exit(1); }
  process.stdout.write(r.notes);
}

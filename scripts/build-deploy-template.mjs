#!/usr/bin/env node
// Builds the tree of the Deploy to Cloudflare template repository from this checkout.
//
//   node scripts/build-deploy-template.mjs <new empty output directory>
//
// The template is this repository's tracked files, minus what a deployer must not inherit
// (the docs site, CI, CLA and review workflows, agent and review rules, the tests and their config, the local-test .dev.vars.example, wrangler.example.toml),
// plus the files in deploy/: a wrangler.jsonc, a production .dev.vars.example (the form fields),
// a patch for package.json (deploy script and field help) and a short README. See docs/deploy-button.md.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv[2];
if (!outArg) { console.error('usage: node scripts/build-deploy-template.mjs <output directory>'); process.exit(2); }
const out = resolve(outArg);
if (existsSync(out) && readdirSync(out).length > 0) { console.error(`${out} is not empty`); process.exit(2); }

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const EXCLUDED = [/^\.github\//, /^deploy\//, /^CLAUDE\.md$/, /^CLA\.md$/, /^test\//, /^wrangler\.test\.toml$/, /^tsconfig\.test\.json$/, /^scripts\/build-deploy-template\.mjs$/, /^REVIEW\.md$/, /^scripts\/claude-review/, /^\.dev\.vars\.example$/, /^wrangler\.example\.toml$/, /^README\.md$/, /^website\//];
const files = git('ls-files', '-z').split('\0').filter((f) => f && !EXCLUDED.some((re) => re.test(f)));

for (const f of files) {
  mkdirSync(dirname(join(out, f)), { recursive: true });
  copyFileSync(join(root, f), join(out, f));
}

// A null in the patch removes the key (a script the template cannot run).
const merge = (target, patch) => {
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new Error(`refusing key ${k} in package-patch.json`);
    if (v === null) delete target[k];
    else target[k] = v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' ? merge(target[k], v) : v;
  }
  return target;
};
const sha = git('rev-parse', 'HEAD').trim();
const pkg = merge(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), JSON.parse(readFileSync(join(root, 'deploy/package-patch.json'), 'utf8')));
// The form links to the key generator at the commit this template is built from, not at a branch that can change.
const pinned = `${JSON.stringify(pkg, null, 2)}\n`.replaceAll('/blob/main/docs/key-generator.html', `/blob/${sha}/docs/key-generator.html`);
writeFileSync(join(out, 'package.json'), pinned);

// The neutral shop replaces the example shop (and takes its address from the form).
copyFileSync(join(root, 'deploy/store.config.ts'), join(out, 'store.config.ts'));
copyFileSync(join(root, 'deploy/wrangler.jsonc'), join(out, 'wrangler.jsonc'));
copyFileSync(join(root, 'deploy/dev.vars.example'), join(out, '.dev.vars.example'));
copyFileSync(join(root, 'deploy/README.md'), join(out, 'README.md'));

const dirty = git('status', '--porcelain', '--untracked-files=no').trim() ? ' (with uncommitted changes)' : '';
writeFileSync(join(out, 'TEMPLATE_SOURCE'), `Built from https://github.com/Bitpify/Bitpify commit ${sha}${dirty}\n`);

console.log(`Template written to ${out} (${files.length} files from commit ${sha.slice(0, 7)}${dirty}).`);

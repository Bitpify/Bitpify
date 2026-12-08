# Contributing

Thanks for helping with Bitpify. The maintainer is **MrCryptHODL**, trading as Bitpify.com.

Bitpify is licensed [AGPL-3.0-only](LICENSE). Your `store.config.ts`, your `public/` files and your shop data stay yours; patches to the application do not.

This project does not use a Developer Certificate of Origin. A pull request needs no `Signed-off-by` line.

## Contributor License Agreement

The open-source project stays AGPL-3.0-only. The maintainers also plan a paid hosted service at Bitpify.com, and they may ship the same code under a commercial license. A Contributor License Agreement is what makes that possible without taking your copyright. You keep the copyright in what you write. You grant the maintainers a copyright and patent license that includes relicensing and sublicensing, including under proprietary and commercial terms. People who receive the public project still receive it under the AGPL. The text is [CLA.md](CLA.md).

[CLA.md](CLA.md) is a draft. It is pending legal review and is not in force until the maintainers remove the draft notice. The CLA Assistant check stays skipped until the maintainers switch it on, so no pull request is blocked on it yet. A signature posted while that notice is up is not treated as binding. If review changes the text, you sign the revised agreement.

When the agreement is in force, sign on the pull request by commenting this phrase and nothing else:

```text
I have read the CLA Document and I hereby sign the CLA
```

The comment has to match exactly. The workflow stores the signature in `signatures/cla.json` on the branch `cla-signatures`. To run the check again, comment `recheck`.

These accounts are not asked to sign: `dependabot[bot]`, `github-actions[bot]`, `cursoragent`, `MrCryptHODL` and `1hodlclub`. `cursoragent` is the GitHub account on commits from Cursor cloud agents. `MrCryptHODL` is the maintainer's public account and `1hodlclub` is the account that owns the Bitpify organization, also the maintainer's. If the maintainer uses another GitHub login, that login is added to the allowlist in [`.github/workflows/cla.yml`](.github/workflows/cla.yml).

If you are contributing for an employer or another organization, read the entity section of [CLA.md](CLA.md) before you post the phrase. The signature comment stays the exact phrase above. Put the entity's legal name, and that you are allowed to bind it, in the pull request description.

## Development setup

You need Node.js 22.6 or later (`engines` in `package.json`) and npm. `npm run test:unit` runs anywhere Node does. `npm test` and `npm run demo` also need a POSIX shell and `curl` — on Windows, run them in WSL or Git Bash.

```bash
git clone https://github.com/Bitpify/Bitpify.git
cd Bitpify
npm ci
```

A local shop, with demo orders, talks only to your machine (local D1, local R2, mock BTCPay):

```bash
npm run demo
```

Open <http://127.0.0.1:8787>. The admin is at <http://127.0.0.1:8787/admin>. Sign in as `owner@example.com` / `correct horse battery`.

`npm run demo` and `npm test` run `test/reset.sh`, which copies `.dev.vars.example` to `.dev.vars` when that file is missing. `.dev.vars` and `wrangler.toml` are gitignored. Copy `wrangler.example.toml` to `wrangler.toml` only when you are deploying a shop of your own. The values in `.dev.vars.example` are for local tests; the file says not to use them in production.

Deploy steps, secrets and the project layout are in the [README](README.md).

## Tests

```bash
npm run typecheck   # tsc
npm run test:unit   # node --test, Miniflare D1
npm test            # end to end: ./test/reset.sh && node test/run.mjs
```

`npm test` needs two local ports: `8787` for `wrangler dev` and `9911` for the mock BTCPay and tracking server. It deletes `.wrangler/state` and applies the migrations to a fresh local D1. Nothing in the test run calls a real BTCPay, Resend or carrier API.

CI (`.github/workflows/ci.yml`) runs those three commands, then `npm audit --omit=dev --audit-level=high`, on every pull request. CodeQL (`.github/workflows/codeql.yml`) analyses JavaScript and TypeScript on the same pull requests. The ruleset check names are:

- `CI / Typecheck, unit and end-to-end tests`
- `CI / Dependency audit`
- `CodeQL / Analyze (javascript-typescript)`

## Pull requests

Open the pull request against `main`.

- Say what changed and why.
- If the change touches a trust boundary in [docs/threat-model.md](docs/threat-model.md), name the row it affects.
- Keep secrets, customer data and personal data out of the diff, the description and the logs. Report vulnerabilities through GitHub private vulnerability reporting, as [SECURITY.md](SECURITY.md) describes. Do not open a public issue for them.
- Behaviour changes belong in [CHANGELOG.md](CHANGELOG.md).
- Migrations only add: tables, columns with a default, indexes. One that needs anything beyond `wrangler d1 migrations apply` (a backfill script, a step between applying and deploying) starts with a `-- upgrade: <what to do>` header line, so `npm run upgrade:check` stops people at it, and it only ships with a new major version (`test/upgrade-check.test.ts` holds 1.x to that).

A pull request from a branch of this repository gets one advisory review comment from an automated reviewer (`.github/workflows/claude-review.yml`, rules in [REVIEW.md](REVIEW.md)). It is advice only (not an approval) and does not run automatically for pull requests from forks (a maintainer may start one by hand, which sends that pull request's content to the review API). The maintainers review for correctness and for the threat model. CI has to pass before merge. Once [CLA.md](CLA.md) is in force, a pull request from outside the allowlist also needs the CLA comment above.

## Releasing (maintainers)

1. A release pull request bumps `version` in `package.json` and turns `## Unreleased` into `## <version> — <date>` with a one-paragraph summary (migrations to apply, anything an upgrader must know). Merge it.
2. Actions → **Draft release** → Run workflow, with the version. It drafts the GitHub release `v<version>` on `main` from that CHANGELOG section, signed off "Author: MrCryptHODL Coding and others / Co-authored-by: Claude (Anthropic)". It refuses if `package.json` or the CHANGELOG don't match, the commit is not on `main`, or the release already exists. Pushing a tag `v<version>` (on a `main` commit) does the same.
3. Read the draft and press **Publish**. That creates the tag (if you didn't push it) and starts the deploy-template sync.

## Conduct

The [Code of Conduct](CODE_OF_CONDUCT.md) applies to issues, pull requests and any other project space.

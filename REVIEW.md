# Review instructions

Bitpify is a public, open-source (AGPL-3.0) shop that runs as one Cloudflare Worker with a D1 database. Real shops run it and take Bitcoin payments with it. Read `CLAUDE.md` for the full rules and `docs/threat-model.md` for the trust boundaries; this file says what a review must check.

## What Important means here

Reserve Important for a change that does any of these:

- Lets a payment, refund, approval or decline be applied twice, or to the wrong order. A status change must be a conditional update, and a retry or a repeated webhook must be harmless.
- Trusts something a buyer, a webhook body or a payment app controls without reading it back over the authenticated connection or checking it against what the shop recorded. A webhook is a nudge, not a source of truth.
- Weakens authentication, the owner step-up, a staff permission, a session or a rate limit, or lets a visitor reach an admin route.
- Writes a token, secret, key or password into a file, workflow, commit message, log or test snapshot.
- Adds a real name, a personal email address, a real shop domain or any customer data. Fixtures use `example.com`.
- Stores buyer data unsealed, logs it, or keeps it after an erase.
- Adds a migration that is not additive, or that cannot be applied before the new code is deployed, or that needs a manual step without a note in `CHANGELOG.md`.
- Builds SQL from input, renders unescaped input into HTML, or loosens the content security policy.
- Adds a GitHub Actions workflow that uses `pull_request_target` and checks out pull request code, or an action that is not pinned to a full commit SHA.
- Turns on or removes the CLA gate, sets `CLA_ENABLED`, or allowlists a name to make a check green.
- Puts site-specific logic into core. Core gets only generic features that are off by default.

## Always check

- A behaviour change has an entry under *Unreleased* in `CHANGELOG.md`, with a migration note if a migration is added.
- A change to a trust boundary names or adds a row in `docs/threat-model.md`.
- Documentation and website copy claim only what the code does. Check the code, not memory.
- New tests cover the failure case the change is about, not only the happy path.
- A new setting is validated on the server and is shown in `docs/settings.md` if the owner can change it.

## Do not report

- Anything `npm run typecheck`, `npm run typecheck:test` or the tests already enforce.
- Pixel-level layout opinions.

## Cap the nits

Report at most five Nits per review.

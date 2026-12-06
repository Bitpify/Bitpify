# Your Bitpify

This repository was created by the Deploy to Cloudflare button from
[Bitpify](https://github.com/Bitpify/Bitpify), a Bitcoin-only store that runs as one Cloudflare
Worker. Every push to the production branch builds, applies new database migrations and deploys.

- **First steps after the deploy:** [docs/deploy-button.md](docs/deploy-button.md).
- **What Bitpify does and how it is built:** the [Bitpify README](https://github.com/Bitpify/Bitpify#readme).
- **Source of this copy:** the file `TEMPLATE_SOURCE` names the Bitpify commit it was built from.

## Updating

This repository is a copy, not a fork, so GitHub shows no "Sync" button. Pull a new release from
the template repository, review it, and push:

```bash
git remote add upstream https://github.com/Bitpify/Bitpify-deploy.git   # once
git pull upstream main
git push
```

If git says "refusing to merge unrelated histories", your copy does not share history with the
template: copy the changed files across by hand instead. Migrations run before each deploy. A
migration that needs more than that only comes with a new major version, and the changelog says so.
Read it first.

Bitpify is licensed under AGPL-3.0-only: see [LICENSE](LICENSE). If you change it and let others
use it over a network, you must offer them your source.

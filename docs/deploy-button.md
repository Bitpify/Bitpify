# Deploy to Cloudflare (one click)

> **Status: not yet tested end to end.** The template builds, serves and creates the owner when run locally
> with the values below (see [For maintainers](#for-maintainers)); it has not yet been deployed with the real button.
> Two things are unconfirmed until it is: that Cloudflare creates the database before the migrations step on a
> first deploy, and that updating by `git pull` works in a button-made copy.

The button creates your own copy of Bitpify on your Cloudflare account, with its database and photo
storage, and deploys it. You need no command line. The form asks only for six generated keys.

> The button lives in the template repository `Bitpify/Bitpify-deploy`, which is built from this
> repository by `scripts/build-deploy-template.mjs` (see [For maintainers](#for-maintainers)).

## Before you click

1. **A Cloudflare account** with Workers, D1 and R2 available. R2 asks for a payment method even
   when you stay inside the free allowance. Check the current limits on Cloudflare's pricing pages:
   Bitpify runs a cron every minute and resizes photos with the Images binding.
2. **The keys.** Download [key-generator.html](key-generator.html) (on GitHub: *Download raw file*),
   open it in your browser and press *Generate keys*. It works offline, sends nothing anywhere and
   stores nothing. Save the six values in a password manager before you close the page: without the
   private key stored addresses cannot be read, and without the pepper every customer password is reset.

## The form

| Field | Where it comes from |
|---|---|
| `PII_SEAL_PUBLIC_KEY`, `PII_SEAL_PRIVATE_KEY`, `PII_INDEX_KEY`, `PASSWORD_PEPPER`, `ORDER_LINK_SECRET`, `ADMIN_SETUP_TOKEN` | the key generator |

Leave the rest as it is. Cloudflare is meant to create the database (`bitpify`) and the photo bucket
(`bitpify-media`), apply the migrations and deploy (see the status note above). The shop starts neutral: the name "My Shop",
no products and the stock logo.

## After the deploy

1. Open `<your address>/admin/setup` (the address is `https://bitpify.<your-account>.workers.dev`, your
   workers.dev name is under *Workers & Pages*), enter `ADMIN_SETUP_TOKEN` and choose the owner email and
   password. The shop saves the address you did this on and uses it for links, e-mails and passkeys.
   Then delete the `ADMIN_SETUP_TOKEN` secret in the Worker's settings.
2. **The admin is protected only by the Bitpify sign-in** (there is no Cloudflare Access in front of it).
   Two-step sign-in is required from the start, so after you sign in only the page for adding a passkey or an
   authenticator app opens until you have added one. You can also put your own Access application in front
   of `/admin*` and set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`. Until the owner exists, anyone who has the
   setup token can create it: delete the token as soon as you are done, and open `/admin/setup` right after the deploy.
3. **Turnstile** (Cloudflare dashboard → Turnstile → Add widget, for your shop's hostname). In the Worker,
   under *Settings → Variables and Secrets*, add `PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`,
   **both as type Secret**: a later deploy removes plain-text variables added in the dashboard. Until then
   checkout, account sign-up and password reset refuse every request.
4. **E-mail:** set the sender (for example `My Shop <shop@example.com>`) and your Resend key in the admin,
   under Settings. Set the shop's contact address there too: it starts as a placeholder.
5. Connect Bitpify Payments or BTCPay in Settings → Payments, and add the webhook it shows. Until then checkout is closed.
6. Back up the keys offline, in two places.
7. **A custom domain:** add it to the Worker (Settings → Domains & Routes), add the secret `PUBLIC_URL`
   (`https://` and no trailing slash), and add the hostname to the Turnstile widget. Passkeys made on the
   old address stop working, so keep a second way to sign in.

## Updating

The button creates a copy, not a fork. To take a new release:

```bash
git remote add upstream https://github.com/Bitpify/Bitpify-deploy.git   # once
git pull upstream main && git push
```

This works only if your copy shares history with the template. If git says "refusing to merge
unrelated histories", copy the changed files across by hand instead. Migrations run before each
deploy; a migration that needs more than that only comes with a new major version. Read
[CHANGELOG.md](../CHANGELOG.md) first.

## For maintainers

- `deploy/` holds what the template adds: `wrangler.jsonc`, `dev.vars.example` (the form fields, no
  values), `package-patch.json` (the deploy script and the help text under each field) and a short README.
  It is not at this repository's root on purpose: a `wrangler.jsonc` here would take precedence over a
  self-hoster's `wrangler.toml`.
- `npm run build:deploy-template -- <new empty directory>` writes the template tree. It leaves out
  `.github/`, agent and review files, the tests and this repository's test-only `.dev.vars.example`, and swaps
  in `deploy/store.config.ts`, a neutral shop. Its `SETUP_AFTER_DEPLOY=1` (in `deploy/wrangler.jsonc`) lets the Worker serve before the
  address, sender and Turnstile keys are set (`src/lib/setupAfterDeploy.ts`).
- `.github/workflows/deploy-template.yml` pushes the tree to the template repository when a release is
  released (not a pre-release). It does nothing until the variable `DEPLOY_TEMPLATE_REPO` is set; the secret
  `DEPLOY_TEMPLATE_TOKEN` is a fine-grained token with *Contents: read and write* on that repository only. Put it in
  an environment named `deploy-template` limited to `main` and release tags, ideally with a required reviewer.
  Each run is a new commit on top, so a copy that shares the template's history can `git pull`.
- `test/deploy-template.test.ts` fails if a value that production requires is missing from the form,
  if a field has no help text, or if the key generator makes keys the Worker would reject.
- The template carries no tests (they read files only this repository has). The form links to the key
  generator at the commit the template was built from. The workflow runs only for a release or from `main`.
- To try a template without Cloudflare: build it, link `node_modules`, put the six values in `.dev.vars`, run
  `npx wrangler d1 migrations apply DB --local` and `npx wrangler dev --local`.
- Before the first public announcement, deploy the template once on a spare Cloudflare account and walk
  through this page. Record what you find about: the order "apply migrations, then deploy" on a first deploy
  with no `database_id`; whether `git pull upstream main` works in a button-made copy; which fields the form shows.

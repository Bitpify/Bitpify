---
title: Upgrade your shop
description: Move a shop to a newer Bitpify release, check it first and roll back if needed.
---

An upgrade brings new code and sometimes new database migrations. Migrations run before the new code is deployed.

## Before you start

- Read the [changelog](https://github.com/Bitpify/Bitpify/blob/main/CHANGELOG.md) for every version you skip.
- From version 1.0, a migration that needs more than the normal apply command only comes with a new major version.
- Make a backup:

```bash
npx wrangler d1 export bitpify --remote --output=backup.sql
```

Customer details stay sealed in the export, but store the file as sensitive data. Product photos live in R2 and are not in it.

## Upgrade a self-hosted shop

1. Get the new code:

```bash
git pull && npm ci
```

2. Check what will change:

```bash
npm run upgrade:check
```

3. Note the restore point shown by this command:

```bash
npx wrangler d1 time-travel info bitpify
```

4. Apply the migrations, then deploy:

```bash
npx wrangler d1 migrations apply bitpify --remote
npx wrangler deploy
```

5. Open your shop and admin, and place a test order.

## What the check tells you

`upgrade:check` only reads. It lists the pending migrations. It shows the deployed version and the release notes you cross only if your Worker sets the `CORE_VERSION` variable.

| Exit code | Meaning |
|---|---|
| 0 | Ready |
| 1 | A migration needs a manual step, or the database or deployed version is newer than your code |
| 2 | It could not check |

It reads `wrangler.toml` or `wrangler.jsonc`. Add `--url https://shop.example.com` if your configuration has no `PUBLIC_URL`, or `--config <file>` to use another file.

## Upgrade a shop made with the button

1. Read the changelog.
2. Run:

```bash
git remote add upstream https://github.com/Bitpify/Bitpify-deploy.git   # once
git pull upstream main
git push
```

The push builds, applies migrations and deploys. This has not been fully tested in a copy made by the button. If git says "refusing to merge unrelated histories", copy the changed files across by hand. See [Deploy button](/start/deploy-button/).

## Coming from 1.12.0

- 2.0.0 adds migrations `0101` to `0104`. Apply them before you deploy.
- The orders CSV has one more column at the end, `checkout_answers`.
- API tokens you have keep the rights they had. Make a new one for the new scopes.
- If you have your own checkout page, read the [changelog](https://github.com/Bitpify/Bitpify/blob/main/CHANGELOG.md) before you add a required question or a stop rule.
- The new features stay off until you use them: [apps](/admin/apps/), [checkout questions and rules](/admin/checkout-questions/), [orders through AI assistants](/developers/ai-agents/#preparing-an-order) and the [Storefront API](/developers/storefront-api/). The [theme directory](/store/themes/#pick-a-free-theme-from-the-directory) is in the admin at once.
- Your shop asks bitpify.com for the directory when you open it, and once a day if you use apps. To turn that off, set `DIRECTORY_URL = "off"` under `[vars]` in `wrangler.toml`.

## Coming from 1.11.0

- 1.12.0 adds migrations `0098` to `0100`, and 2.0.0 adds `0101` to `0104`. Apply them before you deploy.
- Staff who bring a theme's pages along need the **Pages, blog and policies** permission too.
- New, when you want them: [your own reports](/store/reports/#build-your-own-report), [content types](/store/content-types/) and [theme files](/store/themes/#keep-move-or-share-your-theme).

## Coming from 1.10.0

- 1.11.0 adds migrations `0091` to `0097`, 1.12.0 adds `0098` to `0100`, and 2.0.0 adds `0101` to `0104`. Apply them before you deploy.
- The product CSV has a new last column, `variant_cost`.
- If you have your own storefront, its checkout must send the postal code and the delivery time before you add a local delivery rate. See the [changelog](https://github.com/Bitpify/Bitpify/blob/main/CHANGELOG.md).
- The new features stay off until you set them up: [purchase orders](/sell/purchasing/), [transfers](/sell/locations/#send-units-that-travel), [local delivery](/orders/local-delivery/), [exchanges at the counter](/sell/point-of-sale/#exchange-items), [rules](/admin/rules/) and [DHL Parcel Germany](/orders/labels-and-live-prices/).

## Coming from 1.9.0

- 1.10.0 adds migrations `0088` to `0090`, 1.11.0 adds `0091` to `0097`, 1.12.0 adds `0098` to `0100`, and 2.0.0 adds `0101` to `0104`. Apply them before you deploy.
- The orders CSV has four more columns at the end.
- If you have your own storefront, its checkout must send `market` and `duty` before you add a market or import duties. See the [changelog](https://github.com/Bitpify/Bitpify/blob/main/CHANGELOG.md).
- The new features stay off until you set them up: [markets](/sell/markets/) and [import duties](/orders/import-duties/).

## Coming from 1.8.0

- 1.9.0 adds migrations `0084` to `0087`, 1.10.0 adds `0088` to `0090`, 1.11.0 adds `0091` to `0097`, 1.12.0 adds `0098` to `0100`, and 2.0.0 adds `0101` to `0104`. Apply them before you deploy.
- Payment terms: if a program of yours reads the status `paid` as money received, make it also check `balance_due_cents` before you let a company pay later.
- The orders CSV and the products CSV each have four more columns at the end.
- The new features stay off until you set them up: [company accounts, catalogs and payment terms](/sell/business-customers/) and [minimums and case sizes](/sell/products/#minimums-and-case-sizes).

## Coming from 1.7.0

- 1.8.0 adds migrations `0080` to `0083`, 1.9.0 adds `0084` to `0087`, 1.10.0 adds `0088` to `0090`, 1.11.0 adds `0091` to `0097`, 1.12.0 adds `0098` to `0100`, and 2.0.0 adds `0101` to `0104`. Apply them before you deploy.
- Deposits: if a program of yours ships orders on the status `paid`, make it also check `balance_due_cents` before you turn them on.
- The orders CSV has two more columns at the end, and the products CSV two.
- The new features stay off until you set them up: [scheduled products, add-ons and deposits](/sell/products/) and [translated options and theme text](/store/languages/).

## Coming from 1.6.0

- 1.7.0 adds migrations `0072` to `0079`, 1.8.0 adds `0080` to `0083`, 1.9.0 adds `0084` to `0087`, 1.10.0 adds `0088` to `0090`, 1.11.0 adds `0091` to `0097`, 1.12.0 adds `0098` to `0100`, and 2.0.0 adds `0101` to `0104`. Apply them before you deploy.
- If you use Bitpify Payments, open **Settings → Payments** and check that the number of confirmations matches its dashboard. You can now choose 1 to 6.
- The example `store.config.ts` now lists international carriers. If you used the old list, tick your carriers in **Settings → Shipping and delivery → Choose carriers**.
- The orders CSV has two more columns at the end.
- An order now keeps the VAT rate and price mode it was placed with.
- The new features stay off until you set them up: [point of sale](/sell/point-of-sale/), [locations](/sell/locations/), [VAT for businesses](/orders/taxes/) and [labels](/orders/labels-and-live-prices/).

The [changelog](https://github.com/Bitpify/Bitpify/blob/main/CHANGELOG.md) has the full list.

## Coming from 1.5.0

- 1.6.0 adds migration `0071`. Apply it before you deploy.
- 1.7.0 adds migrations `0072` to `0079`, 1.8.0 adds `0080` to `0083`, 1.9.0 adds `0084` to `0087`, 1.10.0 adds `0088` to `0090`, 1.11.0 adds `0091` to `0097`, 1.12.0 adds `0098` to `0100`, and 2.0.0 adds `0101` to `0104`. Apply them before you deploy.
- If your store is password protected, note the password first: from 1.6.0 it is stored hashed and is not shown again in Online store → Preferences.

## Coming from 1.4.1 or earlier

- 1.5.0 adds migrations `0058` to `0061` and `0065` to `0070`. Numbers `0062` to `0064` are unused.
- If you have the rate-limit rule and use the contact form, add `/contact` to it.
- From 1.4.0 on, your configuration needs `compatibility_flags = ["nodejs_compat"]`.

The changelog lists the other steps for each version.

## Roll back

To return to the previous Worker version:

```bash
npx wrangler rollback
```

If you also need the old data, restore the database to your restore point:

```bash
npx wrangler d1 time-travel restore bitpify --bookmark=<restore point>
```

:::danger
A restore overwrites the database. Orders placed after the restore point are lost. Time Travel only reaches back a limited number of days, which depends on your Cloudflare plan.
:::

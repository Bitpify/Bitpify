---
title: Configuration
description: The deployment settings a developer sets for a Bitpify Worker, the secrets it needs, the local development file, and the shop settings in store.config.ts.
---

A Bitpify shop is configured in three places. The deployment settings live in `wrangler.toml` and in Cloudflare secrets. The shop's identity and payment terms live in `store.config.ts`. Most day-to-day settings are in the admin.

This page covers the first two. The template files are `wrangler.example.toml`, `.dev.vars.example` and `store.config.ts` in the repository.

## wrangler.toml

Copy `wrangler.example.toml` to `wrangler.toml`, which is git-ignored, and replace the `REPLACE_ME` values.

| Setting | Purpose |
|---|---|
| `name`, `main` | The Worker name and entry file, `src/index.tsx` |
| `DIRECTORY_URL` | The directory of apps and themes in the admin. Leave it out for bitpify.com's, give another one's address, or `off` |
| `routes` | The shop host. Add it only when you are ready to serve the shop. |
| `[[d1_databases]]` `DB` | The D1 database. Run `wrangler d1 migrations apply` with `migrations_dir = "migrations"`. |
| `[[r2_buckets]]` `MEDIA` | Optional. Product photos uploaded in the admin. |
| `[images]` `IMAGES` | Optional. Resizes photos. Remove it to turn this off. |
| `[triggers]` `crons` | `* * * * *` and `23 * * * *`. The first runs the jobs every minute, the second runs retention hourly. |
| `[alias]` | Optional. Points `bitpify-store-config` and `bitpify-themes` at your own files. |

## Variables

These go in `[vars]`. They are not secret.

| Variable | Purpose |
|---|---|
| `PUBLIC_URL` | The public address of the shop. |
| `BTCPAY_URL`, `BTCPAY_STORE_ID` | Your BTCPay Server address and store id. |
| `MAIL_FROM` | The default sender of email. The owner can change it in the admin. |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | The Cloudflare Access application that protects `/admin`. The admin refuses every request if these are missing, unless `ADMIN_WITHOUT_ACCESS` is `1`. |
| `PUBLIC_TURNSTILE_SITE_KEY` | The public Turnstile key. |
| `PII_SEAL_PUBLIC_KEY` | The public half of the customer-data key pair. |
| `ADMIN_WITHOUT_ACCESS` | `1` runs the admin without Cloudflare Access, so the Bitpify sign-in is the only gate. The deploy button and managed hosting set it. |
| `ADMIN_REQUIRE_2FA` | `1` makes every staff member add a passkey or authenticator app. The deploy button sets it. |
| `SETUP_AFTER_DEPLOY` | `1` lets the shop start before its address, sender and Turnstile keys are set. The deploy button sets it. |
| `CORE_VERSION` | Optional. The version the shop reports at `/health`. |
| `STORE_SUSPENDED` | `1` closes the shop to visitors. The admin stays open. |
| `MEDIA_QUOTA_MB`, `IMAGE_MAX_MB`, `IMAGE_UPLOAD_MAX_PX`, `IMAGE_RESIZE_ON_SERVE`, `MAX_STAFF` | Optional plan limits for hosts: storage, photo size, resizing once at upload, and staff accounts. See `docs/managed-hosting.md`. |

Do not set `DEV` in `wrangler.toml`.

## Secrets

Set them with `npx wrangler secret put NAME`. Never put them in a file in the repository. `ADMIN_CLAIM_SECRET` is only for managed hosting: it signs the link that invites the first owner.

| Secret | Needed |
|---|---|
| `PII_SEAL_PRIVATE_KEY`, `PII_INDEX_KEY` | Yes. Without them and the public key, the Worker refuses requests rather than handle plain customer data. |
| `PASSWORD_PEPPER` | Yes. Used for password hashes and to seal webhook signing secrets and keys saved in the admin. Changing it breaks all of them. |
| `TURNSTILE_SECRET_KEY` | Yes. Without it, checkout, sign-up and password reset refuse every request. |
| `ORDER_LINK_SECRET` | Yes. Signs links to order status pages. |
| `BTCPAY_API_KEY`, `BTCPAY_WEBHOOK_SECRET` | For bitcoin payments, unless you save them in Settings → Payments. |
| `RESEND_API_KEY` | For email. |
| `ADMIN_SETUP_TOKEN` | Optional. Only for `/admin/setup` when there is no Access email. |
| `NP_API_KEY`, `DHL_API_KEY`, `UKRPOSHTA_BEARER` | Optional. Live parcel tracking. |
| `ALERT_EMAIL` | Optional. Who gets order alerts by email (up to five addresses, or `off`). Empty: every owner account. Needs `RESEND_API_KEY`. |
| `NTFY_TOPIC_URL`, `NTFY_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional. Extra channels for order alerts. |

Keep `PASSWORD_PEPPER` and the two customer-data private values in a safe place. Losing or changing them makes data that was sealed with them unreadable.

## Local development

Copy `.dev.vars.example` to `.dev.vars`. Its values are public test values. Never use them in production. The Worker refuses to serve if a production value matches one of them.

`DEV=1` skips Cloudflare Access and Turnstile, and only when the request host is `localhost`, `127.0.0.1`, `::1` or `host.docker.internal`. It does nothing on any other host.

## store.config.ts

This file holds what is specific to one shop. The main settings:

| Key | Purpose |
|---|---|
| `store.name`, `store.shopUrl`, `store.contactEmail` | Identity and the storefront address |
| `store.timeZone` | Time zone for admin dates and analytics. UTC when empty. |
| `currency` | ISO code with two decimals, such as `EUR`. It cannot change once there are orders. |
| `identity.orderIdPrefix` | Start of order ids, such as `EXM` |
| `identity.sealDomain` | Label for sealed customer data. Set it before the first order. Changing it makes existing sealed rows unreadable. |
| `catalog` | Starter products. They are copied into the database only when it has no products. After that, edit products in the admin. |
| `payment` | Confirmations before shipping, invoice lifetime, automatic invoices, stock release after expiry, reminders. `payment.signedOff` must be `true` once the owner has reviewed the terms. |
| `shipping`, `limits`, `carriers` | Default shipping amounts, buying limits and tracking links |

A deployment that pins Bitpify as a submodule can point `bitpify-store-config` at its own file, and leave the repository's file alone.

## Switches in the admin

| Feature | Where | Default |
|---|---|---|
| Admin API | Settings → API access | Off |
| Webhooks | Settings → Webhooks | No endpoints |
| Storefront API | Online store → Preferences → Storefront API | Off |
| UCP catalog | Online store → Preferences → AI shopping agents | Off |
| Orders prepared by AI assistants | Online store → Preferences → AI shopping agents | Off |
| Product feed | Online store → Preferences → Product feed | Off |
| Password protection | Online store → Preferences | Off |

Password protection also closes the Storefront API, UCP and the product feed to visitors.

## Watch out for

- Never set `DEV=1` on a public deployment.
- Changing `PASSWORD_PEPPER` breaks every password, the webhook signing secrets and the keys saved in the admin.
- Follow the README steps for the first deploy. Some features need a secret before the admin will save them.
- These pages were written from the source code, not tested against a live deployment.

## Example: set a secret

```bash
npx wrangler secret put PASSWORD_PEPPER
```

Generate the value first with `openssl rand -hex 32`, and paste it at the prompt. Back it up before you deploy.

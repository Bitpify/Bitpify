---
title: Self-host from the command line
description: Install Bitpify on your own Cloudflare account and domain with Wrangler.
---

Self-hosting runs the whole shop as one Cloudflare Worker on your domain. You need:

- Node 22.6 or later and git.
- A Cloudflare account with your domain, with Workers, D1, R2, Turnstile and Access.
- An [Bitpify Payments or BTCPay Server](/orders/payments/) store that pays to your own wallet.
- A Resend account for email.

To look around first, see [Try it locally](/start/try-locally/).

## 1. Get the code and create storage

```bash
git clone https://github.com/Bitpify/Bitpify.git && cd Bitpify
npm ci
cp wrangler.example.toml wrangler.toml
npx wrangler d1 create bitpify
npx wrangler r2 bucket create bitpify-media
```

## 2. Edit your configuration

In `wrangler.toml`, set your domain under `routes`, the `database_id`, `PUBLIC_URL` and `MAIL_FROM`.

In `store.config.ts`, set the shop name, `shopUrl`, `turnstileHosts`, contact email, `currency`, `orderIdPrefix` and `sealDomain`. Replace the example products under `catalog` or remove them.

:::caution
Set `currency` and `sealDomain` before your first order. Changing `sealDomain` later makes all stored customer data unreadable. `turnstileHosts` must list your shop's hostname, or the bot check fails.
:::

## 3. Set keys and secrets

On your own computer, run:

```bash
node scripts/gen-pii-keys.mjs
```

Put the public key in `wrangler.toml` as `PII_SEAL_PUBLIC_KEY`. Create a Turnstile widget for your hostname and put its site key in `PUBLIC_TURNSTILE_SITE_KEY`. Then set the secrets:

```bash
npx wrangler secret put PII_SEAL_PRIVATE_KEY
npx wrangler secret put PII_INDEX_KEY
npx wrangler secret put PASSWORD_PEPPER      # openssl rand -hex 32
npx wrangler secret put ORDER_LINK_SECRET    # openssl rand -hex 32
npx wrangler secret put TURNSTILE_SECRET_KEY
```

Keep offline copies of the private key, index key and pepper in two places. Never set `DEV` in production.

## 4. Protect the admin with Access

In Cloudflare, create an Access application for `/admin*`. Allow yourself and every staff member who needs the admin. Put its team domain and AUD tag in `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`.

Without Access, the admin stays locked unless you set `ADMIN_WITHOUT_ACCESS = "1"`. Then the Bitpify sign-in is the only gate, so require two-step sign-in for everyone.

## 5. Deploy and create the owner

```bash
npx wrangler d1 migrations apply bitpify --remote
npx wrangler deploy
```

Open `https://shop.example.com/admin/setup` on your own domain. Through Access, your verified email becomes the owner and you choose a password. Without an Access email, you also need an `ADMIN_SETUP_TOKEN` secret of at least 16 characters. Delete it afterwards.

## 6. Add rate limiting

Add a Cloudflare WAF rate-limit rule, for example 10 requests per minute per IP, with this expression:

```text
http.request.method eq "POST" and (http.request.uri.path contains "/account/" or http.request.uri.path contains "/contact" or http.request.uri.path in {"/api/cms/orders" "/api/cms/newsletter"})
```

## If the shop answers 503

Bitpify refuses to serve when a required value is missing or is a published example value. The message names the variable. Missing or mismatched customer-data keys give "Temporarily unavailable"; check the Worker logs.

Next: [First steps](/start/first-steps/). Every value is listed in [Configuration](/developers/configuration/).

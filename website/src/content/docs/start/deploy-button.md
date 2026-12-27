---
title: Deploy with the Cloudflare button
description: Create your own Bitpify shop on your Cloudflare account without a command line.
---

The button copies Bitpify into your own Git repository and deploys it to your Cloudflare account. Your shop starts on a `workers.dev` address, so you do not need a domain yet.

:::caution
This route has not been fully tested on Cloudflare yet. In particular, it is not confirmed that the database is created before migrations run on the first deploy, or that updating with `git pull` works in a copy made by the button. Try it before you rely on it for a real shop.
:::

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Bitpify/Bitpify-deploy)

## Before you click

1. Have a Cloudflare account with Workers, D1 and R2. R2 asks for a payment method, even inside the free allowance. Check Cloudflare's current limits.
2. Open the [key generator](https://github.com/Bitpify/Bitpify/blob/v1.5.0/docs/key-generator.html) on GitHub and choose **Download raw file**.
3. Open the file in your browser and press **Generate keys**. It works in your browser and saves nothing.
4. Save all six values in a password manager before you close the page.

:::danger
If you lose `PII_SEAL_PRIVATE_KEY`, stored customer addresses cannot be read again. If you lose `PASSWORD_PEPPER`, every password has to be reset. Never paste these values into a chat, an issue or a screenshot.
:::

## Fill in the form

Paste each value into the field with the same name: `PII_SEAL_PUBLIC_KEY`, `PII_SEAL_PRIVATE_KEY`, `PII_INDEX_KEY`, `PASSWORD_PEPPER`, `ORDER_LINK_SECRET` and `ADMIN_SETUP_TOKEN`. Leave the rest as it is.

The new shop is called "My Shop", has no products and uses the currency EUR. To use another currency, change `currency` in `store.config.ts` in your copy and push, before your first order.

## After the deploy

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/create-owner-still.webp" />
<img src="/media/create-owner.webp" alt="The setup token, a name, an email and a password are entered on the setup page, and the admin opens." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Creating the owner account. The pictures use example data.</figcaption>
</figure>

1. Right away, open `https://bitpify.<your-account>.workers.dev/admin/setup`. Enter the setup token, your email and a password of at least 12 characters. The shop saves this address and uses it in links, emails and passkeys.
2. Add a passkey or an authenticator app. The rest of the admin stays closed until you do.
3. Delete the `ADMIN_SETUP_TOKEN` secret in the Worker's settings.
4. In Cloudflare, create a Turnstile widget for your shop's hostname. Add `PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` to the Worker, **both as type Secret**. A later deploy removes plain-text variables added in the dashboard. Until both are set, checkout, account sign-up and password reset refuse requests.
5. Continue with [First steps](/start/first-steps/): email, store details and [payments](/orders/payments/).

This setup has no Cloudflare Access in front of the admin, so the Bitpify sign-in is the only gate.

## Add your own domain

1. In the Worker, open **Settings → Domains & Routes** and add your domain.
2. Add the secret `PUBLIC_URL`, with `https://` and no trailing slash.
3. Add the hostname to your Turnstile widget.
4. Update the webhook address in your payment app.

Passkeys made on the old address stop working. Set up an authenticator app before you change the address. Without one, you need **Forgot your password?** to get back in, which requires email.

## Updating your copy

Your copy is not a fork, so there is no "Sync" button. Read the [changelog](https://github.com/Bitpify/Bitpify/blob/main/CHANGELOG.md), then run:

```bash
git remote add upstream https://github.com/Bitpify/Bitpify-deploy.git   # once
git pull upstream main
git push
```

A push to the production branch builds, applies new database migrations and deploys. If git says "refusing to merge unrelated histories", copy the changed files across by hand. See [Upgrade](/start/upgrade/).

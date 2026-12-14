---
title: Try Bitpify on your computer
description: Run the shop and admin on your own machine with a demo store, using public test settings that must never reach a live shop.
---

You can run a full shop on your own computer in a few minutes. It uses a local D1 database, local R2 storage and a mock BTCPay Server. Nothing is sent to a real payment service, and the demo does not leave your machine.

## What you need

- Node.js 22.6 or later. The package file sets this as the minimum.
- A POSIX shell: Linux, macOS, or WSL on Windows.
- Ports 8787 and 9911 free. The shop uses 8787, and the mock BTCPay Server and tracking service use 9911.

## Steps

1. Get the code. Run `git clone https://github.com/Bitpify/Bitpify.git`, then `cd Bitpify`.
2. Install the dependencies with `npm ci`.
3. Start the demo with `npm run demo`.
4. Open the shop at `http://127.0.0.1:8787`.
5. Open the admin at `http://127.0.0.1:8787/admin`. Sign in as the example owner, `owner@example.com`. The demo script sets its password, and that password is a public test value.

The demo creates the owner account through the setup route, adds a dozen example orders spread over about a month, and sets stock for four demo products.

## What the demo changes on your computer

- It runs `test/reset.sh` first. That script deletes the local state in `.wrangler/state` and builds a fresh local database. Any local data you had is lost.
- If there is no `.dev.vars` file, it copies `.dev.vars.example` into place. Those values are published on purpose. The Worker refuses to serve if it finds one of them outside local development. Never copy them into a live shop.
- Local development relaxes the access check and the Turnstile check only when `DEV` is set to 1 and the request comes from localhost. A public host never gets that relaxation.

## Running without the demo

The `npm run dev` script runs `wrangler dev`. It needs a `wrangler.toml` file, which you make by copying `wrangler.example.toml`. The admin's first-run setup asks for the `ADMIN_SETUP_TOKEN` value from `.dev.vars`, and it works only while no admin account exists. Read that value from the file. Do not paste it into a ticket, a chat or a commit.

I did not run `npm run dev` or the setup form while writing this page. The steps above follow the scripts and comments in the repository.

## What to watch for

- The demo data is invented. The buyers, orders and products are not real.
- The mock BTCPay Server does not move real bitcoin. A demo payment shows what the shop does after a payment, not how your wallet behaves.
- The test suite (`npm test`) uses the same ports and deletes the local state too. Run it only when you do not need the demo data.

When you are ready to use a real shop, read [what Bitpify is](/start/what-is-bitpify/) for the current status, then [products](/sell/products/) to set up your catalog.

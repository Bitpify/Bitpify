---
title: What is Bitpify
description: Bitpify is an open source online shop that takes only Bitcoin. It runs as one Cloudflare Worker and sends buyers' payments to your own wallet.
---

Bitpify is an online shop for merchants who sell for Bitcoin only. One app gives you the storefront, checkout, customer accounts and the admin area. It runs as a Cloudflare Worker and keeps its data in Cloudflare D1 and R2.

Buyers pay on-chain to your own BTCPay Server or Bitpify Payments. Payments go to your wallet. Bitpify does not use a card processor, a custodian or Lightning.

## What you can sell

- Physical products with variants, photos, collections and stock, in one place or several.
- Face to face, with a [till](/sell/point-of-sale/) on a phone or tablet.
- Bundles, quantity price breaks and wholesale prices.
- Subscriptions, digital downloads and license keys.
- Gift cards, once you turn them on.
- Discount codes and automatic discounts, which can combine when you allow it.

Prices can be set in your store currency, with the bitcoin price following the rate, or fixed in bitcoin.

## What comes after the sale

Orders list their payment and fulfilment status. You can follow up on payments that are underpaid, overpaid or late. Shipping rates, VAT per country, returns, refunds and exchanges are all in the admin.

Email campaigns, pages, a blog and analytics are included. The analytics do not use cookies.

## What is off until you turn it on

Some parts handle money or open access, so they start switched off:

- Gift cards. The setting is on the Settings page under Gift cards.
- Store credit.
- The admin API, for your own programs.
- The product feed for shopping services.
- The [Storefront API](/developers/storefront-api/), for a shop front of your own.
- Orders prepared by [AI assistants](/developers/ai-agents/#preparing-an-order).

[Apps](/admin/apps/) by other developers can do nothing until you let one in.

Backorders also start off for each product until you give it a ship date.

## Know the status before you decide

The current release is version 2.0.0. The README states that Bitpify has not had an independent security audit. That includes store credit, gift cards, discounts and changes to paid orders. Internal reviews and tests are not a substitute for one. Weigh that before you take real payments.

The test suite uses mock versions of BTCPay Server and the parcel-tracking services. An optional workflow runs the suite against a real BTCPay Server in regtest, on demand. Refunds in particular are tested against BTCPay's documented API and a mock, not yet against a live server.

## Next steps

Run the shop on your computer with [try it locally](/start/try-locally/). When you are ready to add products, read [products](/sell/products/). Developers who want to read or change the shop through code should start at [developer overview](/developers/overview/).

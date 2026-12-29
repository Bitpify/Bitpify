<div align="center">

<a href="https://github.com/Bitpify/Bitpify">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/bitpify-receipt-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/bitpify-receipt-logo-light.svg">
    <img alt="Bitpify" src=".github/assets/bitpify-receipt-logo-light.svg" height="72">
  </picture>
</a>

<h3>A complete shop that takes only Bitcoin</h3>

<p>
  Storefront, checkout, customer accounts and admin in one Cloudflare Worker.<br>
  Paid on-chain to your own BTCPay Server or Bitpify Payments. No card processor, no custodian.
</p>

<p>
  <a href="LICENSE"><img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-F7931A?style=flat-square"></a>
  <a href="https://github.com/Bitpify/Bitpify/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Bitpify/Bitpify/ci.yml?branch=main&label=CI&style=flat-square"></a>
  <a href="https://github.com/Bitpify/Bitpify/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://img.shields.io/github/actions/workflow/status/Bitpify/Bitpify/codeql.yml?branch=main&label=CodeQL&style=flat-square"></a>
  <a href="package.json"><img alt="Version 2.0.0" src="https://img.shields.io/badge/version-2.0.0-3f3f46?style=flat-square"></a>
  <a href="#known-limits"><img alt="Status: independent audit pending" src="https://img.shields.io/badge/status-audit_pending-EAB308?style=flat-square"></a>
  <a href="SECURITY.md"><img alt="Security policy" src="https://img.shields.io/badge/security-policy-22C55E?style=flat-square"></a>
  <a href="#how-it-works"><img alt="Runs on Cloudflare Workers" src="https://img.shields.io/badge/runs_on-Cloudflare_Workers-F38020?style=flat-square&logo=cloudflareworkers&logoColor=white"></a>
  <a href="#how-it-works"><img alt="Payments: Bitcoin on-chain" src="https://img.shields.io/badge/payments-Bitcoin_on--chain-F7931A?style=flat-square&logo=bitcoin&logoColor=white"></a>
</p>

<p>
  <a href="#quick-start"><b>Quick start</b></a>
  &nbsp;·&nbsp;
  <a href="#features"><b>Features</b></a>
  &nbsp;·&nbsp;
  <a href="#screenshots"><b>Screenshots</b></a>
  &nbsp;·&nbsp;
  <a href="#self-hosting-or-managed-hosting"><b>Hosting</b></a>
  &nbsp;·&nbsp;
  <a href="#security-and-privacy"><b>Security</b></a>
  &nbsp;·&nbsp;
  <a href="#roadmap"><b>Roadmap</b></a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><b>Changelog</b></a>
  &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md"><b>Contributing</b></a>
</p>

<img alt="The Bitpify admin on the order list, and a product page on a phone, for the example store Example Mint" src=".github/assets/bitpify-hero.png" width="100%">

</div>

---

## Deploy to Cloudflare

Get your own copy of Bitpify in your GitHub account, deployed to Cloudflare Workers with its database and photo storage:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Bitpify/Bitpify-deploy)

The copy is made from [Bitpify-deploy](https://github.com/Bitpify/Bitpify-deploy), the ready-to-deploy build of this repository. The form asks for six keys that you make with an offline generator, so read [the deploy guide](docs/deploy-button.md) first. This route is new and has not been fully tested on Cloudflare yet, so try it before you rely on it for a real shop.

---

Bitpify is an open source online shop for merchants who sell for Bitcoin only. One [Cloudflare Workers](https://workers.cloudflare.com/) app gives you the storefront, checkout, customer accounts and admin on D1 and R2. Buyers pay on-chain to your own [BTCPay Server](https://btcpayserver.org/) or Bitpify Payments, so the money never passes through anyone else. All of it is AGPL-3.0: read it, change it, run it.

<table>
<tr>
<td width="25%" valign="top"><b>You hold the money</b><br>Payments go to your own wallet. No card processor, no custodian, no Lightning by design.</td>
<td width="25%" valign="top"><b>Everything is included</b><br>Catalog, bundles, subscriptions, discounts, wholesale prices, returns, email, VAT and a theme editor. No plugins.</td>
<td width="25%" valign="top"><b>Private by default</b><br>Customer details are encrypted before they reach the database and erased on a schedule. Analytics use no cookies.</td>
<td width="25%" valign="top"><b>Yours to run</b><br>Self-host it on your own Cloudflare account for free, or wait for managed hosting. Same code, nothing held back.</td>
</tr>
</table>

> [!IMPORTANT]
> Bitpify has **not had an independent security audit**. That includes store credit, gift cards, discounts and paid-order changes, which handle your money. Internal reviews, tests and a [threat model](docs/threat-model.md) are no substitute: decide with that in mind.

## Start here

| If you want to… | Go to |
|---|---|
| See it running in two minutes | [Quick start](#quick-start) |
| Try a shop on Cloudflare with no command line | [Deploy to Cloudflare](#deploy-to-cloudflare) |
| Put a real shop on your own domain | [Self-hosting](#self-hosting-or-managed-hosting) and [`wrangler.example.toml`](wrangler.example.toml) |
| Know what is in the box | [Features](#features), [Screenshots](#screenshots) and the [settings reference](docs/settings.md) |
| Understand how it is built and how safe it is | [How it works](#how-it-works), [threat model](docs/threat-model.md) and [SECURITY.md](SECURITY.md) |
| Run it for other merchants | [Managed hosting notes](docs/managed-hosting.md) |
| Contribute code | [CONTRIBUTING.md](CONTRIBUTING.md), the [code of conduct](CODE_OF_CONDUCT.md) and the [CLA](CLA.md) |
| Report a vulnerability | [Private advisory](https://github.com/Bitpify/Bitpify/security/advisories/new), never a public issue |

## Quick start

You need Node 22.6 or later and a POSIX shell (Linux, macOS or WSL). Everything runs on your machine, against a local D1, a local R2 and a mock BTCPay.

```bash
git clone https://github.com/Bitpify/Bitpify.git && cd Bitpify
npm ci
npm run demo
```

Open <http://127.0.0.1:8787> for the shop. The admin is at <http://127.0.0.1:8787/admin>: sign in as `owner@example.com` / `correct horse battery`. The demo fills the shop with a month of example orders. To put it on your own domain, see [Self-hosting](#self-hosting-or-managed-hosting).

## Features

Everything below ships in the box and is covered by the test suite. Parts that handle money or open access are off until you turn them on or set them up.

> [!NOTE]
> **New in 1.5:** [product bundles, backorders](docs/selling.md#bundles), [price breaks and wholesale prices](docs/selling.md#price-rules), [discounts that combine](docs/selling.md#combining-discounts), [store credit and gift cards](docs/selling.md#store-credit-and-gift-cards), [exchanges](docs/selling.md#exchanges), [changes to a paid order](docs/selling.md#changing-a-paid-order), collection filters, custom fields, an admin API, a product feed and a contact form. Upgrading needs migrations; see [CHANGELOG.md](CHANGELOG.md).

### Sell

| | |
|---|---|
| **Catalog** | Up to 3 options per product, up to 500 variants, each with its own price, stock, SKU and photo. Digital downloads and licence keys. Collections by hand or by rule. [Add-ons](docs/selling.md#add-ons) such as engraving text, a gift box or another paid extra. [Custom fields](docs/selling.md#custom-fields). CSV import and export, and an [importer](docs/importing.md) for products, images, customers and redirects from another shop. [Schedule a product](docs/selling.md#scheduled-products) to go on sale by itself. |
| **Stock** | Held while an invoice is open and never below zero. [Bundles](docs/selling.md#bundles) share their items' stock. [Backorders](docs/selling.md#backorders) with a ship date. Pre-orders, paid at once or with a [deposit](docs/selling.md#pre-order-deposits) first and the rest when they are ready. [Several locations](docs/selling.md#stock-in-several-locations) with [transfers](docs/purchasing.md#transfers) you can follow, each with its own count and the countries it ships to. |
| **Buying** | [Purchase orders](docs/purchasing.md) to your suppliers: print or email them, see what is on its way, receive it in parts. What each item costs you is averaged, with its share of freight and customs, and each new sale keeps the cost of its day. |
| **Prices** | BTC first with your currency underneath, or fixed BTC prices. Pay what you want, compare-at price, cost per item. [Price breaks and wholesale](docs/selling.md#price-rules) for everyone or a customer segment. [Minimums and case sizes](docs/selling.md#quantity-rules) per product. |
| **Discounts and balances** | Codes and automatic discounts: amount off, buy X get Y, free shipping, and [combinations you allow](docs/selling.md#combining-discounts). [Store credit and gift cards](docs/selling.md#store-credit-and-gift-cards). Subscribe and save, one Bitcoin invoice per renewal. |

### Get paid and ship

| | |
|---|---|
| **Payments** | On-chain to your Bitpify Payments or BTCPay Server. Underpaid, overpaid, paid twice or late each have a one-click fix. Refunds from the order page (BTCPay), or from your own wallet (Bitpify Payments). |
| **Orders** | Tags, saved views, bulk actions, draft orders, partial shipments, packing slips and invoices. [Change a paid order](docs/selling.md#changing-a-paid-order) before it ships. |
| **Rules** | [Rules](docs/rules.md) that run by themselves: when a large order is paid or an item runs low, email you or your staff, or tag the order or the customer. |
| **Checkout questions and rules** | [Add a text, a question or a tick box](docs/checkout-blocks.md) to your checkout, stop an order with your own message, or hide a delivery option: always, or by product, amount, country, delivery and more. Answers are encrypted with the order. Apps can suggest their own; you approve what your buyers read. |
| **Returns** | Returns with restock and refund, and [exchanges](docs/selling.md#exchanges) that invoice the difference for a dearer item. |
| **Shipping and taxes** | Zones with flat, free-over and weight-based rates, pickup and parcel lockers. [Local delivery](docs/local-delivery.md) to the postal codes you choose, at a time the buyer picks. Over 140 carriers with tracking links, or add your own. Live tracking for DHL, FedEx, UPS, InPost, Nova Poshta and Ukrposhta. [Labels and live prices](docs/carriers.md) (beta) with FedEx, UPS, DHL Express, InPost and Nova Poshta, and labels with DHL Parcel Germany, on your own account. VAT per country with reduced rates, EU reverse charge with VIES checks, and a VAT report. |
| **Point of sale** | [A till](docs/point-of-sale.md) for a phone or tablet at a counter, paid in Bitcoin by QR code, with a cashier-only permission. [Exchanges](docs/point-of-sale.md#exchange-items) in one step: scan the receipt, take the old item back, pay the difference. |

### Reach buyers

| | |
|---|---|
| **Storefront** | Home, collections, product pages, blog and pages. Search, and filters by price, options and stock that work without JavaScript. A contact form that stores nothing. |
| **Content** | Pages, blogs and policies. [Content types](docs/content-types.md): write a size guide, a maker or a material once and show it on every product it belongs to, on a page of its own, or in a theme section. |
| **Theme editor** | Live preview, private drafts, version history, [theme files](docs/theme-files.md) to move or share a theme, 26 self-hosted fonts and ready-made sections. Two built-in themes: Shop and Launch. |
| **Languages** | English plus French, German, Spanish, Portuguese, Italian and Ukrainian (the six are beta), each at its own addresses. Your own content too: products with their options, variant names and add-ons, pages, policies, and the text of your theme and menus. Optional machine-translated drafts. [Details](docs/i18n.md). |
| **Discovery** | Canonical links, structured data, sitemap, redirects and optional [page caching](docs/html-caching.md). Optional [product feed](docs/product-feed.md) and read-only [catalog for AI shopping agents](docs/ucp.md). |
| **Orders through AI assistants** | Optional, over the open [Universal Commerce Protocol](docs/ucp.md#preparing-an-order): an assistant fills the cart, the address and the delivery option, and gives the buyer a link. The buyer checks it on your own checkout, sends the order and pays there. An assistant can't order or pay. Try it with the [example](examples/assistant/assistant.mjs). |
| **Marketing** | Block-built email campaigns and automations with no open pixel, abandoned-checkout recovery, product reviews. |

### Run it safely

| | |
|---|---|
| **Business buyers** | [Company accounts](docs/business.md): several buyers and managers, shared delivery addresses and orders, made out to the company. [Catalogs](docs/business.md#catalogs) give a company its own products, prices, quantities and smallest order, and a product can be for companies only. [Payment terms](docs/business.md#payment-terms): a company pays 30 days later, say, up to a limit you set, with due dates, reminders and its own order number. [Minimums and case sizes](docs/selling.md#quantity-rules), and [wholesale prices](docs/selling.md#price-rules). |
| **Other countries** | [Markets](docs/markets.md): buyers read prices, cart, order and emails in their own currency, at the daily rate or your own. Per country: a price change, tidy rounding, and exact prices for single items. A market can have [its own address and language](docs/markets.md#an-address-of-its-own), and has its own [product feed](docs/markets.md#a-product-feed-per-market). Orders, VAT and reports stay in your currency. [Import duties](docs/duties.md) per country: collect them at checkout at your own percentages, or tell buyers that they pay on delivery. |
| **Accounts** | Password or emailed code with optional two-step; order history, returns, saved addresses; shoppers can download or delete their data. |
| **Privacy and security** | Buyer details sealed and erased on schedule, a strict content security policy, passkeys, breach-checked passwords, order limits. [More](#security-and-privacy). |
| **Team and operations** | Staff access per area, owner-only refunds and activity log, cookie-free analytics, reports by product, variant, country, discount and channel with CSV, [reports you build yourself](docs/reports.md), a scheduled summary by email, signed webhooks, order alerts by email (with optional ntfy and Telegram). |
| **Apps** | Let programs by other developers work with your shop ([docs/apps.md](docs/apps.md)). They run on their developer's server, you read and approve what each may do, and you can pause or remove it at once. An [example app](examples/app/app.mjs) shows how to build one. |
| **Directory** | A free [list of apps and themes](docs/directory.md), each one looked at first, in the admin and on [bitpify.com](https://bitpify.com/themes). A theme is only taken when it is the very file that was looked at, and you hear of it when an app you use was taken out. Apps by address and themes by file or link work without it. |
| **Your own programs** | Optional [admin API](docs/api.md) with scoped tokens that expire: products, stock, and [orders](docs/api.md#changing-an-order) your programs can ship, tag and cancel. The buyer of an order needs a scope of its own, and each look is logged. |
| **Your own shop front** | Optional [Storefront API](docs/storefront-api.md): build the pages yourself, on any address, and read products, collections, pages and blog posts from your shop. It prices the cart, and a link opens your checkout with it. No key and no buyer data. A [small example](examples/storefront/front.mjs) works without a build step. |

## Screenshots

Taken from `npm run demo`, with invented products, customers and orders.

### The storefront

<table>
<tr>
<td width="50%" valign="top"><img alt="Product page" src=".github/assets/screenshots/shop-product.png"><p align="center"><sub>Product page: gallery, live stock, one-time purchase or subscribe and save</sub></p></td>
<td width="50%" valign="top"><img alt="Cart" src=".github/assets/screenshots/shop-cart.png"><p align="center"><sub>Cart: live stock, quantity limits, “Why shop with us” points</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Checkout" src=".github/assets/screenshots/shop-checkout.png"><p align="center"><sub>Checkout: BTC amounts, buyer confirmations, Turnstile, on-chain invoice</sub></p></td>
<td width="50%" valign="top"><img alt="A collection page" src=".github/assets/screenshots/shop-collection.webp"><p align="center"><sub>Collection page: sorting, filters (stock, price, options) and product cards</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Theme editor" src=".github/assets/screenshots/admin-theme-editor.png"><p align="center"><sub>Theme editor: sections on the left, live preview, settings on the right</sub></p></td>
<td width="50%" valign="top"><img alt="Themes and the theme library" src=".github/assets/screenshots/admin-themes.webp"><p align="center"><sub>Themes: the live theme, the theme library and the version history</sub></p></td>
</tr>
</table>

### Catalog and orders

<table>
<tr>
<td width="50%" valign="top"><img alt="Products list" src=".github/assets/screenshots/admin-products.png"><p align="center"><sub>Products list: status tabs (All, Active, Draft, Archived) with counts</sub></p></td>
<td width="50%" valign="top"><img alt="Product editor" src=".github/assets/screenshots/admin-product-edit.png"><p align="center"><sub>Product editor: price, status, description, specs, photos and variants</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Digital delivery settings on a product" src=".github/assets/screenshots/admin-digital-product.webp"><p align="center"><sub>Digital products: download period and limit, files, and a pool of licence keys</sub></p></td>
<td width="50%" valign="top"><img alt="A subscription" src=".github/assets/screenshots/admin-subscription.png"><p align="center"><sub>Subscriptions: plan, delivery address and every renewal order</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Orders" src=".github/assets/screenshots/admin-orders.png"><p align="center"><sub>Orders list: payment and fulfilment badges, amounts in BTC, Drafts and Abandoned checkouts in the menu</sub></p></td>
<td width="50%" valign="top"><img alt="Admin home" src=".github/assets/screenshots/admin-home.png"><p align="center"><sub>Home: date range, visitors, sales in BTC, orders, conversion and task chips</sub></p></td>
</tr>
</table>

### Marketing, insight and settings

<table>
<tr>
<td width="50%" valign="top"><img alt="Bitpify Email campaign editor" src=".github/assets/screenshots/admin-email.png"><p align="center"><sub>Bitpify Email: blocks, products from your catalog, inbox preview</sub></p></td>
<td width="50%" valign="top"><img alt="Analytics" src=".github/assets/screenshots/admin-analytics.webp"><p align="center"><sub>Analytics: visitors, sales, conversion funnel and products, with no cookies</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Payments settings" src=".github/assets/screenshots/admin-settings-payments.png"><p align="center"><sub>Settings → Payments: payment terms and the owner-editable BTCPay connection</sub></p></td>
<td width="50%" valign="top"><img alt="Privacy" src=".github/assets/screenshots/admin-privacy.png"><p align="center"><sub>Privacy: retention rules and the customer-data access log, kept 12 months</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Transaction link for buyers setting" src=".github/assets/screenshots/admin-settings-txid.webp"><p align="center"><sub>Settings → Payments: show buyers the transaction of their payment, with an explorer link you choose (off by default)</sub></p></td>
<td width="50%" valign="top"><img alt="Phone number setting" src=".github/assets/screenshots/admin-settings-phone.webp"><p align="center"><sub>Settings → Checkout text: ask for a phone number, make it optional, or never ask</sub></p></td>
</tr>
</table>

### More of the admin

<table>
<tr>
<td width="50%" valign="top"><img alt="Collections" src=".github/assets/screenshots/admin-collections.webp"><p align="center"><sub>Collections: by hand or by rule, each with its own page</sub></p></td>
<td width="50%" valign="top"><img alt="Discounts" src=".github/assets/screenshots/admin-discounts.webp"><p align="center"><sub>Discounts: codes and automatic ones, with usage counts</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Payment issues" src=".github/assets/screenshots/admin-payment-issues.webp"><p align="center"><sub>Payment issues: overpaid, underpaid and late payments, each with its reason</sub></p></td>
<td width="50%" valign="top"><img alt="Abandoned checkouts" src=".github/assets/screenshots/admin-abandoned-checkouts.webp"><p align="center"><sub>Abandoned checkouts: carts left after the shopper typed an email</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Customers" src=".github/assets/screenshots/admin-customers.webp"><p align="center"><sub>Customers: filters, segments, import and export</sub></p></td>
<td width="50%" valign="top"><img alt="Inventory" src=".github/assets/screenshots/admin-inventory.webp"><p align="center"><sub>Inventory: Available and Committed stock per product</sub></p></td>
</tr>
<tr>
<td width="50%" valign="top"><img alt="Shipping zones and rates" src=".github/assets/screenshots/admin-shipping.webp"><p align="center"><sub>Shipping: zones and rates, set by the owner</sub></p></td>
<td width="50%" valign="top"><img alt="Webhooks" src=".github/assets/screenshots/admin-webhooks.webp"><p align="center"><sub>Webhooks: signed events for orders, payment issues, subscriptions and reviews</sub></p></td>
</tr>
</table>

## How it works

Bitpify is one Cloudflare Worker that serves your whole shop domain. Files in `public/` (logo, favicon, the storefront script) are served as static files. Product photos you upload are stored in R2.

```mermaid
flowchart TB
  buyer([Buyer]) -->|"/ · /shop · cart · checkout · /account"| w
  staff([Staff]) -->|"/admin · Access + passkey"| w
  subgraph cf [Cloudflare]
    w["Bitpify Worker<br/>Hono + JSX"] --> d1[("D1<br/>products · orders<br/>sealed customer data")]
    w --> r2[("R2<br/>product photos")]
  end
  w -->|"invoices · webhook back"| btc[Bitpify Payments or BTCPay Server]
  btc --> chain{{Bitcoin on-chain}}
  w --> mail[Resend email]
  w --> ping[Email alerts / ntfy / Telegram]
```

Prices always come from the products table, never from the browser. The payment app only gets the order id and a list of items, nothing that identifies the buyer. The BTC price beside your currency comes from [mempool.space](https://mempool.space/). Exchange rates for [markets](docs/markets.md) are the European Central Bank's daily reference rates.

**Built with:** Cloudflare Workers, [Hono](https://hono.dev/), TypeScript, D1 (SQLite), R2, Bitpify Payments or BTCPay Server, passkeys (WebAuthn), Resend and Cloudflare Turnstile.

<details>
<summary><b>Routes</b></summary>

| Path | What |
|---|---|
| `/`, `/shop`, `/shop/<product>` | Storefront: home, all products, product pages |
| `/sitemap.xml`, `/robots.txt` | Generated from your products, collections, pages and posts |
| `/search?q=` | Store search: products (by name, SKU, type, tags, specs, description), collections, pages, blog posts and content entries |
| `/collections`, `/blogs/<blog>`, `/pages/<page>`, `/info/<type>/<entry>` | Collection pages, the blog, the pages you write, and content entries |
| `/shop/cart`, `/shop/checkout`, `/shop/order/received` | Cart, checkout, order confirmation |
| `/download/<order>/<file>` | Paid digital downloads, behind a signed link |
| `/health` | `{ok, suspended, version}` for uptime checks |
| `/pay-with-bitcoin` | How paying works, written from your payment terms |
| `/account*` | Sign-up, order history and tracking, saved addresses, newsletter |
| `/admin*` | Home, orders, products, collections, discounts, inventory, customers, analytics, content, Bitpify Email, redirects, settings (including email wording and webhooks) |
| `/api/cms/*` | Checkout, order summary, discount and shipping preview, store search, analytics beacon, BTCPay and Resend webhooks, checkout prefill, newsletter |
| `/email/*` | Bitpify Email click counter: counts the click on a link, then redirects |
| `/api/admin/v1/*` | Admin API for your own programs, when turned on: bearer token only ([docs/api.md](docs/api.md)) |
| `/api/storefront/v1/*` | Storefront API for a shop front on another address, when turned on (Online store → Preferences → Storefront API): what visitors see, and a priced cart ([docs/storefront-api.md](docs/storefront-api.md)) |
| `/.well-known/ucp`, `/ucp/catalog/*` | UCP profile and read-only catalog search for AI shopping agents, when turned on (Online store → Preferences → AI shopping agents) |
| `/ucp/carts*`, `/ucp/checkout-sessions*` | Carts and checkouts an AI assistant prepares for a buyer, when that is turned on too ([docs/ucp.md](docs/ucp.md#preparing-an-order)) |
| `/product-feed.xml` | Product feed for shopping comparison services, when turned on (Online store → Preferences → Product feed). Some services require a conventional payment method and may reject a Bitcoin-only shop, so acceptance is not guaranteed ([docs](docs/product-feed.md)) |

</details>

<details>
<summary><b>Order lifecycle, invoices and refunds</b></summary>

```mermaid
stateDiagram-v2
  direction LR
  [*] --> reserved: checkout (stock held)
  reserved --> awaiting_payment: invoice (checkout, or staff)
  awaiting_payment --> paid: payment settled
  paid --> shipped: tracking number
  shipped --> delivered: carrier scan or manual
  reserved --> cancelled
  reserved --> expired: never invoiced
  awaiting_payment --> expired: invoice ran out
  paid --> cancelled: refunded
  delivered --> [*]: customer data erased after 30 days
```

Refunds are issued from the order page: Bitpify creates a BTCPay pull payment for the amount (up to what was paid, minus earlier refunds), and the buyer collects it with their own wallet. With Bitpify Payments, which never holds your funds, you send the refund from your own wallet. The shop talks to both apps through the same API, and the rest of this section uses BTCPay's name for it. Orders can ship in several parcels; the order is “Partly shipped” until the last one goes.

**Checkout invoices.** `payment.autoInvoice` defaults to **on**. As soon as checkout reserves the stock, Bitpify creates one BTCPay invoice and sends the buyer to it. Set it to `false` to approve each order by hand: checkout then takes the order request even before BTCPay is connected, the buyer gets a "We received your order" email at once (nothing is charged), and the order stays reserved until a staff member approves it (quotes shipping and creates the invoice) or declines it (the order is cancelled, the stock goes back on sale and the buyer is emailed). Approving needs BTCPay to be connected. A request nobody decides on expires like any other (48 hours by default). Payment terms can also be changed by the owner in Settings → Payments.

If BTCPay is down or returns an error, the order **stays reserved**, staff get a notification, and the buyer sees a “we’ll email you an invoice” page. The every-minute job retries up to five times (the checkout attempt counts), waiting 1 minute, then 5, 15 and 60. After the fifth failure, staff send the invoice by hand. A request still reserved after 48 hours expires: its stock goes back and the buyer’s details are erased (change the window, or set `0` to keep requests, under Settings → Privacy).

Replacing an invoice marks the previous one Invalid in BTCPay first, so the buyer cannot pay both; an invoice that is already paid is not replaced. A retry or double submit never creates a second invoice for the same order, and invoices are bound to the BTCPay connection that created them.

**When an invoice expires.** `payment.expiryStock` defaults to `release`. When BTCPay reports the invoice **Expired** (nothing paid) or **Invalid**, the stock stays reserved for `payment.expiryGraceMinutes` (default 60), then the every-minute job marks the order expired and returns the stock. Set the grace to `0` to release on the webhook itself. A payment during the grace still completes the order. A payment after release does **not** mark the order paid; it is flagged so staff can refund it or ship by hand. A partial payment is never released automatically. Set `expiryStock` to `hold` to only flag the order. An order that closed this way can be brought back from its page: **Reopen and send a new invoice** takes the stock again and voids the previous invoice.

**Processing** means BTCPay has seen the transaction and is waiting for `confirmationsBeforeShipment`. The order becomes paid when BTCPay reports **Settled**.

</details>

## Security and privacy

- **Encrypted at rest.** Names, emails, addresses and phones are sealed (X25519, HKDF-SHA256, AES-256-GCM, a fresh key per record, bound to its table and row) before they reach D1. Emails get an HMAC blind index, so no plaintext address is stored.
- **Short-lived.** Customer data is erased on schedule (30 days after delivery); every view or export is logged, and the log is kept for 12 months.
- **Fails closed.** If keys are missing or broken, every request gets a 503. Without the Cloudflare Access settings, or an explicit `ADMIN_WITHOUT_ACCESS=1`, the admin stays locked.
- **Locked-down admin.** Cloudflare Access JWT checked in the Worker, PBKDF2 plus pepper, passkeys or authenticator-app codes with recovery codes, `__Host-` cookies, per-area permissions on every route (checked on the path the router runs), money actions and erasure kept for the owner, 2-hour idle timeout, sign-in alerts and an owner-only activity log.
- **Safer passwords.** New passwords are checked against known breaches (only 5 hex characters of the SHA-1 leave the Worker), and shopper sign-in asks for a bot check after repeated failures.
- **Your data, your call.** Shoppers can download everything held about them and delete their account.
- **Uploads.** Only raster images, checked by content, served from R2 with a sandboxing CSP.
- **Small supply chain.** Three runtime dependencies, a lockfile with integrity hashes, CI actions pinned to commits, by default, scripts only from your own shop and Turnstile. Dependabot waits 7 days before proposing a new version. Keep your deploy computer, your Cloudflare token and your BTCPay Server safe too: see [Operator assumptions](docs/threat-model.md#operator-assumptions).

Bitpify has had internal reviews, a [threat model](docs/threat-model.md) and automated scans, but no independent human security audit yet. For key handling, what is not covered, and how to report a vulnerability, see **[SECURITY.md](SECURITY.md)**.

## Self-hosting or managed hosting

To start without a command line, use the [Deploy to Cloudflare](#deploy-to-cloudflare) button.

### From the command line

**Self-hosting** is free and stays AGPL. You need a Cloudflare account with your domain (Workers, D1, R2 and Access; the free tiers are enough to start), a Bitpify Payments or BTCPay Server store that pays to your own on-chain wallet, and a Resend account for email.

```bash
cp wrangler.example.toml wrangler.toml          # your domain + vars; git-ignored
npx wrangler d1 create bitpify                  # paste database_id into wrangler.toml
npx wrangler d1 migrations apply bitpify --remote
npx wrangler r2 bucket create bitpify-media     # product photos
# Resized WebP/AVIF photos: [images] binding = "IMAGES" is on in wrangler.example.toml (free: 5,000 transformations/month)

node scripts/gen-pii-keys.mjs                   # on YOUR machine: public key → wrangler.toml
npx wrangler secret put PII_SEAL_PRIVATE_KEY
npx wrangler secret put PII_INDEX_KEY
npx wrangler secret put PASSWORD_PEPPER         # openssl rand -hex 32
npx wrangler secret put ORDER_LINK_SECRET       # openssl rand -hex 32
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put BTCPAY_API_KEY          # cancreateinvoice + canviewinvoices + canmodifyinvoices
npx wrangler secret put BTCPAY_WEBHOOK_SECRET
# Resend, ntfy, Telegram and Nova Poshta keys are pasted in Admin → Settings → Notifications & integrations
# (stored encrypted); `wrangler secret put RESEND_API_KEY` etc. still works and is the fallback.
npx wrangler deploy
```

**Managed hosting.** A managed Bitpify at bitpify.com, for merchants who do not want to run their own Cloudflare account, is coming. The code already supports it: with `ADMIN_WITHOUT_ACCESS=1` the Bitpify sign-in is the only admin gate, and the owner connects BTCPay in Settings → Payments after the first sign-in. The first owner is invited with a signed link (`ADMIN_CLAIM_SECRET`) and two-step sign-in can be forced for everyone (`ADMIN_REQUIRE_2FA=1`): see [docs/managed-hosting.md](docs/managed-hosting.md). [docs/settings.md](docs/settings.md) lists where every setting lives.

<details>
<summary><b>After the first deploy</b></summary>

1. **Back up the keys.** Keep the private key, the index key and the pepper offline, in at least two places. If you lose the private key, every stored address is gone for good.
2. **Set up a payment app.** Bitpify works with two, side by side: **Bitpify Payments** (a watch-only checkout you run on your own Cloudflare account) and **BTCPay Server**. Pick one in Settings → Payments; the rest of this step is the same for both, and the `BTCPAY_*` variable names are used for either. A Bitpify Payments API key starts with `otk_`; with Bitpify Payments, add this shop's address under *Settings → Return addresses* in the Bitpify Payments dashboard so buyers are led back after paying (without it the invoice still works, and the order's timeline says what to add). [Bitpify Payments](https://github.com/Bitpify/Bitpify-Payments) is a release candidate for capped use and has not been audited by a human: read its own status notice before you take real payments, and note that by default it caps each invoice at 0.01 BTC per store. It never holds your funds, so refunds are sent from your own wallet, not from Bitpify. If your Bitpify Payments store holds new invoices for approval, the order waits as *Awaiting approval* until you decide it in the Bitpify Payments dashboard; the buyer is emailed the invoice when you approve (at the amount you approve), and the order is cancelled and its stock restored if you decline. Connect it with the `BTCPAY_*` variables, or after the first sign-in in Settings → Payments (tested before it is saved). Until it is connected the shop and admin run, checkout says the shop isn't taking orders yet, and the admin home says what to do. Add a webhook pointing to `https://<your domain>/api/cms/btcpay/webhook`, for all invoice events. Use the on-chain wallet only: turn off Lightning, or set `BTCPAY_PAYMENT_METHODS` to the on-chain payment method (`BTC-CHAIN` on BTCPay 2.x). Checkout creates the invoice itself while `payment.autoInvoice` is true (the default). The API key and webhook secret are secrets and never belong in a file.
3. **Set up Cloudflare Access.** Protect `/admin*` with an Access application whose policy allows **only you**, then put its team domain and AUD in `wrangler.toml`.
4. **Create the owner account.** Open `/admin/setup`. You arrive through Access, so the email Access verified becomes the owner and you only choose a password. Then add a passkey under Settings → Staff. (Only if you run without Access identity, such as local development, set `ADMIN_SETUP_TOKEN` with `openssl rand -hex 16` and enter it on that page; delete the secret afterwards.)
5. **Set up products and inventory.** Edit or replace the starter products in Admin → Products and upload photos, then set quantities in Admin → Inventory.
6. **Rate limiting.** Add a WAF rate-limit rule for `POST` requests whose path contains `/account/` (that also covers the language prefixes, such as `/fr/account/login`), plus `POST /api/cms/orders`, `POST /api/cms/newsletter` and `POST /contact` (the contact form; `contains` covers `/fr/contact`), for example 10 requests per minute per IP. In the expression editor: `http.request.method eq "POST" and (http.request.uri.path contains "/account/" or http.request.uri.path contains "/contact" or http.request.uri.path in {"/api/cms/orders" "/api/cms/newsletter"})`.
7. **Optional: PayJoin.** PayJoin ([BIP78](https://github.com/bitcoin/bips/blob/master/bip-0078.mediawiki)) makes on-chain payments harder to trace. It is a BTCPay setting, not a Bitpify one: following [BTCPay's Payjoin guide](https://docs.btcpayserver.org/Payjoin/), the store needs a hot wallet (segwit or wrapped segwit) with at least one UTXO, and *Payjoin/P2EP* turned on in the store's general settings. A hot wallet keeps its keys on the BTCPay server, so keep only small amounts in it. Bitpify's checkout invoices are ordinary BTCPay invoices, so buyers whose wallets support PayJoin can use it. Bitpify's own test suite does not exercise PayJoin payments yet.

</details>

<details>
<summary><b>Locked out of the admin?</b></summary>

- **Forgot the password:** use *Forgot your password?* on `/admin/login`. It needs email set up (the Resend key in Settings → Notifications & integrations). Staff can also ask the owner for *Send reset link* in Settings → Staff.
- **A staff member lost their phone and recovery codes:** the owner uses *Reset two-step* in Settings → Staff.
- **The owner lost the authenticator app and the recovery codes:** nobody inside the admin can vouch for the owner, so this is an operator action. Self-hosting: `npx wrangler d1 execute <db> --remote --command "DELETE FROM cms_admin_totp WHERE owner_id = (SELECT id FROM cms_admins WHERE role = 'owner'); DELETE FROM cms_admin_passkeys WHERE admin_id = (SELECT id FROM cms_admins WHERE role = 'owner')"`, then sign in with the password and add new factors. Managed hosting: the operator does the same after verifying the owner.
- **Running without Cloudflare Access** (managed hosting): set `ADMIN_WITHOUT_ACCESS=1`. The Bitpify sign-in is then the only gate, so require two-step for everyone in Settings → Staff. Like any shop, it starts without the BTCPay variables: the owner connects BTCPay in Settings → Payments after the first sign-in (it is tested before it is saved). Until then checkout is closed and no order is reserved.

</details>

<details>
<summary><b>Make it your shop</b>: store.config.ts, public/ and the theme</summary>

1. **Admin → Online store → Customize** is where the look lives: logo, favicon, colours, fonts, header menu, announcement bar, footer and home-page sections.
2. **`store.config.ts`** sets who the shop is and its rules: name, URL, logo, currency, payment terms, shipping, order limits, carriers, the optional checkout checkbox and the “Why shop with us” points. `store.timeZone` is the IANA zone for admin dates and analytics (default `UTC`). Leave `payment.signedOff` false until you have reviewed the payment terms. Its `catalog` only adds your first products; after that, products are managed in **Admin → Products**. Many of these values can also be saved in Admin → Settings, where they override the file ([docs/settings.md](docs/settings.md)).
3. **`public/`** holds files served as they are. `public/brand/logo.svg` and `favicon.svg` are the defaults until you pick a logo and favicon in the theme editor.

```ts
export default defineConfig({
  store: { name: 'Example Mint', shopUrl: 'https://shop.example.com', logoUrl: '/brand/logo.svg', contactEmail: 'shop@example.com',
           tagline: 'Limited-run bullion and chips. Bitcoin only.' },
  identity: { orderIdPrefix: 'EXM', sealDomain: 'example-mint' },
  currency: 'EUR',
  payment: { signedOff: false, confirmationsBeforeShipment: 2, invoiceExpiryHours: 6, overpaymentReturnThresholdCents: 500,
             autoInvoice: true, expiryStock: 'release', expiryGraceMinutes: 60 },
  shipping: { domesticCountries: ['US', 'United States'], domesticCents: 300, internationalCents: 2500 },
  limits: { maxPerPiece: 10, maxOpenOrdersPerEmail: 2 },
  carriers: [{ id: 'dhl', name: 'DHL', trackingUrl: 'https://www.dhl.com/en/express/tracking.html?AWB={n}' }],
  checkout: { reassurance: [{ title: 'Numbered pieces', text: 'Every piece ships with a certificate.' }] },
  catalog: [ /* first products, copied into the database once */ ],
});
```

> [!WARNING]
> Set `identity.sealDomain` once, before your first order. It is part of every encrypted record, so changing it later makes all existing customer data unreadable. Changing `orderIdPrefix` later only affects new orders.

</details>

<details>
<summary><b>Theme editor reference</b></summary>

**Admin → Online store → Customize** opens the live theme editor.

| Area | What you can change |
|---|---|
| **Theme settings** | Logo (desktop and mobile width), favicon, colour schemes, typography (heading and body font, weight, size scale, letter case), layout (page width, section spacing, grid spacing), buttons, inputs, product cards, content containers, badges, animations (reveal on scroll, hover effect), social media links, custom CSS |
| **Checkout** | Styles the cart and checkout: colour scheme, corner radius, button and heading letter case, thumbnail shape, summary style and width |
| **Header group** | Announcement bar (rotating announcements, social icons) and the header (logo position, menu with one level of sub-links, sticky, separator, search, account and cart icons, a highlighted button) |
| **Template (product page)** | The product itself, plus a **Product recommendations** section (heading, up to 10 related products, columns, colour scheme; one per template), and any other section you add |
| **Template (home page)** | Image banner, rich text, featured products (all, a collection, or picked), collection list, image with text, multicolumn, collapsible content (FAQ), email signup (with an optional tag, e.g. a waitlist), contact form (also on page templates; messages are emailed to you, not stored), and for sites that explain rather than sell: hero (with a rotating last line, a command with a Copy button, or a full-screen video), image strip, expanding panels, slogan tabs, world network, layered showcase (pictures and status chips at different depths on scroll), feature grid, timeline (steps with commands along a line that fills on scroll), logo list (optionally scrolling), stats (optionally counting up), pricing, comparison table and code block (optionally with tabs) |
| **Theme library** | **Online store → Themes** loads a complete theme into the draft: *Shop* (the default storefront) or *Launch* (a site with a waitlist for a brand that isn't selling yet), optionally with the pages it links to. Those pages are created when missing, or their text replaced when you tick that option. A deployment can add its own themes with a module alias, without changing Bitpify (`src/theme/extraThemes.ts`) |
| **Theme files** | **Online store → Themes → Your themes** keeps your theme, downloads it as one file with its pictures, fonts and pages, and adds one from a file, a link or the [directory](docs/directory.md). A file is checked, shows what is inside, and never changes the live store by itself. See [docs/theme-files.md](docs/theme-files.md) |
| **Footer group** | Email signup, menus, text, social icons, copyright |
| **Password protection** | **Online store → Preferences** hides the store while you build it: visitors see a password page with your message and an email sign-up (tagged `password-page`), and only people with the password get in. Its layout is the *Password page* template in the theme editor. Staff use *View store* in the admin. Webhooks, email links, product images and the admin keep working, and `robots.txt` asks crawlers to stay out |
| **Editing** | Drag to reorder, hide, duplicate and remove sections and blocks. Click anything in the preview to select it. Desktop, mobile and full-screen preview, with a picker for which product, collection or page to preview. Undo and redo (Ctrl+Z / Ctrl+Shift+Z), Ctrl+S to save |
| **Drafts** | Save keeps a draft while the live store stays as it is. Publish makes it live. Every publish is kept in the version history and can be restored into the draft |

**Fonts** are 26 open-source variable fonts, served from your own domain, so no visitor IP reaches a font CDN. You can also upload your own `.woff2`. Staff with the *Theme* permission can edit and publish; only the owner can change custom CSS. The theme is stored in D1 (`theme`, `theme_history`) and its schema lives in `src/theme/schema.ts`: a setting or section added there appears in the editor.

</details>

<details>
<summary><b>External storefront</b>: keep your own site and use Bitpify for checkout and the admin</summary>

If your site may send buyers to the shop's own checkout, use the [Storefront API](docs/storefront-api.md): it works from any address and is much less to build. What follows is for a site on the **same** address that also has a checkout page of its own.

Route only `/admin*`, `/account*` and `/api/cms/*` to the Worker. Your checkout then POSTs JSON to `/api/cms/orders`, from the same origin:

```json
{
  "lines": [{ "slug": "silver-bar-1oz", "qty": 1 }],
  "buyer": { "name": "…", "email": "…", "country": "…", "address": "…", "city": "…", "postalCode": "…", "phone": "…", "note": "…" },
  "acks": { "payInvoicedAmount": true, "readPayPage": true },
  "turnstileToken": "…",
  "website": ""
}
```

| Response | Meaning |
|---|---|
| `201 {orderId, receiptToken}` | Stock reserved. `GET /api/cms/orders/<id>/summary?t=<receiptToken>` returns the lines and total for the thank-you page, with no buyer data |
| `400 invalid` + `field` | A field failed validation. `lines.slug` means the product isn't for sale; `lines.addons` (with `slug` and a `message`) means an [add-on](docs/selling.md#add-ons) is missing, too long or no longer offered; `lines.total` (with `minOrderCents` and a `message`) means the order is under the smallest one of the buyer's [catalog](docs/business.md#catalogs); `lines.qty` means the quantity does not fit the item's [quantity rule](docs/selling.md#quantity-rules) (then with `slug`, `rule` and a `message`), or is not a whole number from 1 to 10,000 |
| `409 duty_changed` + `dutyCents` | `duty` is not what the [import duties](docs/duties.md#for-programs) of the delivery country come to; show the new total and send again |
| `409 market_changed` | The shop has [markets](docs/markets.md#for-programs), and `market` is not the one of the delivery country at today's rate. Load the prices again with `GET /api/cms/cart-lines?keys=…&country=…`, show the new total, then retry |
| `409 terms_changed` | `payLater` is not the company's [payment terms](docs/business.md#payment-terms) any more, or the order goes over its limit. Ask `POST /api/cms/discounts/preview` again and look at `terms` |
| `409 deposit_changed` | `deposit` is not what these items ask for now. Ask `POST /api/cms/discounts/preview` again, show the buyer `deposit.nowCents`, then retry |
| `409 order_stopped` + `messages` | A [rule of yours](docs/checkout-blocks.md#for-a-checkout-page-of-your-own) stops this order; show the messages |
| `409 checkout_changed` | A checkout question was reworded since the page was opened; load it again. A required one without an answer is `400 invalid` with `field: "answers"`, `part` and `message` |
| `403 turnstile_failed` | The bot check failed |
| `409 out_of_stock` + `slug` | Not enough stock; nothing was reserved |
| `409 backorder_changed` + `slug`, `stock`, `backorder` | Part of the order would be [backordered](docs/selling.md#backorders) and `lines[].backorder` did not carry that date; show `backorder` to the buyer and send it again. Nothing was reserved |
| `409 not_shippable` + `slug` | The item is in stock, but at no location that ships to this country |
| `409 shipping_changed` + `shippingRate`, `shippingCents` | The rate's price comes from a carrier and `shippingCents` was missing or is no longer right; show the new price and send again |
| `409 delivery_changed` + `times` | The [local delivery](docs/local-delivery.md#for-programs) time in `delivery` is not free any more; let the buyer pick one of `times` and send again |
| `409 vat_changed` + `why` | The page showed the total without VAT, but VAT is due; show the new total and send again |
| `429 too_many_open_orders` | This email already has the maximum number of unpaid orders |
| `429 rate_limited` | This IP placed the maximum number of orders in the last hour |
| `503 not_configured` | The encryption keys, Turnstile or the database aren't set up |

Search from your own site with `GET /api/cms/search?q=<words>&limit=20`. It returns `products`, `collections`, `pages`, `articles` and `entries`, each with a `url`, and finds only what the store shows visitors. Account pages can use your site's header and footer: set `SITE_SHELL_URL` to a page on your site that contains a `#cms-root` element.

</details>

**How the project is funded.** Bitpify is built by one maintainer. Self-hosting is free and stays AGPL, with nothing held back. A paid managed hosting service at Bitpify.com, for merchants who do not want to run their own Cloudflare account, is planned and its prices are not set yet. It runs the same code.

## Upgrading

Read [CHANGELOG.md](CHANGELOG.md) for every version you are skipping, then:

```bash
git pull && npm ci
npm run upgrade:check                             # what will change; stops you if a step needs more than the two below
npx wrangler d1 time-travel info bitpify          # note the bookmark: your restore point
npx wrangler d1 migrations apply bitpify --remote # applies only the new migrations, in order
npx wrangler deploy
```

`upgrade:check` only reads. It shows the version running at your `PUBLIC_URL` (the `CORE_VERSION` variable, if you set it), the migrations that `migrations apply` will run, and the release notes you are crossing. It exits with 1 if the database is ahead of your checkout or a migration says it needs a manual step, and with 2 if it could not check. It reads `wrangler.toml`, or `wrangler.jsonc` on a copy made with the Deploy to Cloudflare button (once Cloudflare has filled in its `database_id`), and works on Windows too. `--local` checks the `wrangler dev` database; `--config` and `--url` point it elsewhere (a `wrangler.jsonc` usually has no `PUBLIC_URL`: pass `--url`).

Migrations run before the deploy. So far they only add tables and columns, so the running version keeps working until the new one replaces it; the changelog says so if a release ever breaks that.

<details>
<summary><b>Rolling back and backups</b></summary>

**Rolling back.** `npx wrangler rollback` puts the previous Worker version back. If you also need the old data, run `npx wrangler d1 time-travel restore bitpify --bookmark=<restore point>`. It overwrites the database in place, losing orders placed since the bookmark, and prints a bookmark you can use to undo it. Time Travel goes back 7 days on Workers Free and 30 days on Workers Paid.

**Backups.** Time Travel covers mistakes within that window. For a copy you keep yourself, `npx wrangler d1 export bitpify --remote --output=backup.sql` exports the whole database. Customer details stay sealed in it, but treat it as sensitive anyway. Product photos live in R2: copy the bucket with any S3-compatible tool.

</details>

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md) first. Before opening a pull request, run the checks below and add a `CHANGELOG.md` entry.

Once our [Contributor License Agreement](CLA.md) is in force you'll be asked to sign it on your first pull request. It is a draft pending legal review, and the check is off until then, so nothing is asked of you yet. You keep your copyright, and we promise that your contribution will always stay available under AGPL-3.0 or another OSI-approved open-source license.

```bash
cp .dev.vars.example .dev.vars   # DEV=1 and local test secrets; npm test copies this if it is missing
npm run typecheck        # tsc over src/
npm run typecheck:test   # tsc over test/ as well; CI runs both
npm run test:unit        # unit suites on Miniflare D1: seal, stock, checkout, refunds, webhooks, access, races…
npm test                 # end-to-end: storefront, checkout, admin, accounts on wrangler dev (a few minutes)
npm run demo             # local shop and admin with a month of demo orders
```

Node 22.6 or later. `npm run test:unit` runs anywhere Node does, Windows included. `npm test` and `npm run demo` need a POSIX shell and `curl`: use Linux, macOS or WSL.

<details>
<summary><b>Project layout</b></summary>

```
store.config.ts      your shop: identity, payment terms, shipping, carriers, first products
public/              logo, favicon, seed product images, fonts/, storefront and theme-editor scripts (js/)
src/core/            config, products, stock, checkout, sealing
src/lib/             auth, BTCPay, mail, media (R2), retention, passkeys, BTC rate…
src/routes/          shop, account, api, admin/
src/theme/           theme schema, defaults, renderer, fonts, CSS
src/views/           JSX layouts and pages, CSS
migrations/          D1 schema (0001_shop … 0104_directory)
scripts/             key generation, stock seeding, demo data
test/                unit tests (node --test) and end-to-end checks
docs/                threat model, settings map, managed hosting, admin design rules
```

</details>

## Roadmap

**2.0.0** is the current release, and opens Bitpify up: orders in the admin API, apps by other developers, a shop front of your own on any address, orders prepared by AI assistants, your own questions and rules at checkout, and a free directory of apps and themes. What each version added is in [CHANGELOG.md](CHANGELOG.md).

**Planned**

- [ ] Labels and live prices with more carriers
- [ ] Native-speaker reviews of the six beta languages
- [ ] Signed requests, order updates and the MCP transport in the Universal Commerce Protocol (the catalog, carts and checkouts the buyer finishes exist)
- [ ] **Bitpify.com managed hosting**. Self-hosting stays free and AGPL.

**Before we call it audited**

- [ ] Independent security audit of payments, the webhook, admin sign-in, money features and customer-data encryption
- [ ] Screen-reader pass (NVDA, VoiceOver); contrast, focus and keyboard paths are already tested
- [ ] Lawyer review of the contributor agreement and trademark policy ([CLA.md](CLA.md), [TRADEMARKS.md](TRADEMARKS.md))

<details>
<summary id="known-limits"><b>Known limits</b></summary>

- **No external security review yet.** Internal reviews, automated scans and a threat model, but no independent human audit. Treat the security as unaudited until then.
- **Mocked services in tests.** The tests use mock versions of BTCPay, Resend and the parcel-tracking API; the optional `Regtest e2e` workflow runs the same suite against a real BTCPay Server in regtest on demand.
- **New in 2.0 and not yet used in the wild.** Apps, the Storefront API and orders through AI assistants were tested with the examples in this repository, not yet with another developer's app, a front end on a second real domain or a real assistant. All are off until you use them.
- **A small theme library.** Two built-in themes (Shop and Launch), and a few free ones in the [directory](docs/directory.md). It has no apps yet.
- **Fixed account layouts.** Home, product, product grid and page templates are built from sections. The account, blog, search, collections list and “Paying with Bitcoin” pages have a fixed layout; they follow your colour schemes, fonts, buttons, header and footer. The cart and checkout are styled from the theme editor's Checkout group.
- **Sample products are added once.** `catalog` in `store.config.ts` is copied in on the very first start, and only if the database has no products. Deleting the samples is permanent.
- **Refunds are pull payments.** With BTCPay, the admin creates the refund there, but the buyer still has to claim it with a wallet, and BTCPay sends the money. With Bitpify Payments, you send it from your own wallet. Overpayments are flagged on the order; returning the difference is manual. The refund path is tested against BTCPay's documented API and a mock, not yet a live server.
- **Webhooks are at-least-once.** A receiver can see an event twice; every delivery carries a unique `Bitpify-Delivery` id and the event `id` in the body, so de-duplicate on those.
- **Resized photos need the optional Images binding.** Without it the original upload is served (up to 8 MB per photo).
- **Live parcel tracking covers six carriers.** DHL (Express included), FedEx, UPS, InPost, Nova Poshta and Ukrposhta. For every other carrier the admin keeps the tracking number and a link, and you mark delivery yourself. DHL's free key allows 250 lookups a day; Ukrposhta needs the status-tracking bearer from a Ukrposhta contract.
- **VAT, not every tax.** A standard rate and tax classes per country, inside the listed prices or added at checkout, and reverse charge for EU businesses (Settings → Taxes and duties). Northern Ireland (XI) numbers and US-style sales tax by state are not modelled. None of it is tax advice.
- **Live carrier prices need the carrier's currency.** Hryvnia for Nova Poshta, zloty for InPost, and for FedEx, UPS and DHL Express the currency they answer in, usually that of your account. In any other currency your own price is used; labels work in every currency.
- **Weights are per product, not per variant.** Weight-based shipping rates see the product's grams.
- **Analytics count a visitor once per day.** A visitor is a hash with a salt that is deleted the next day, so a returning visitor counts again, and one person on two devices counts twice. That is the price of no cookies and no stored IP addresses.
- **Stock from an expired or invalid invoice is released after a grace period** (`payment.expiryGraceMinutes`, default 60). A payment after that is flagged, not marked paid. Set `payment.expiryStock` to `hold` to keep the stock until you decide.

</details>

## Community and support

- **Questions and bugs:** [GitHub issues](https://github.com/Bitpify/Bitpify/issues). Say what you did, what you expected and what happened.
- **Security:** report privately through a [security advisory](https://github.com/Bitpify/Bitpify/security/advisories/new). See [SECURITY.md](SECURITY.md).
- **Changes:** [CHANGELOG.md](CHANGELOG.md) lists every change, with a migration note where one is needed.
- **Trademark or licensing questions:** legal@bitpify.com.

## License
Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

Bitpify is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, version 3 only. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [LICENSE](LICENSE) file for details.

SPDX-License-Identifier: AGPL-3.0-only

Self-hosting is free and stays AGPL. If you run a modified version for users over a network, the AGPL requires you to offer them your version's source code, for example by pointing the "Powered by Bitpify" link to it (the `sourceUrl` setting in `store.config.ts`, which defaults to the official repository). Your `store.config.ts`, your `public/` files and your data remain your own.

## Trademarks
"Bitpify" and the Bitpify logo are trademarks of MrCryptHODL. The AGPL-3.0 license does not grant any rights to use them (see section 7(e) of the license). You may refer to Bitpify factually and show "Powered by Bitpify". Hosting services and forks need their own name. See [TRADEMARKS.md](TRADEMARKS.md).

Third-party files keep their own licences: the fonts in `public/fonts/` are under the SIL Open Font License 1.1 (a copy sits next to each font), and the social icons come from [Simple Icons](https://simpleicons.org/) (CC0).

<div align="center"><sub>Made for shops that only take Bitcoin.</sub></div>

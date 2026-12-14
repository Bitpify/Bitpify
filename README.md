<div align="center">

<a href="https://github.com/Bitpify/Bitpify">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/bitpify-receipt-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/bitpify-receipt-logo-light.svg">
    <img alt="Bitpify" src=".github/assets/bitpify-receipt-logo-light.svg" height="72">
  </picture>
</a>

<h3>The all-in-one, Bitcoin-only store</h3>

<p>
  Storefront, checkout, customer accounts and admin in one Cloudflare Worker.<br>
  Paid on-chain to your own BTCPay Server. No card processor, no custodian.
</p>

<p>
  <a href="LICENSE"><img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-F7931A?style=flat-square"></a>
  <a href="https://github.com/Bitpify/Bitpify/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Bitpify/Bitpify/ci.yml?branch=main&label=CI&style=flat-square"></a>
  <a href="https://github.com/Bitpify/Bitpify/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://img.shields.io/github/actions/workflow/status/Bitpify/Bitpify/codeql.yml?branch=main&label=CodeQL&style=flat-square"></a>
  <a href="package.json"><img alt="Version 1.4.1" src="https://img.shields.io/badge/version-1.4.1-3f3f46?style=flat-square"></a>
  <a href="#known-limits"><img alt="Status: 1.0, independent audit pending" src="https://img.shields.io/badge/status-1.0_·_audit_pending-EAB308?style=flat-square"></a>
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

Bitpify is an open source Bitcoin store for merchants who only take Bitcoin, with everything a real shop needs built in. Customers pay on-chain through your own [BTCPay Server](https://btcpayserver.org/). The whole shop (storefront, checkout, customer accounts and admin) runs as one [Cloudflare Workers](https://workers.cloudflare.com/) app on D1 and R2, and you can read, change and run all of it under the AGPL-3.0.

<table>
<tr>
<td width="25%" valign="top"><b>You hold the money</b><br>Payments go to your BTCPay Server and your wallet. No card processor, no custodian, no Lightning by design.</td>
<td width="25%" valign="top"><b>A complete shop</b><br>Catalog, digital products, subscriptions, orders, email, reviews, discounts, shipping, VAT and a live theme editor, with no plugins to bolt on.</td>
<td width="25%" valign="top"><b>Private by default</b><br>Customer details are encrypted before they reach the database and erased on a schedule. Analytics use no cookies.</td>
<td width="25%" valign="top"><b>Yours to run</b><br>Self-host it on your own Cloudflare account for free, or wait for managed hosting. Same code, nothing held back.</td>
</tr>
</table>

## Start here

| If you want to… | Go to |
|---|---|
| See it running in two minutes | [Quick start](#quick-start) |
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

Everything below ships in the box and is covered by the test suite. [CHANGELOG.md](CHANGELOG.md) has the detail behind each line.

> [!NOTE]
> **On `main`, not yet in a release:** collection filters, [discounts that combine](#combining-discounts), [exchanges](#exchanges), [store credit and gift cards](#store-credit-and-gift-cards) (both off until you turn them on), [changes to a paid order](#changing-a-paid-order), [custom fields](#custom-fields), an admin API (off until you turn it on), a product feed (off until you turn it on), header sub-links, a contact form, [price breaks and wholesale prices](#price-rules) and [product bundles](#bundles). Upgrading needs migrations 0058 to 0061, 0065 to 0068 and 0070; see [CHANGELOG.md](CHANGELOG.md).

> [!NOTE]
> **New in 1.4:** sell in up to seven languages (off until you turn one on), each at its own addresses, with your content translated by hand or drafted by Google Cloud Translation. 1.4.1 adds a monthly limit on those drafts. See [docs/i18n.md](docs/i18n.md) and the [CHANGELOG](CHANGELOG.md).

<table>
<tr>
<td width="50%" valign="top">

**🛍️ Storefront**

- Home, shop grid, collections, product pages, blog and pages, with header sub-links
- Filter by price, options and stock, with no JavaScript needed
- Search across products, collections, pages and posts, and a contact form that stores nothing
- Cart page or slide-in drawer, with discount codes
- Prices in BTC first with your currency underneath, or fixed BTC prices
- A password page while you build

</td>
<td width="50%" valign="top">

**🎨 Theme editor**

- Live editor with desktop, mobile and full-screen preview
- Private drafts; every published version can be restored
- Colour schemes, 26 self-hosted fonts, a styled cart and checkout
- Sections: hero, slideshow, video, FAQ, contact form, pricing, stats and more
- Built-in themes: Shop and Launch

</td>
</tr>
<tr>
<td width="50%" valign="top">

**🌍 Languages**

- English plus French, German, Spanish, Portuguese, Italian and Ukrainian, off until you turn one on
- The six are beta: drafted by Claude, awaiting a native speaker's review
- Each language at its own addresses (`/fr/shop`); emails in the shopper's language
- Translate products, collections, pages, blog and policies
- Optional Google Cloud Translation drafts, with a monthly limit · [docs/i18n.md](docs/i18n.md)

</td>
<td width="50%" valign="top">

**🔎 Search engines and discovery**

- Server-rendered pages with canonical links and structured data
- A sitemap and hreflang links for every language
- Search titles and descriptions per product, collection, page and post
- A redirects manager, and optional page caching ([docs](docs/html-caching.md))
- Optional read-only catalog for AI shopping agents, UCP ([docs](docs/ucp.md))
- Optional product feed for shopping services ([docs](docs/product-feed.md))

</td>
</tr>
<tr>
<td width="50%" valign="top">

**📦 Catalog and inventory**

- Up to 3 options per product; each variant has its own price, stock, SKU and photo
- Digital products: download limits and licence keys
- [Product bundles](#bundles): fixed sets at their own price, sharing their items' stock
- Pre-orders, pay what you want, compare-at price and cost per item
- [Backorders](#backorders): keep selling at zero stock, with a ship date
- Collections by hand or by rule (tag, type, price, stock)
- Custom fields of your own on products and collections
- Optional admin API for your own programs, with scoped, expiring tokens ([docs](docs/api.md))
- Available and Committed stock, CSV import and export

</td>
<td width="50%" valign="top">

**₿ Bitcoin payments**

- On-chain to your own OpenTill or BTCPay Server, connected and tested in Settings
- Stock held while the invoice is open, released if it expires
- Underpaid, overpaid, paid twice or late: a one-click fix each
- Refunds from the order page (BTCPay pull payments; OpenTill: from your wallet)
- Transaction id kept per order, with an optional explorer link

</td>
</tr>
<tr>
<td width="50%" valign="top">

**🧾 Orders and fulfilment**

- Badges, tabs, tags, saved views and bulk actions
- Draft orders, and edit a request before you invoice it
- Partial shipments, tracking per parcel, packing slips and invoices
- Returns with restock and refund, and [exchanges](#exchanges) with a new invoice for a dearer item
- [Change the items of a paid order](#changing-a-paid-order) before it ships
- Order emails at every step, with wording you can change

</td>
<td width="50%" valign="top">

**🚚 Shipping and taxes**

- Zones with flat, free-over and weight-based rates
- Pickup (address shown once paid) and parcel lockers
- Live tracking for Nova Poshta, DHL, InPost and Ukrposhta; links for any carrier
- VAT per country: none, included or added at checkout
- Phone rule per zone; digital-only carts skip the address

</td>
</tr>
<tr>
<td width="50%" valign="top">

**👤 Customers and accounts**

- Sign in with a password or an emailed code, optional two-step
- Order history, tracking, buy again, returns and saved addresses
- Shoppers can download their data or delete their account
- Customer notes, tags, saved segments, CSV import and export
- Product reviews with verified buyers and moderation (off by default)

</td>
<td width="50%" valign="top">

**💌 Selling and marketing**

- Discount codes and automatic discounts: amount off, buy X get Y, free shipping, and [combinations you allow](#combining-discounts)
- [Store credit and gift cards](#store-credit-and-gift-cards), off until you turn them on
- Subscribe and save: every renewal gets its own Bitcoin invoice
- [Quantity price breaks and wholesale prices](#price-rules) for everyone or a customer segment
- Bitpify Email: block-built campaigns, scheduling and automations
- Click counts with no open pixel; bounces unsubscribe automatically
- Abandoned-checkout recovery, by hand or automatically

</td>
</tr>
<tr>
<td width="50%" valign="top">

**🔐 Security and privacy**

- Names, emails, addresses and phones sealed (X25519, AES-256-GCM)
- Erased 30 days after delivery; every view or export is logged
- Cloudflare Access, passkeys or authenticator codes, breach-checked passwords
- A strict content security policy with no inline scripts
- Order limits per item, email and IP; fails closed without its keys

</td>
<td width="50%" valign="top">

**🧰 Team and operations**

- Staff access per area; refunds stay with the owner
- An owner-only activity log of every change
- Analytics with no cookies: visitors, sales in BTC, funnel, top products
- Signed webhooks, and alerts on ntfy or Telegram
- Managed-hosting switches: claim link, forced two-step, suspend, health check

</td>
</tr>
</table>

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
  w -->|"invoices · webhook back"| btc[BTCPay Server]
  btc --> chain{{Bitcoin on-chain}}
  w --> mail[Resend email]
  w --> ping[ntfy / Telegram]
```

Prices always come from the products table, never from the browser. BTCPay only gets the order id and a list of items, nothing that identifies the buyer.

**Built with:** Cloudflare Workers, [Hono](https://hono.dev/), TypeScript, D1 (SQLite), R2, BTCPay Server, passkeys (WebAuthn), Resend and Cloudflare Turnstile.

<details>
<summary><b>Routes</b></summary>

| Path | What |
|---|---|
| `/`, `/shop`, `/shop/<product>` | Storefront: home, all products, product pages |
| `/sitemap.xml`, `/robots.txt` | Generated from your products, collections, pages and posts |
| `/search?q=` | Store search: products (by name, SKU, type, tags, specs, description), collections, pages and blog posts |
| `/collections`, `/blogs/<blog>`, `/pages/<page>` | Collection pages, the blog, and the pages you write |
| `/shop/cart`, `/shop/checkout`, `/shop/order/received` | Cart, checkout, order confirmation |
| `/download/<order>/<file>` | Paid digital downloads, behind a signed link |
| `/health` | `{ok, suspended, version}` for uptime checks |
| `/pay-with-bitcoin` | How paying works, written from your payment terms |
| `/account*` | Sign-up, order history and tracking, saved addresses, newsletter |
| `/admin*` | Home, orders, products, collections, discounts, inventory, customers, analytics, content, Bitpify Email, redirects, settings (including email wording and webhooks) |
| `/api/cms/*` | Checkout, order summary, discount and shipping preview, store search, analytics beacon, BTCPay and Resend webhooks, checkout prefill, newsletter |
| `/email/*` | Bitpify Email click counter: counts the click on a link, then redirects |
| `/api/admin/v1/*` | Admin API for your own programs, when turned on: bearer token only ([docs/api.md](docs/api.md)) |
| `/.well-known/ucp`, `/ucp/catalog/*` | UCP profile and read-only catalog search for AI shopping agents, when turned on (Online store → Preferences → AI shopping agents) |
| `/product-feed.xml` | Product feed for shopping comparison services, when turned on (Online store → Preferences → Product feed). Some services require a conventional payment method and may reject a Bitcoin-only shop, so acceptance is not guaranteed ([docs](docs/product-feed.md)) |

</details>

<details>
<summary><b>Order lifecycle, invoices and refunds</b></summary>

```mermaid
stateDiagram-v2
  direction LR
  [*] --> reserved: checkout (stock held)
  reserved --> awaiting_payment: BTCPay invoice (checkout, or staff)
  awaiting_payment --> paid: BTCPay settled
  paid --> shipped: tracking number
  shipped --> delivered: carrier scan or manual
  reserved --> cancelled
  reserved --> expired: never invoiced
  awaiting_payment --> expired: invoice ran out
  paid --> cancelled: refunded
  delivered --> [*]: customer data erased after 30 days
```

Refunds are issued from the order page: Bitpify creates a BTCPay pull payment for the amount (up to what was paid, minus earlier refunds), and the buyer collects it with their own wallet. Orders can ship in several parcels; the order is “Partly shipped” until the last one goes.

**Checkout invoices.** `payment.autoInvoice` defaults to **on**. As soon as checkout reserves the stock, Bitpify creates one BTCPay invoice and sends the buyer to it. Set it to `false` to approve each order by hand: checkout then takes the order request even before BTCPay is connected, the buyer gets a "We received your order" email at once (nothing is charged), and the order stays reserved until a staff member approves it (quotes shipping and creates the invoice) or declines it (the order is cancelled, the stock goes back on sale and the buyer is emailed). Approving needs BTCPay to be connected. A request nobody decides on expires like any other (48 hours by default). Payment terms can also be changed by the owner in Settings → Payments.

If BTCPay is down or returns an error, the order **stays reserved**, staff get a notification, and the buyer sees a “we’ll email you an invoice” page. The every-minute job retries up to five times (the checkout attempt counts), waiting 1 minute, then 5, 15 and 60. After the fifth failure, staff send the invoice by hand. A request still reserved after 48 hours expires: its stock goes back and the buyer’s details are erased (change the window, or set `0` to keep requests, under Settings → Privacy).

Replacing an invoice marks the previous one Invalid in BTCPay first, so the buyer cannot pay both; an invoice that is already paid is not replaced. A retry or double submit never creates a second invoice for the same order, and invoices are bound to the BTCPay connection that created them.

**When an invoice expires.** `payment.expiryStock` defaults to `release`. When BTCPay reports the invoice **Expired** (nothing paid) or **Invalid**, the stock stays reserved for `payment.expiryGraceMinutes` (default 60), then the every-minute job marks the order expired and returns the stock. Set the grace to `0` to release on the webhook itself. A payment during the grace still completes the order. A payment after release does **not** mark the order paid; it is flagged so staff can refund it or ship by hand. A partial payment is never released automatically. Set `expiryStock` to `hold` to only flag the order.

**Processing** means BTCPay has seen the transaction and is waiting for `confirmationsBeforeShipment`. The order becomes paid when BTCPay reports **Settled**.

</details>

### Combining discounts

Each discount says which others it may combine with: product discounts (amount off products, buy X get Y), order discounts and free shipping. Two apply together only when each allows the other. Product discounts come off first, at most one per cart line, then order discounts on what is left, and the total never goes below zero. A shopper can enter up to 5 codes; automatic discounts take part, and the order gets the allowed set that saves the most.

### Price rules

*Discounts → Price rules* lowers the price of products from a quantity up, for everyone or for the signed-in customers (verified email) in one saved segment, with an optional minimum order (gift card, subscription and pay-what-you-want lines don't count towards it). Variants of a product count together. Where several rules fit, the buyer gets the lowest price; rules don't add up, and each says whether discount codes can be used on top. Pay-what-you-want, gift card and subscription lines keep their normal price, and staff-created orders are not repriced.

### Bundles

A bundle is a product with its own price, made of set quantities of other products or variants: open a product and use *Make this product a bundle*. It has no stock of its own (saving it sets that count to 0): it is available as many times as its items allow, and selling one reserves them in the same transaction as the order, so a bundle and one of its items bought at the same moment cannot oversell. The product page lists the contents, order pages and packing slips show them, and each order keeps the items it was placed with, whatever the bundle holds later. Give the bundle a weight, or leave it empty to use its items' weights together.

Not supported, and refused with the reason: choosing your own items, a bundle inside a bundle, a digital, gift card or pay-what-you-want bundle or item, a bundle sold as a subscription, and pre-order items (put the pre-order note on the bundle). Returns and exchanges take whole bundles. Items must be active products, so that a bundle's page never names an unpublished one. An item that is later unpublished or archived makes its bundles unavailable, and their contents are not listed. On an order made before a bundle changed, staff can lower that line or take it off, but not add more of it.

### Store credit and gift cards

Both are off by default. Each is a balance that pays part or all of an order; the Bitcoin invoice is for the rest, and an order covered in full is paid with no invoice.

- **Store credit** (Settings → Store credit) is held by a customer account with a verified email. Only the owner adds it, up to 500.00 at a time; staff with the *Store credit and gift cards* permission can remove it. Both need a reason, and the owner can refund an order to it.
- **Gift cards** (Settings → Gift cards): set a product's Delivery to *Gift card*. Once an order for it is fully paid, a code is emailed to the buyer, and whoever has it can pay with it at checkout, in one go or bit by bit. A card can't buy a gift card.
- **Codes can't be read back.** Only a keyed hash of each code is stored, so a lost code is replaced from the buyer's order. Keep `PII_INDEX_KEY`: changing it voids every code.
- **Refunds stay where they came from.** What a gift card paid goes back to that card, and what store credit paid goes back to store credit, never to bitcoin. The part paid in bitcoin is refunded in bitcoin, or to store credit if the owner chooses. Void a card before refunding its purchase.
- **Before you turn them on:** outstanding balances are money you owe your customers. Check how to book them, and the rules on expiry and cash refunds where you sell. Neither feature has had an independent security audit.

### Custom fields

The owner adds fields under *Settings → Custom fields*: text, long text, number, yes/no, date or web address, for products or for collections (up to 30 of each). Staff fill them in on the product or collection page. A filled field marked *Show on the page* is listed on its storefront page; the theme editor's *Custom field* section places one field wherever you want it in the product or collection template. Product fields are also columns `field:<key>` in the product CSV export and import. A web address must be `https://`, `http://` or a path of your shop. Names and values are not translated, and everything in them is public once shown.

### Backorders

Give a product or variant a ship date under *Admin → Inventory*, or in the product CSV (`backorder_date`, `YYYY-MM-DD`), and it keeps selling when its stock reaches zero. An empty or past date turns it off, which is the default. Digital products and gift cards can't be backordered. Neither can a bundle: it sells only what its items have in stock, even when one of them takes backorders on its own.

- **What buyers see:** an *On backorder* note with the date on the product page, in the cart, at checkout, on the order page and in the order emails. If an item went on backorder or its date changed while they were shopping, checkout asks them to look again before the order is placed. It checks the date, not the count: with the same date, more units may be backordered than the page showed.
- **Stock:** it never goes below zero. The order records how many units it is waiting for. When stock comes in, it is set aside for waiting orders first (paid ones, then the oldest) before anyone else can buy it. The *Waiting* column on the Inventory page shows what is still owed.
- **Orders:** staff see which units are waiting. The shop does not hold back shipping, so check the order before you mark it shipped. The items of a paid order with a backorder can't be changed. Staff orders, exchanges and subscription renewals may also backorder.
- **Programs:** your own checkout must send the date it showed as `lines[].backorder`, otherwise a backorder is refused with `409 backorder_changed`.

### Admin API

Off until the owner turns it on under *Settings → API access*. A token can read or write products and inventory and read orders (without any buyer data), expires after at most a year, is shown once and can be revoked. It cannot reach settings, staff, secrets, customers, refunds, store credit or gift cards. See [docs/api.md](docs/api.md).

### Exchanges

On a shipped order (a pickup order once collected), *Returns → Exchange* swaps returned items for other variants or products. Check the price, then confirm. The replacement becomes its own order: stock is held at once, it ships and tracks like any order, and shipping on it is free.

- **The value of a returned item is what the buyer paid for it**: after the order's discount, VAT included, without shipping or tip. Replacements are priced at today's prices. The owner can tick *Waive any price difference*, for example for a size swap of an item bought with a discount.
- **Equal or cheaper:** only the owner can confirm it, because there is nothing to pay and the replacement can ship before the returned items are back. It is then ready to ship and the buyer is emailed. A difference stays refundable on the original order; send it with *Refunds* (OpenTill: from your own wallet).
- **Dearer:** the buyer gets a Bitcoin invoice for the difference. The replacement cannot ship until it is paid. If it expires unpaid, the order closes, its stock goes back and the exchange counts as never made.
- **Returned items:** mark them *Items received* and choose whether they go back in stock. To undo an exchange, cancel the replacement order before it ships.

Not covered: digital items, an order that is itself a replacement, orders not fully shipped, and orders whose buyer details were already erased (30 days after delivery).

### Changing a paid order

Before anything of a paid order has shipped, the owner can add, remove or swap its lines: *Change items* on the order page. Check the price, then confirm.

- **Prices:** lines already on the order keep the price the buyer paid, also when you raise their quantity; added products use today's price. An order with a discount can't be changed, because it doesn't record which line the discount came off. Shipping and any tip stay as they are.
- **Equal or cheaper:** items, stock and totals change at once. The difference is owed to the buyer: the order page shows it and pre-fills *Refunds* with it (to Bitcoin, store credit or a gift card as for any refund). Nothing is sent by itself.
- **Dearer:** the extra stock is held and the buyer is emailed a second Bitcoin invoice for the difference. The order cannot ship until it is paid, and the items change only then. If the invoice expires, or you cancel the change, the order stays as it was. Money that arrives on a dropped invoice is listed under *Payment issues*.

Not supported, and refused with the reason: shipped or partly shipped orders; orders with a refund, return or open payment issue; pre-orders, subscription orders, exchange replacements; digital items and gift cards; adding pay-what-you-want items; a difference under 1.00; a higher total on an order paid fully with store credit or a gift card, or with a payment app that holds invoices for manual approval. The VAT rate and shipping price are not re-quoted, and no outbound webhook is sent for a change.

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

**Self-hosting** is free and stays AGPL. You need a Cloudflare account with your domain (Workers, D1, R2 and Access; the free tiers are enough to start), a BTCPay Server store with an on-chain wallet, and a Resend account for email.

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
npx wrangler secret put BTCPAY_API_KEY          # cancreateinvoice + canviewinvoices + canmanageinvoicestatus
npx wrangler secret put BTCPAY_WEBHOOK_SECRET
# Resend, ntfy, Telegram and Nova Poshta keys are pasted in Admin → Settings → Notifications & integrations
# (stored encrypted); `wrangler secret put RESEND_API_KEY` etc. still works and is the fallback.
npx wrangler deploy
```

**Managed hosting.** A managed Bitpify at bitpify.com, for merchants who do not want to run their own Cloudflare account, is coming. The code already supports it: with `ADMIN_WITHOUT_ACCESS=1` the Bitpify sign-in is the only admin gate, and the owner connects BTCPay in Settings → Payments after the first sign-in. The first owner is invited with a signed link (`ADMIN_CLAIM_SECRET`) and two-step sign-in can be forced for everyone (`ADMIN_REQUIRE_2FA=1`): see [docs/managed-hosting.md](docs/managed-hosting.md). [docs/settings.md](docs/settings.md) lists where every setting lives.

<details>
<summary><b>After the first deploy</b></summary>

1. **Back up the keys.** Keep the private key, the index key and the pepper offline, in at least two places. If you lose the private key, every stored address is gone for good.
2. **Set up a payment app.** Bitpify works with two, side by side: **OpenTill** (a watch-only checkout you run on your own Cloudflare account) and **BTCPay Server**. Pick one in Settings → Payments; the rest of this step is the same for both, and the `BTCPAY_*` variable names are used for either. An OpenTill API key starts with `otk_`; with OpenTill, add this shop's address under *Settings → Return addresses* in the OpenTill dashboard so buyers are led back after paying (without it the invoice still works, and the order's timeline says what to add). OpenTill is pre-alpha software: read its own status notice before you take real payments, and note that by default it caps each invoice at 0.01 BTC per store. It never holds your funds, so refunds are sent from your own wallet, not from Bitpify. If your OpenTill store holds new invoices for approval, the order waits as *Awaiting approval* until you decide it in the OpenTill dashboard; the buyer is emailed the invoice when you approve (at the amount you approve), and the order is cancelled and its stock restored if you decline. Connect it with the `BTCPAY_*` variables, or after the first sign-in in Settings → Payments (tested before it is saved). Until it is connected the shop and admin run, checkout says the shop isn't taking orders yet, and the admin home says what to do. Add a webhook pointing to `https://<your domain>/api/cms/btcpay/webhook`, for all invoice events. Use the on-chain wallet only: turn off Lightning, or set `BTCPAY_PAYMENT_METHODS` to the on-chain payment method (`BTC-CHAIN` on BTCPay 2.x). Checkout creates the invoice itself while `payment.autoInvoice` is true (the default). The API key and webhook secret are secrets and never belong in a file.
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
| **Template (home page)** | Image banner, rich text, featured products (all, a collection, or picked), collection list, image with text, multicolumn, collapsible content (FAQ), email signup (with an optional tag, e.g. a waitlist), contact form (also on page templates; messages are emailed to you, not stored), and for sites that explain rather than sell: hero (with a rotating last line or a full-screen video), image strip, expanding panels, slogan tabs, world network, layered showcase (pictures and status chips at different depths on scroll), feature grid, timeline (steps with commands along a line that fills on scroll), logo list (optionally scrolling), stats (optionally counting up), pricing, comparison table and code block |
| **Theme library** | **Online store → Themes** loads a complete theme into the draft: *Shop* (the default storefront) or *Launch* (a site with a waitlist for a brand that isn't selling yet), optionally with the pages it links to. Those pages are created when missing, or their text replaced when you tick that option. A deployment can add its own themes with a module alias, without changing Bitpify (`src/theme/extraThemes.ts`) |
| **Footer group** | Email signup, menus, text, social icons, copyright |
| **Password protection** | **Online store → Preferences** hides the store while you build it: visitors see a password page with your message and an email sign-up (tagged `password-page`), and only people with the password get in. Its layout is the *Password page* template in the theme editor. Staff use *View store* in the admin. Webhooks, email links, product images and the admin keep working, and `robots.txt` asks crawlers to stay out |
| **Editing** | Drag to reorder, hide, duplicate and remove sections and blocks. Click anything in the preview to select it. Desktop, mobile and full-screen preview, with a picker for which product, collection or page to preview. Undo and redo (Ctrl+Z / Ctrl+Shift+Z), Ctrl+S to save |
| **Drafts** | Save keeps a draft while the live store stays as it is. Publish makes it live. Every publish is kept in the version history and can be restored into the draft |

**Fonts** are 26 open-source variable fonts, served from your own domain, so no visitor IP reaches a font CDN. You can also upload your own `.woff2`. Staff with the *Theme* permission can edit and publish; only the owner can change custom CSS. The theme is stored in D1 (`theme`, `theme_history`) and its schema lives in `src/theme/schema.ts`: a setting or section added there appears in the editor.

</details>

<details>
<summary><b>External storefront</b>: keep your own site and use Bitpify for checkout and the admin</summary>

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
| `400 invalid` + `field` | A field failed validation. `lines.slug` means the product isn't for sale |
| `403 turnstile_failed` | The bot check failed |
| `409 out_of_stock` + `slug` | Not enough stock; nothing was reserved |
| `409 backorder_changed` + `slug`, `stock`, `backorder` | Part of the order would be [backordered](#backorders) and `lines[].backorder` did not carry that date; show `backorder` to the buyer and send it again. Nothing was reserved |
| `429 too_many_open_orders` | This email already has the maximum number of unpaid orders |
| `429 rate_limited` | This IP placed the maximum number of orders in the last hour |
| `503 not_configured` | The encryption keys, Turnstile or the database aren't set up |

Search from your own site with `GET /api/cms/search?q=<words>&limit=20`. It returns `products`, `collections`, `pages` and `articles`, each with a `url`, and finds only what the store shows visitors. Account pages can use your site's header and footer: set `SITE_SHELL_URL` to a page on your site that contains a `#cms-root` element.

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
migrations/          D1 schema (0001_shop … 0070_bundles)
scripts/             key generation, stock seeding, demo data
test/                unit tests (node --test) and end-to-end checks
docs/                threat model, settings map, managed hosting, admin design rules
```

</details>

## Roadmap

Bitpify **1.0** is feature-complete for a small shop, reviewed internally (including a comparison with industry account-security practice) and tested against a real BTCPay Server. It has not had an independent human security audit yet, so until that is done, run it on a real shop at your own risk.

**Shipped since 1.0:** OpenTill and BTCPay Server as payment apps, and invoices held for your approval in OpenTill (1.1); the privacy shipping kit, pay what you want and tips (1.2); page caching and the UCP product catalog for AI shopping agents, both off by default (1.3); the multi-language storefront, translations and machine translation (1.4). Details in [CHANGELOG.md](CHANGELOG.md).

**Still open**

- [ ] Lawyer review of the contributor agreement and the trademark policy, then switch the CLA bot on ([CLA.md](CLA.md), [TRADEMARKS.md](TRADEMARKS.md))
- [ ] Accessibility: a screen-reader pass (NVDA, VoiceOver) on the storefront, checkout and admin. Contrast, focus rings and keyboard paths are checked by tests since 1.3.0.
- [ ] Human security audit of payments, the BTCPay webhook, admin sign-in and customer-data encryption, then fixes

**On `main`, for the next release:** collection filters, combining discounts, exchanges, store credit, gift cards, changes to a paid order, custom fields, the admin API, the product feed, price breaks and wholesale prices, product bundles, header sub-links, the contact form and backorders.

**Planned**

- [ ] More languages work (1.4.2): translated product options and variant names, and theme section text you wrote; then native-speaker reviews to take the six beta languages out of beta (the multi-language storefront itself shipped in 1.4.0)
- [ ] Product modifiers and pre-order deposits (pre-order notes, such as “Ships in March 2027”, already exist)
- [ ] The rest of the Universal Commerce Protocol (UCP): cart, checkout and orders for AI shopping agents. Only the read-only catalog is built (1.3.0); agents send the buyer to the product page to pay.
- [ ] **Bitpify.com managed hosting** for merchants who do not want to run their own Cloudflare account. Self-hosting stays free and AGPL.

Everything already shipped is in [CHANGELOG.md](CHANGELOG.md).

<details>
<summary id="known-limits"><b>Known limits</b></summary>

- **No external security review yet.** Internal reviews, automated scans and a threat model, but no independent human audit. Treat the security as unaudited until then.
- **Mocked services in tests.** The tests use mock versions of BTCPay, Resend and the parcel-tracking API; the optional `Regtest e2e` workflow runs the same suite against a real BTCPay Server in regtest on demand.
- **A small theme library.** Two built-in themes (Shop and Launch), plus any a deployment adds; there is no marketplace of third-party themes.
- **Fixed account layouts.** Home, product, product grid and page templates are built from sections. The account, blog, search, collections list and “Paying with Bitcoin” pages have a fixed layout; they follow your colour schemes, fonts, buttons, header and footer. The cart and checkout are styled from the theme editor's Checkout group.
- **Sample products are added once.** `catalog` in `store.config.ts` is copied in on the very first start, and only if the database has no products. Deleting the samples is permanent.
- **Refunds are pull payments.** The admin creates the refund in BTCPay, but the buyer still has to claim it with a wallet, and BTCPay sends the money. Overpayments are flagged on the order; returning the difference is manual. The refund path is tested against BTCPay's documented API and a mock, not yet a live server.
- **Webhooks are at-least-once.** A receiver can see an event twice; every delivery carries a unique `Bitpify-Delivery` id and the event `id` in the body, so de-duplicate on those.
- **Resized photos need the optional Images binding.** Without it the original upload is served (up to 8 MB per photo).
- **Live parcel tracking covers four carriers.** Nova Poshta, DHL, InPost and Ukrposhta. For every other carrier the admin keeps the tracking number and a link, and you mark delivery yourself. DHL's free key allows 250 lookups a day; Ukrposhta needs the status-tracking bearer from a Ukrposhta contract.
- **Simple VAT.** One rate per country, inside the listed prices or added at checkout (Settings → Taxes and duties). Product tax classes, reverse charge and US-style sales tax by state are not modelled yet.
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

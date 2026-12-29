# UCP: AI shopping agents

**Off by default.** Online store → Preferences → *AI shopping agents* turns it on. Two ticks: reading the catalog, and [preparing an order](#preparing-an-order). Code: `src/core/ucp.ts` and `src/core/agentCheckout.ts` (shapes, pure), `src/lib/agentCheckout.ts` (saving and pricing), `src/lib/ucpAgents.ts` (what a platform understands), `src/routes/ucp.ts` (HTTP). Migration `0102_agent_checkouts`. Tests: `test/ucp.test.ts`, `test/ucp-checkout.test.ts`, and two sections of `test/run.mjs`.

[UCP](https://ucp.dev) (Universal Commerce Protocol) is an open standard that lets AI shopping agents find a shop's products in a known shape. Bitpify implements version **2026-08-25**. The catalog:

| Capability | What it does |
|---|---|
| `dev.ucp.shopping.catalog.search` | Free-text search and browsing by category or price, with pagination |
| `dev.ucp.shopping.catalog.lookup` | Fetch products by product or variant id; full detail of one product with option selection |

With the catalog alone, an agent sends the buyer to the product page (`url`) to buy. `payment_handlers` is always empty.

## Endpoints

| Method and path | Purpose |
|---|---|
| `GET /.well-known/ucp` | The business profile (cached for 60 s, `access-control-allow-origin: *`) |
| `POST /ucp/catalog/search` | Search |
| `POST /ucp/catalog/lookup` | Lookup by ids (at most 50 per request) |
| `POST /ucp/catalog/product` | One product in full |

Every `POST` needs the `UCP-Agent` and `Request-Id` headers, as the spec requires, and a JSON body of at most 32 KB (reading stops at the limit). Missing headers, bad JSON or a malformed request get `400` with a UCP error body; more than 60 requests a minute from one IP get `429`. A product that can't be found is a business outcome: `200` with `ucp.status: "error"` and a `not_found` message.

## What an agent sees

Exactly what any visitor sees on the shop, nothing more:

- **Active products only.** Drafts and archived products are never listed and are "not found" by id.
- **No pay-what-you-want products.** UCP has no way to say the buyer chooses the price, and the minimum would read as the price, so they are left out.
- **Prices** in the store currency, in minor units (cents), for `context.address_country` when it is given and the shop has [markets](markets.md). A product priced in BTC is converted at the current rate, as the storefront shows it; while there is no usable rate it is left out.
- **Stock** as available or not (`in_stock`, `out_of_stock`, `preorder` when the product has a pre-order note, or `backorder`, still available, when it is sold out and takes [backorders](selling.md#backorders)). No counts.
- Product and variant ids are the product's handle and the variant's key (`handle:id`), the same ones the storefront and the cart use. SKUs are neither shown nor matched, since they can be internal codes.
- Description as plain text, images as absolute URLs, the product type as its category, tags, and the review average when reviews are on.

The price filter in search is in minor units of the store currency. A request that names another currency in `context.currency` gets the price filter ignored, with a `filter_ignored` warning: Bitpify does not convert between fiat currencies.

## Preparing an order

**A setting of its own, off by default:** *Let them prepare an order for the buyer*, under the catalog's tick. No order is ever placed by an assistant:

1. The assistant sends the items and, as it learns them, the buyer, the address, the delivery option and discount codes. The shop answers with its own prices and says what is missing.
2. When nothing is missing, the checkout says `requires_escalation`, and its `continue_url` is the link for the buyer.
3. The link opens the shop's own checkout with everything filled in and a note that an AI assistant did it. The buyer checks it, sends the order and pays in Bitcoin there.
4. The assistant can read that the order was placed, and its number.

The link can be opened at any time before that too, for example when the buyer would rather type the address in the shop.

| Method and path | Purpose |
|---|---|
| `POST /ucp/checkout-sessions` | Create a checkout (`201`). With `cart_id`: from that cart |
| `GET /ucp/checkout-sessions/<id>` | Read it, at today's prices |
| `PUT /ucp/checkout-sessions/<id>` | Replace all of it. What is left out is taken out |
| `POST /ucp/checkout-sessions/<id>/complete` | Never places the order. It answers with the checkout: what is missing, or that the buyer has to take over. Payment data in the request is not read |
| `POST /ucp/checkout-sessions/<id>/cancel` | End it and erase what it says about the buyer |
| `POST /ucp/carts`, `GET` and `PUT /ucp/carts/<id>`, `POST /ucp/carts/<id>/cancel` | A cart: items, codes and estimated totals, without a delivery |

Extensions: `dev.ucp.shopping.discount` (carts and checkouts) and `dev.ucp.shopping.fulfillment` (checkouts: `shipping` and, where the shop offers it, `pickup`; one delivery per order).

### What the platform has to do

- **Headers:** `UCP-Agent: profile="https://…"` and `Request-Id` on every request; `Idempotency-Key` on those that change something. A repeat with the same key and body does nothing twice and answers with the checkout as it is now. The same key with another body is `409`.
- **Profile:** the shop fetches it (public https host, port 443, no redirects, 5 seconds, 128 KB) and keeps it for 10 minutes. One address can name 6 new profiles a minute. It must be for version `2026-08-25` and list `dev.ucp.shopping.checkout` or `dev.ucp.shopping.cart`. An extension it does not list is left out of the answers. Errors: `400 invalid_profile_url`, `424 profile_unreachable`, `422 profile_malformed` or `version_unsupported`, and `200` with `capabilities_incompatible`. The catalog needs none of this.
- **Id:** whoever has it can read and change the checkout, so treat it as a secret. The link does not contain it. The same goes for the `Idempotency-Key`: whoever repeats a request with the same key and body gets that checkout, so use a long random one each time, never a counter or an order number.

### What the answers say

| Message | Meaning |
|---|---|
| `missing`, `invalid` | A field the shop's checkout needs. `path` says which |
| `item_unavailable`, `out_of_stock`, `quantity_adjusted` | An item is left out or its quantity changed, for its smallest order, case size, maximum or stock |
| `options_required` | The item has a price to choose or a required add-on such as an engraving: the buyer adds it on its page |
| `address_undeliverable` | The shop does not ship there |
| `parcel_locker`, `delivery_time` | The buyer picks it on the shop's checkout |
| `minimum_order` | The smallest order is not reached |
| `order_stopped` | One of the shop's own [rules](checkout-blocks.md) stops it; the message says why |
| `checkout_questions` | Only told: what the shop asks the buyer on its own checkout |
| `discount_code_…` | Why a code does not apply. It is not kept, unless it could not be checked just then |
| `buyer_review` | Nothing is missing: hand over with `continue_url` |

Amounts are in the store currency. The buyer's country decides prices, tax, duties and delivery, as at checkout; with [markets](markets.md) the catalog gives the same prices when `context.address_country` is set. `context.language` picks the language of names and of the link, when the shop has it.

### What is kept, and for how long

Items, codes and the country, and the buyer's name, email, phone and address, which are sealed like those of an order. All of it goes a day after the last change. The details of the buyer are erased when the order is sent from the link, or the checkout is cancelled. If the buyer orders in another way, for example in another browser, they end with the rest, a day after the last change. The database has only hashes of the id and the link. Nothing is reserved: stock is taken when the buyer sends the order.

A cart with an email that the assistant typed is not saved as an [abandoned checkout](settings.md) until the buyer changes something on the page.

Orders that came this way have the sales channel *AI assistant* in [reports](reports.md). The buyer’s browser says so with the order, so it is for counting, not proof.

### Try it

With `npm run demo` running and both ticks on: `node examples/assistant/assistant.mjs "silver"`. It does what an assistant does, prints the checkout and the link. The program is [`examples/assistant`](../examples/assistant/assistant.mjs).

### Not offered

- Payment by the assistant. The only way to pay is Bitcoin, by the buyer.
- The MCP, A2A and embedded transports, permalinks, order webhooks, and signed requests or answers. An assistant that signs its requests is answered, but the signature is not checked, so the shop does not tell the buyer which assistant it was.
- Subscriptions, add-ons and pay-what-you-want prices. Company prices need a signed-in buyer, so they show at checkout only.

## Safety

- The routes are mounted before the same-origin check because agents call from their own servers. They read no cookie and place no order. The catalog changes nothing and returns no buyer data; a checkout gives back what the assistant put in it, to whoever has its id.
- While the feature is off or the store is password protected every UCP path answers `404`; while the store is suspended, `503`.
- Responses carry `cache-control: no-store` (except the profile), `x-robots-tag: noindex` and `nosniff`.

## Conformance

`test/fixtures/ucp/2026-08-25/` holds the spec's JSON Schemas, copied unchanged from the UCP repository at tag `v2026-08-25` (Apache License 2.0, in that folder). The unit and end-to-end tests validate every response shape against them with Ajv. To move to a newer UCP version, copy its schemas next to these, change `UCP_VERSION` in `src/core/ucp.ts`, and fix what the tests report.

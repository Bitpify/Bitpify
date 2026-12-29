---
title: AI agents (UCP)
description: How AI shopping agents read your catalog and prepare orders that the buyer checks and pays on your checkout, with endpoints, headers, limits and what is left out.
---

The shop can answer AI shopping agents through the Universal Commerce Protocol (UCP). Agents can search your products and read their details, prices and stock. If you let them, they can also [prepare an order](#preparing-an-order) for a buyer. They cannot place it or pay. The buyer always does that on your shop.

Both are off by default. The owner turns them on under Online store → Preferences → AI shopping agents.

## What it offers

Bitpify implements UCP version `2026-08-25`. The catalog has two capabilities:

| Capability | What it does |
|---|---|
| `dev.ucp.shopping.catalog.search` | Free-text search, and browsing by category or price, with pagination |
| `dev.ucp.shopping.catalog.lookup` | Products by product or variant id, and one product in full with option selection |

The profile has an empty `payment_handlers`. Each product carries a link to its page on the shop.

## Endpoints

| Method and path | Purpose |
|---|---|
| `GET /.well-known/ucp` | The business profile. Cached for 60 seconds. Sends `access-control-allow-origin: *`. |
| `POST /ucp/catalog/search` | Search |
| `POST /ucp/catalog/lookup` | Look up up to 50 ids |
| `POST /ucp/catalog/product` | One product in full |

Every `POST` needs two headers, `UCP-Agent` and `Request-Id`, and a JSON body of at most 32 KB. A missing header, invalid JSON or a bad field gets `400` with a UCP error body. `Request-Id` is echoed back.

## Request fields

- `query`: text, up to 100 characters. Search needs a query or at least one filter.
- `filters.categories`: up to 20 names. They match a product's type or one of its tags.
- `filters.price`: `min` and `max` in whole minor units. The filter is ignored, with a warning, when `context.currency` names another currency.
- `pagination.limit`: 1 to 50, default 10. `pagination.cursor` is the `cursor` from the last answer.
- `ids`: lookup takes 1 to 50 ids. An id may be a product slug or a variant's stock key.
- `id`, `selected` and `preferences`: product lookup. `selected` is a list of `{ "name", "label" }`. `preferences` ranks the options that may be relaxed when no variant matches.

## What agents see

Agents see what any visitor sees:

- Active products only. Drafts and archived products are not listed, and they are "not found" by id.
- Products with a price the shop can state. Bitcoin-priced products appear in the store currency at the current rate, and are left out while there is no rate.
- No pay-what-you-want products. The price is not fixed, so they are left out.
- Stock: whether each item is available, with a status such as `backorder` or `preorder`. The ship date is not sent.
- Ratings, when reviews are on.

SKUs are not shown. Search matches them, but lookup by id does not.

## Preparing an order

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/assistant-order-still.webp" />
<img src="/media/assistant-order.webp" alt="Both settings are turned on, and the link of an assistant opens a checkout with the item and the address filled in." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>From the setting to the checkout an assistant prepared. The pictures use example data.</figcaption>
</figure>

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
| `discount_code_…` | Why a code does not apply. It is not kept, unless it could not be checked just then |
| `buyer_review` | Nothing is missing: hand over with `continue_url` |

Amounts are in the store currency. The buyer's country decides prices, tax, duties and delivery, as at checkout; with [markets](/sell/markets/) the catalog gives the same prices when `context.address_country` is set. `context.language` picks the language of names and of the link, when the shop has it.

### What is kept, and for how long

Items, codes and the country, and the buyer's name, email, phone and address, which are sealed like those of an order. All of it goes a day after the last change. The details of the buyer are erased when the order is sent from the link, or the checkout is cancelled. If the buyer orders in another way, for example in another browser, they end with the rest, a day after the last change. The database has only hashes of the id and the link. Nothing is reserved: stock is taken when the buyer sends the order.

A cart with an email that the assistant typed is not saved as an [abandoned checkout](/admin/settings/) until the buyer changes something on the page.

Orders that came this way have the sales channel *AI assistant* in [reports](/store/reports/). The buyer’s browser says so with the order, so it is for counting, not proof.

### Try it

With `npm run demo` running and both ticks on: `node examples/assistant/assistant.mjs "silver"`. It does what an assistant does, prints the checkout and the link. The program is [`examples/assistant`](https://github.com/Bitpify/Bitpify/blob/main/examples/assistant/assistant.mjs).

### Not offered

- Payment by the assistant. The only way to pay is Bitcoin, by the buyer.
- The MCP, A2A and embedded transports, permalinks, order webhooks, and signed requests or answers. An assistant that signs its requests is answered, but the signature is not checked, so the shop does not tell the buyer which assistant it was.
- Subscriptions, add-ons and pay-what-you-want prices. Company prices need a signed-in buyer, so they show at checkout only.

## Limits and closed states

- 60 catalog requests and 60 requests for carts and checkouts a minute from one IP address. More gets `429`.
- While the store is password protected, every endpoint answers `404`. While the store is suspended, it answers `503`.

## Watch out for

- Agents are run by other companies. Bitpify does not control what they show a buyer.
- A product's `url` leads to the shop's page. The shop keeps a built catalog for at most 10 seconds, and it is rebuilt when the shop changes, so answers stay close to the live shop.
- The answers are checked against the schemas of the standard, and with the example assistant. They were not tested against a live agent.

## Example: search for silver products

```bash
curl -X POST https://shop.example.com/ucp/catalog/search \
  -H "Content-Type: application/json" \
  -H 'UCP-Agent: profile="https://agent.example/profile.json"' \
  -H "Request-Id: req-0001" \
  -d '{
        "query": "silver",
        "filters": { "price": { "max": 10000 } },
        "pagination": { "limit": 5 },
        "context": { "currency": "EUR" }
      }'
```

The answer has a `ucp` envelope, a `products` list and `pagination` with `has_next_page` and `total_count`. Pass the `cursor` from the answer to read the next page.

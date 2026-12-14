---
title: AI agents and the UCP catalog
description: The read-only UCP catalog that lets AI shopping agents search and look up your products, its endpoints, headers, limits and what it leaves out.
---

The shop can answer AI shopping agents through the Universal Commerce Protocol (UCP). Agents can search your products and read their details, prices and stock. They cannot add to a cart, check out or pay. The buyer always pays on your shop.

The catalog is off by default. The owner turns it on under Online store → Preferences → AI shopping agents.

## What it offers

Bitpify implements UCP version `2026-08-25`. It offers two capabilities:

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

## Limits and closed states

- 60 requests a minute from one IP address. More gets `429`.
- While the store is password protected, every endpoint answers `404`. While the store is suspended, it answers `503`.

## Watch out for

- Agents are run by other companies. Bitpify does not control what they show a buyer.
- A product's `url` leads to the shop's page. The shop keeps a built catalog for at most 10 seconds, and it is rebuilt when the shop changes, so answers stay close to the live shop.
- These pages were written from the source code, not tested against a live agent.

## Example: search for silver products

```bash
curl -X POST https://shop.example.com/ucp/catalog/search \
  -H "Content-Type: application/json" \
  -H "UCP-Agent: example-agent/1.0 (ops@example.com)" \
  -H "Request-Id: req-0001" \
  -d '{
        "query": "silver",
        "filters": { "price": { "max": 10000 } },
        "pagination": { "limit": 5 },
        "context": { "currency": "EUR" }
      }'
```

The answer has a `ucp` envelope, a `products` list and `pagination` with `has_next_page` and `total_count`. Pass the `cursor` from the answer to read the next page.

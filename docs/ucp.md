# UCP catalog for AI shopping agents

**Off by default.** Online store → Preferences → *AI shopping agents* turns it on. The setting is a row in `cms_settings` (`ucp_catalog`), so there is no migration. Code: `src/core/ucp.ts` (shapes, pure), `src/routes/ucp.ts` (HTTP). Tests: `test/ucp.test.ts` and the *UCP catalog* section of `test/run.mjs`.

[UCP](https://ucp.dev) (Universal Commerce Protocol) is an open standard that lets AI shopping agents find a shop's products in a known shape. Bitpify implements version **2026-08-25**, and only the read-only catalog:

| Capability | What it does |
|---|---|
| `dev.ucp.shopping.catalog.search` | Free-text search and browsing by category or price, with pagination |
| `dev.ucp.shopping.catalog.lookup` | Fetch products by id, variant id or SKU; full detail of one product with option selection |

There is no cart, checkout, order or payment capability, and `payment_handlers` is empty. An agent sends the buyer to the product page (`url`) to buy.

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
- **Prices** in the store currency, in minor units (cents). A product priced in BTC is converted at the current rate, as the storefront shows it; while there is no usable rate it is left out.
- **Stock** as available or not (`in_stock`, `out_of_stock`, or `preorder` when the product has a pre-order note). No counts.
- Product and variant ids are the product's handle and the variant's key (`handle:id`), the same ones the storefront and the cart use. Each variant's SKU is included and can be looked up, as in the product page's structured data for single-variant products: leave the SKU empty if it is an internal code you don't want shown.
- Description as plain text, images as absolute URLs, the product type as its category, tags, and the review average when reviews are on.

The price filter in search is in minor units of the store currency. A request that names another currency in `context.currency` gets the price filter ignored, with a `filter_ignored` warning: Bitpify does not convert between fiat currencies.

## Safety

- The routes are mounted before the same-origin check because agents call from their own servers. They read no cookie, change nothing and return no buyer data.
- While the feature is off or the store is password protected every UCP path answers `404`; while the store is suspended, `503`.
- Responses carry `cache-control: no-store` (except the profile), `x-robots-tag: noindex` and `nosniff`.

## Conformance

`test/fixtures/ucp/2026-08-25/` holds the spec's JSON Schemas, copied unchanged from the UCP repository at tag `v2026-08-25` (Apache License 2.0, in that folder). The unit and end-to-end tests validate every response shape against them with Ajv. To move to a newer UCP version, copy its schemas next to these, change `UCP_VERSION` in `src/core/ucp.ts`, and fix what the tests report.

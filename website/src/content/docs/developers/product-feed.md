---
title: Product feed
description: The public RSS 2.0 product feed at /product-feed.xml, which shopping comparison services can read. Its fields, what is left out, and its limits.
---

The product feed is a public list of your products in the common RSS 2.0 product feed format, with the `g:` product fields. Shopping comparison services fetch it from their own servers. It shows only what any visitor can already see.

The feed is off by default. The owner turns it on under Online store → Preferences → Product feed. The address is `https://shop.example.com/product-feed.xml`.

## What is in it

One item for each thing that can be bought: each variant of a product, or the product itself when it has no variants. An item is included only when the product:

- is active,
- has a price the shop can state, above zero,
- has a picture,
- is not pay-what-you-want, not a gift card, and not a bitcoin-priced product with no current rate.

Everything else is left out.

## A feed per market

With [markets](/sell/markets/), each has a feed of its own at `/product-feed.xml?market=<id>`, in its currency, prices and language. The market's page in the admin shows the address. On a market's own address it is `/product-feed.xml`. The links in it open the page at the same prices, wherever the reader is.

## Fields

| Field | Value |
|---|---|
| `g:id` | The stock key. Longer than 50 characters, it is shortened with a hash. |
| `title` | Product name, with the variant title added. Up to 150 characters. |
| `description` | Plain text of the description, up to 5000 characters. The product name when empty. |
| `link` | The product page, with `?variant=` for a variant. |
| `g:image_link` | The variant's picture, or the product's. |
| `g:additional_image_link` | Up to 10 more pictures. |
| `g:availability` | `in_stock`, `out_of_stock`, `backorder` or `preorder` |
| `g:availability_date` | The ship date, for a backorder. |
| `g:price` | The normal price, such as `59.00 EUR`. For an item with a minimum or a case size, the price of the smallest order; the title then ends in, for example, `× 12`. |
| `g:sale_price` | The price charged now, only when a higher compare-at price is set. |
| `g:brand` | The vendor, up to 70 characters. |
| `g:gtin` | The barcode, only when it is a valid GTIN of 8, 12, 13 or 14 digits. |
| `g:product_type` | The product type. |
| `g:item_group_id` | The product's id, on variant items. |
| `g:color`, `g:size`, `g:material` | Set from options with those names. |

Prices are written in the store currency only.

## Availability

- Stock of zero or less is `backorder` when the item has a ship date, and `out_of_stock` otherwise.
- An item with no stock row counts as `out_of_stock`. The shop could not sell it, so it is never shown as in stock.
- Otherwise, a preorder note gives `preorder` and anything else is `in_stock`. An item at zero stock is never `preorder`.

## Access and limits

- While the feed is off, or the store is password protected, the address answers `404`.
- While the store is suspended, it answers `503`.
- 30 requests a minute from one IP address. More gets `429`.
- The answer is cached for 60 seconds, both by the shop and by the services that fetch it.
- If the stock read fails, the feed answers `503` and does not publish. It never shows every product as sold out.

## Watch out for

- The admin page warns that some shopping services need a conventional payment method and may reject a bitcoin-only shop. Bitpify cannot promise that a service will accept the feed.
- Products with no picture are left out, so add pictures before you expect them to appear.
- The feed is a snapshot of what the shop sells now. Services fetch it on their own schedule.
- These pages were written from the source code, not tested against a live service.

## Example: fetch the feed and count items

```bash
curl -s https://shop.example.com/product-feed.xml | grep -c "<item>"
```

A single item looks like this:

```xml
<item>
  <g:id>silver-bar-1oz</g:id>
  <title>Silver Bar 1 oz</title>
  <link>https://shop.example.com/shop/silver-bar-1oz</link>
  <g:image_link>https://shop.example.com/products/silver-bar.png</g:image_link>
  <g:availability>in_stock</g:availability>
  <g:price>59.00 EUR</g:price>
</item>
```

The example shows the required fields only. A real item may carry more.

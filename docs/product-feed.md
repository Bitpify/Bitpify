# Product feed for shopping services

**Off by default.** Online store → Preferences → *Product feed* turns it on. The setting is a row in `cms_settings` (`product_feed`), so there is no migration. Code: `src/core/productFeed.ts` (the XML, pure), `src/routes/productFeed.ts` (HTTP). Tests: `test/product-feed.test.ts` and the *Product feed* section of `test/run.mjs`.

The feed is at `/product-feed.xml`, in the common RSS 2.0 product feed format (`g:` fields) that shopping comparison services read. Give that address to the service; it fetches the file on its own schedule.

> **Acceptance is not guaranteed.** Some shopping services require at least one conventional payment method (a card or a bank transfer, for example) and may reject a Bitcoin-only shop. They also have their own rules about what may be sold and what a shop's pages must say. Check a service's requirements before you spend time on it.

## What is in it

One item for each thing that can be bought: a product, or each of its variants (grouped by `g:item_group_id`).

| Field | From |
|---|---|
| `g:id` | The product's address name, or product and variant id (shortened with a hash past 50 characters) |
| `title`, `description` | Name (with the variant), and the description as plain text, in the shop's default language, or the [market's](markets.md#a-product-feed-per-market) |
| `link` | The product page, opened on that variant |
| `g:image_link`, `g:additional_image_link` | Full addresses of the pictures (the variant's own first) |
| `g:price`, `g:sale_price` | The price the shop shows, in the store currency or the [market's](markets.md#a-product-feed-per-market); a struck-through price becomes `g:price` and the current one `g:sale_price`. An item with a [minimum or a case size](selling.md#quantity-rules) has the price of the smallest order, and `× 12` in its title |
| `g:availability` | `in_stock` or `out_of_stock`; a product with a pre-order note that is in stock is sent as `preorder`; a sold-out item that takes [backorders](selling.md#backorders) is `backorder` |
| `g:availability_date` | The ship date, for `backorder` items only |
| `g:brand`, `g:gtin`, `g:product_type` | Vendor, the barcode when it is a valid GTIN, product type |
| `g:color`, `g:size`, `g:material` | Variant options with those names (`Colour` too) |

## What is left out

- Drafts and archived products.
- Products without a picture, and items with no price.
- Pay-what-you-want products (there is no price to state) and gift cards.
- BTC-priced products while there is no usable rate. With a rate they are converted, as on the shop.
- SKUs, stock counts, costs and anything about orders or customers.

## Limits to know

- No shipping or tax fields are sent: set shipping in the service's own account. Prices are those the shop shows, so a shop that adds VAT on top shows prices without it here too.
- A pre-order note is free text, so no availability date is sent; a service may ask for one.
- One language and one currency per address: the shop's own, or those of a [market](markets.md#a-product-feed-per-market).

## When it answers nothing

| Case | Answer |
|---|---|
| Feed turned off, or store password protected | `404` |
| Store suspended, or stock can't be read | `503` |
| More than 30 requests a minute from one IP | `429` |

A successful answer may be reused for 60 seconds, so a service or a cache in between can show data up to a minute old. A change in the admin shows on the next fetch from the shop.

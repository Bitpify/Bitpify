# Admin API

An API for your own programs: a stock sync, a bookkeeping import, a script that reprices products. It covers **products**, **inventory** and **orders**: a program can ship them, tag them and cancel them. It can add [questions and rules](#checkout) to checkout. The buyer of an order has an access of its own. It is **off** until you turn it on.

It is not the storefront: AI shopping agents use [UCP](ucp.md), and your systems can be told about new and changed orders with webhooks (*Settings → Webhooks*).

## Turning it on and making a token

Only the owner can do both, under **Settings → API access**, and each asks for your password (and a code from your authenticator app, if you use one).

1. Turn the API on.
2. **New token**: give it a name, choose *No access*, *Read* or *Read and write* for each area, and how long it lives: 7, 30, 90, 180 or 365 days. There are no tokens without an end.
3. Copy the token. It is shown **once**. Bitpify keeps only a hash of it.

Keep the token in your program's secret store, never in code, a URL or an email. To replace one, make the new token, switch your program over, then **Revoke** the old one. Revoking works at once. Turning the API off stops every token until you turn it on again.

Every owner is emailed (and alerted, if you set up notifications) when a token is made.

## Calling it

The base address is `https://your-shop.example.com/api/admin/v1`. Send the token in the `Authorization` header; a token anywhere else (address, cookie, body) is ignored.

```bash
curl -H "Authorization: Bearer $BITPIFY_TOKEN" https://your-shop.example.com/api/admin/v1/products
```

Answers are JSON. Amounts are whole numbers of the minor unit (`5900` is 59.00); times are ISO 8601 in UTC. It is made for servers: no CORS headers are sent, so a web page on another site cannot call it.

[Apps](apps.md) by other developers use this API too, with tokens the shop makes and renews for them. They are under *Settings → Apps* and work whether or not the API is on for your own programs.

`GET /api/admin/v1` (no trailing slash) says which shop this is, which token you are using, its scopes and when it expires.

### Errors

`{"error": "code", "message": "what happened"}`

| Status | `error` | Meaning |
|---|---|---|
| 400 | `invalid_request`, `request_too_large` | The request is wrong; the message says how. Nothing was changed. |
| 401 | `missing_token`, `invalid_token`, `token_expired`, `token_revoked` | Sign-in refused. |
| 403 | `insufficient_scope` | The token may not do this. |
| 403 | `app_paused` | The owner paused this app. |
| 403 | `not_allowed` | This can only be done in the admin (see below). |
| 404 | `not_found` | No such thing, or the API is off. |
| 409 | `too_many` | The shop has as many checkout questions and rules as it can. |
| 409 | `conflict` | It changed meanwhile, or the stock change does not fit. Read again, then decide. |
| 415 | `unsupported_media_type` | Send `Content-Type: application/json`. |
| 429 | `rate_limited` | Wait for `Retry-After` seconds. |
| 500 | `unavailable` | Try again. A change that could not be logged is not made. |

### Limits

120 requests a minute per token, of which 60 may be changes. After 30 refused sign-ins in 15 minutes an address gets 429 instead of 401. Bodies are at most 256 KB. You can add a Cloudflare rate-limit rule for `/api/admin/*` in front of this.

### Paging

Lists take `limit` (1 to 100, default 50). Products and inventory return `next_after`: pass it as `after`. Orders are newest first and return `next_before`: pass it as `before`. `null` means there is nothing more.

## Products

| Request | Scope |
|---|---|
| `GET /products?status=active\|draft\|archived&after=&limit=` | `products:read` |
| `GET /products/{slug}` | `products:read` |
| `PATCH /products/{slug}` | `products:write` |

A product has `slug`, `name`, `status`, `publish_at` (when a scheduled draft goes on sale, or `null`), `preorder_note` and `deposit_percent` (read-only; `null` for none), `min_quantity`, `case_size` and `max_quantity` (how many a buyer can order at once; `max_quantity` is `null` for the shop's own limit), `company_only` (only [companies with it in their catalog](business.md#catalogs) see it), `kind` (`physical`, `digital`, `gift_card`), `description` (Markdown), `price_unit`, `currency`, `price_cents`, `compare_at_price_cents`, `pay_what_you_want`, `barcode`, `vendor`, `product_type`, `tags`, `options`, `addons` (read only: `id`, `kind`, `name`, `required`, `price` or `choices`, in the product's price unit), `variants` (`id`, `key`, `title`, `sku`, `barcode`, prices), `custom_fields` and `updated_at`. A product priced in BTC has `price_sats` and `compare_at_price_sats` instead. Cost per item is never included.

`PATCH` takes any of these and leaves the rest:

```json
{
  "name": "Silver bar 1 oz",
  "description": "…",
  "status": "active",
  "price_cents": 6100,
  "compare_at_price_cents": 6900,
  "custom_fields": { "purity": "0.999", "boxed": true, "care": null },
  "variants": [{ "id": "1a2b3c4d", "price_cents": 1200, "sku": "TEE-S" }],
  "if_updated_at": "2027-03-31T12:00:00.000Z"
}
```

- Prices are from 1 to 100000000; `compare_at_price_cents` is higher than the price, or `null`. A product with variants is priced under `variants`.
- `publish_at` schedules a draft: a future time with its offset, like `"2027-03-31T09:00:00Z"`, sent with `"status": "draft"` unless the product already is one; `null` removes it. Any other status drops it.
- `min_quantity`, `case_size` and `max_quantity` follow the [quantity rules](selling.md#quantity-rules) of the admin; `null` puts one back to its default. `company_only` is `true` or `false`.
- A [custom field](selling.md#custom-fields) is checked as in the admin; `null` or `""` clears it. One that points to [content entries](content-types.md) is a list of their names, like `["ann-example"]`.
- With `if_updated_at`, the change is made only if the product has not changed since you read it (else 409).
- An unknown field is refused, so a typing mistake does not pass silently. One wrong value refuses the whole request.
- The answer is the product and `changed`, the list of what moved.

Only in the admin: creating and deleting products, options, photos, files, tags, shipping and digital settings; prices of products priced in BTC or pay what you want; anything about gift card products.

## Inventory

| Request | Scope |
|---|---|
| `GET /inventory?after=&limit=` | `inventory:read` |
| `GET /inventory/{key}` | `inventory:read` |
| `PATCH /inventory/{key}` | `inventory:write` |

The `key` is the product slug, or `slug:variantid` for a variant. `available` is what is in stock and free to order now: units held by unpaid orders are already taken off. An item that may be [backordered](selling.md#backorders) also has `backorder_date`; it can be ordered beyond `available`. The date is set in the admin, not here. After a change, `available` is what is left once waiting backorders have taken their units.

Change it in one of two ways:

- `{"adjust": 5}` or `{"adjust": -2}` adds or removes units. It is applied each time it arrives, so after a lost answer read the count before you send it again.
- `{"available": 40, "expected": 37}` sets the count only while it is still 37. Safe to send again; if an order came in meanwhile you get 409 with the current `available`.

With [several locations](selling.md#stock-in-several-locations), `available` is the total at active locations that sell online. Units you add go to the first of them, units you remove are taken from the top of the list. Counts per location are set in the admin.

A count stays from 0 to 100000. Gift card products are changed in the admin.

A bundle has no count of its own: `available` is what its items allow, and `PATCH` on it is refused (change the items' stock). On a product, a bundle also has `bundle_items` (`key`, `quantity`); its contents are changed in the admin.

## Orders

| Request | Scope |
|---|---|
| `GET /orders?status=&tag=&created_after=&before=&limit=` | `orders:read` |
| `GET /orders/{id}` | `orders:read` |
| `POST /orders/{id}/parcels` | `orders:write` |
| `POST /orders/{id}/ready-for-pickup` | `orders:write` |
| `POST /orders/{id}/out-for-delivery` | `orders:write` |
| `POST /orders/{id}/delivered` | `orders:write` |
| `POST /orders/{id}/tags` | `orders:write` |
| `POST /orders/{id}/notes` | `orders:write` |
| `POST /orders/{id}/cancel` | `orders:write` |
| `GET /orders/{id}/buyer` | `buyers:read` |

`created_after` is a time in UTC, like `2027-03-31T12:00:00Z`.

`status` is `reserved`, `awaiting_payment`, `paid`, `shipped`, `cancelled` or `expired`. An order has `id`, `status`, `company_id` (the [company account](business.md) it is for, or `null`; never the name), `currency`, `subtotal_cents`, `discount_cents`, `tip_cents`, `total_cents` (goods after discounts, plus tip; under reverse charge less `vat_relief_cents`), `shipping_cents`, `shipping_kind`, `local_delivery` (only on a [local delivery](local-delivery.md): `on`, `from` and `to` in the shop's time zone, or `{}` without a time), `vat_cents`, `vat_rate_bps` (the highest rate on the order), `vat_mode`, `vat_rates` (`rate_bps`, `net_cents`, `vat_cents` per rate, shipping included; null on older orders), `reverse_charge`, `vat_relief_cents` (VAT taken out of the listed prices under reverse charge), `amount_total_cents` (what the buyer pays in all), `tender_cents` (the part paid from a balance), `deposit_cents` and `balance_due_cents` (only on an order paid with a [deposit](selling.md#pre-order-deposits): its `status` is `paid` once the deposit is, and it must not ship while `balance_due_cents` is above 0), `terms_days`, `due_at` and `balance_due_cents` (only on an order on [payment terms](business.md#payment-terms): its `status` is `paid` once it is accepted, it may ship, and nothing is left to pay when `balance_due_cents` is 0; `taken_off_cents` is what the shop took off instead of being paid), `po_number` (a company's own order number as its buyer typed it, only when there is one), `duty_cents` ([import duties and taxes](duties.md) collected at checkout, part of `total_cents`; only when there are any), `market_id` (only on an order placed in a [market](markets.md)), `shown_currency` and `shown_rate` (only when its buyer read another currency; every amount here is still in `currency`), `country`, `created_at`, `updated_at` and `items` (`key`, `sku`, `title`, `quantity`, `unit_price_cents`, `line_cents`; a backordered line also has `backorder_quantity` and `backorder_date`; a bundle line also has `components` (`key`, `quantity` per bundle) as ordered; a line with [add-ons](selling.md#add-ons) also has `addon_cents`, on top of `line_cents`, and `addons`: per set its `quantity`, `unit_cents` and `items` with `name`, `choice` and `unit_cents`; `has_text` says that the buyer typed something, never what). It also has `channel` (`web`, `pos`, `storefront` for your [own shop front](storefront-api.md), or `agent` for an order an [AI assistant](ucp.md#preparing-an-order) prepared), `tags`, `refunded_cents` (all refunds together), and `paid_at`, `shipped_at` and `delivered_at`. One order also has `parcels` (`id`, `carrier`, `shipped_at`, `items`) and `refunds` (`amount_cents`, `method`, `created_at`).

**No buyer data.** Names, email addresses, street addresses, phone numbers, company names, VAT numbers, notes, tracking numbers and receipt links are not in these answers. They stay sealed. The texts of people that are sent are `po_number`, a company's own order number, and `tags`, which your staff type: keep names out of tags.

### Changing an order

A program goes through the same steps as staff and is refused what they would be refused: an order that is not paid, one with the rest of a deposit still to pay, one with a change waiting for payment or an unfinished label. That is a 409 with the reason and the order's `status` now. Every answer has the order as it is after the change.

**Ship:** `POST /orders/{id}/parcels`

```json
{ "carrier": "dhl", "tracking_number": "00340434161094042557", "items": [{ "key": "silver-bar-1oz", "quantity": 1 }], "notify": true }
```

- `tracking_number` is required: up to 40 letters, digits and `.` `_` `/` `-`. Spaces are taken out.
- `carrier` is the id of a carrier your shop uses (*Settings → Shipping and delivery*), or `other`, which is also the default.
- `items` is what is in the parcel. Leave it out for everything that is left. Downloads don't go in a parcel. The order is `shipped` when nothing is left.
- `notify` emails the buyer. It is off unless you send `true`.
- A tracking number that is on the order already is refused, so after a lost answer you can send the same request again.

**Pickup and own delivery:** `ready-for-pickup` and `out-for-delivery` take `{"notify": true}` or nothing. `delivered` takes nothing.

**Tags:** `{"add": ["gift"], "remove": ["call back"]}`, up to 10 of each at once and 20 on an order.

**Notes:** `{"text": "Packed by station 2"}`, up to 1,000 characters. Staff see it on the order; the buyer does not. Each request adds one, so don't send it twice.

**Cancel:** `{"expected_status": "paid", "restock": true}`. `expected_status` is the status you read: if the order moved on, for example because it was paid, nothing happens and you get 409. `restock` is needed for a paid order. An unpaid one always gives its stock back. **Cancelling refunds nothing:** the owner refunds in the admin.

Only in the admin: refunds, marking as paid, sending invoices, changing items or the address, undoing a shipment and making labels.

### The buyer of an order

`GET /orders/{id}/buyer` answers `buyer` with `name`, `email`, `phone`, `company`, `vat_id`, `note`, `address` (`street`, `city`, `postal_code`, `country`; `null` for pickup and lockers) and `locker`, and `parcels` with their `tracking_number`. `buyer` is `null` once the details were [erased](../SECURITY.md#retention).

`buyer.answers` has what they answered to the shop's [own questions at checkout](checkout-blocks.md): `question`, `answer`, and `id` with `mine: true` for one you asked. An app gets only the answers to its own questions.

Give `buyers:read` only to a program that ships for you. It is a list of people who own what you sell, with their addresses.

- One order at a time. There is no list of buyers.
- 500 orders in 24 hours per token, then 429.
- Each one is written to the access log (*Settings → Privacy & data*), before the answer leaves.
- Making such a token tells every owner that it can read buyers.


## Checkout

| Request | Scope |
|---|---|
| `GET /checkout` | `checkout:read` |
| `PUT /checkout` | `checkout:write` |

Texts, questions, tick boxes and rules your program adds to checkout, all of them in one request. The fields are in [Checkout questions and rules](checkout-blocks.md#from-an-app-or-your-own-program). More than 60 in the shop is a 409 `too_many`.

## The log

Settings → API access shows the last 100 requests: which token, what it asked, what was answered and, for a change, what moved from what to what. Changes are also in the activity log (*Settings → Activity log*). A change of a product or of stock and its log line are written together. For an order the line is written first and completed after, so a request that was cut short shows as *Not finished*. Requests that only read are kept for 30 days, changes for a year.

## With Cloudflare Access

Access protects `/admin`, not `/api/admin/`: a program signs in with its token. If only known machines call the API, you can also limit `/api/admin/*` to their addresses with a Cloudflare WAF rule.

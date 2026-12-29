---
title: Admin API
description: Read and change products, stock and orders from your own programs, with a scoped bearer token. Off until the owner turns it on.
---

The admin API lets your own programs read and change products, stock and orders. It is for servers you run. It does not serve the storefront, and it does not read cookies, so an admin sign-in means nothing to it.

It is off by default. The owner turns it on under Settings → API access.

## Turn it on and make a token

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/api-token-still.webp" />
<img src="/media/api-token.webp" alt="The API is turned on, and a token is made with read access to products and write access to inventory." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Making a token. It belongs to a throwaway shop. The pictures use example data.</figcaption>
</figure>

1. Open Settings → API access and select **Turn the API on**. This asks for the owner's password, and for a code from the authenticator app if one is set up.
2. Select **New token**. Give it a name of up to 60 characters. Choose **No access**, **Read** or **Read and write** for each area. **Buyer details** can only be read.
3. Choose how long the token lasts: 7, 30, 90, 180 or 365 days. Every token expires.
4. Copy the token. It is shown once. Bitpify keeps only a hash of it.

Creating a token asks for the same password and code. When email is set up, Bitpify emails every owner about a new token. A shop can keep at most 20 live tokens in total, and two live tokens cannot share a name.

**Revoke** ends a token at once and does not ask for the password. **Turn the API off** stops every token until the API is turned on again.

## Scopes

| Scope | Allows |
|---|---|
| `products:read` | List and read products |
| `products:write` | Change a product's name, description, status, prices, variants and custom fields |
| `inventory:read` | List and read stock |
| `inventory:write` | Add or remove units, or set a count |
| `orders:read` | List and read orders, without their buyers |
| `orders:write` | Ship, mark as ready or delivered, tag, add a note, cancel |
| `checkout:read` | Read the checkout questions and rules your program added |
| `checkout:write` | Add texts, questions, tick boxes and rules to checkout |
| `buyers:read` | Read the name, contact and address of the buyer of one order |

A write scope includes the read scope for the same area.

## Endpoints

Send the token as `Authorization: Bearer <token>`. Send `Content-Type: application/json` with every `PATCH`, and with every `POST` that has a body.

| Method and path | Scope | Purpose |
|---|---|---|
| `GET /api/admin/v1` | any token | Name, scopes and expiry of the token, and the store currency |
| `GET /products` | `products:read` | List products. Query: `status`, `limit`, `after` |
| `GET /products/:slug` | `products:read` | One product |
| `PATCH /products/:slug` | `products:write` | Change one product |
| `GET /inventory` | `inventory:read` | List stock. Query: `limit`, `after` |
| `GET /inventory/:key` | `inventory:read` | Stock of one key |
| `PATCH /inventory/:key` | `inventory:write` | Change stock |
| `GET /orders` | `orders:read` | List orders, newest first. Query: `status`, `tag`, `created_after`, `before`, `limit` |
| `GET /orders/:id` | `orders:read` | One order, with its parcels and refunds |
| `POST /orders/:id/parcels` | `orders:write` | Ship all or some of the items |
| `POST /orders/:id/ready-for-pickup` | `orders:write` | A pickup order can be collected |
| `POST /orders/:id/out-for-delivery` | `orders:write` | Your own delivery is on its way |
| `POST /orders/:id/delivered` | `orders:write` | It arrived, or was picked up |
| `POST /orders/:id/tags` | `orders:write` | Add and remove tags |
| `POST /orders/:id/notes` | `orders:write` | Add a note for staff |
| `POST /orders/:id/cancel` | `orders:write` | Cancel, without a refund |
| `GET /orders/:id/buyer` | `buyers:read` | The buyer of one order |
| `GET /checkout` | `checkout:read` | What your program added to checkout, and the delivery options |
| `PUT /checkout` | `checkout:write` | Replace all of it, at most 20 parts |

A stock key is a product slug, or a slug and a variant id joined by a colon.

### Changing a product

`PATCH /products/:slug` accepts `name`, `description`, `status` (`active`, `draft` or `archived`), `publish_at`, `price_cents`, `compare_at_price_cents`, `variants`, `custom_fields` and `if_updated_at`. Any other field is refused. `publish_at` schedules a draft to go on sale: a future time with its offset, or `null` to remove it. A variant entry takes `id` and any of `price_cents`, `compare_at_price_cents`, `sku` and `barcode`.

Some products cannot be changed through the API. Gift card products get `403 not_allowed` for any change. Bitcoin-priced and pay-what-you-want products get it only when a request sets `price_cents` or `compare_at_price_cents`; change those prices in the admin. A product with variants takes its prices under `variants`. A compare-at price must be higher than the price, or `null`.

Send `if_updated_at` with the value you read. If the product changed since, the answer is `409`.

### Changing stock

`PATCH /inventory/:key` takes one of two bodies:

- `{"adjust": -2}` adds or removes units. The value is a whole number from -100000 to 100000, not zero. The count may not go below 0.
- `{"available": 15, "expected": 18}` sets the count, but only while it is still 18. Otherwise the answer is `409`.
- With [several locations](/sell/locations/), these numbers are the total buyers can order. An increase goes to the first location that sells online, and a decrease is taken from the top of the list. Set the count of one location in the admin.

Gift cards and bundles get `403`. A bundle has no stock of its own, so change the stock of its items.

### Changing an order

A program is refused what staff would be refused, with `409`, the reason and the order's status now. Every answer has the order after the change.

- **Ship:** `{"carrier": "dhl", "tracking_number": "…", "items": [{"key": "silver-bar-1oz", "quantity": 1}], "notify": true}`. Leave out `items` to ship everything that is left. `carrier` is the id of a carrier your shop uses, or `other`. The buyer is emailed only with `"notify": true`. The same tracking number is taken once per order, so you can safely send a request again after a lost answer.
- **Ready for pickup, out for delivery:** `{"notify": true}`, or no body.
- **Tags:** `{"add": ["gift"], "remove": ["call back"]}`.
- **Notes:** `{"text": "Packed by station 2"}`. Staff see it, the buyer does not.
- **Cancel:** `{"expected_status": "paid", "restock": true}`. If the order is no longer in that status, nothing happens. Cancelling refunds nothing: do that in the admin.

### Reading a buyer

`GET /orders/:id/buyer` gives the name, email, phone, company, note, answers at checkout and address of one order, and its tracking numbers. Give `buyers:read` only to a program that ships for you.

- There is no list of buyers. A token can open 500 orders in 24 hours.
- Each one is in the access log under **Settings → Privacy & data**.
- Once an order's details were erased, `buyer` is `null`.

## Errors

Every error body is `{"error": "code", "message": "what happened"}`.

| Status | `error` | Meaning |
|---|---|---|
| 400 | `invalid_request`, `request_too_large` | The request is wrong. Nothing was changed. |
| 401 | `missing_token`, `invalid_token`, `token_expired`, `token_revoked` | The token was not accepted. |
| 403 | `insufficient_scope`, `not_allowed` | The token may not do this, or the change must be made in the admin. |
| 404 | `not_found` | No such thing, or the API is off. |
| 409 | `conflict` | The data changed meanwhile. Read it again. |
| 415 | `unsupported_media_type` | Send `application/json`. |
| 429 | `rate_limited` | Wait for the `retry-after` seconds. |
| 500 | `unavailable` | Try again. A change that could not be logged is not made. |

## Limits

- 120 requests a minute per token, and 60 of them may be changes.
- After 30 refused sign-ins from one address in 15 minutes, that address gets `429` instead of `401`.
- Request bodies are at most 256 KB.
- `limit` defaults to 50. Values above 100 are cut to 100, and anything that is not a whole number of 1 or more gets 50. Products and stock return `next_after`. Pass it as `after`. Orders return `next_before`. Pass it as `before`. `null` means there is nothing more.

## What orders contain

Order answers give ids, status, amounts in minor units, country, dates, and items with their keys, SKUs, titles and quantities. Status is one of `reserved`, `awaiting_payment`, `paid`, `shipped`, `cancelled` or `expired`.

They also give tags, parcels without their tracking numbers, and what was refunded. They never include buyer names, emails, addresses, phone numbers, notes, tracking numbers or receipts. Those need the separate scope `buyers:read`.

## Watch out for

- Every change is written to the API log and to the activity log. The owner can see the last 100 requests in Settings → API access. Requests that only read are kept for 30 days. Changes are kept for a year.
- Cloudflare Access protects `/admin`, not `/api/admin/`. The token is what protects the API. The owner can add a Cloudflare rule to limit `/api/admin/*` to known addresses.
- The API sends no CORS headers, so a web page on another site cannot call it.

## Example: remove two units from stock

```bash
curl -X PATCH https://shop.example.com/api/admin/v1/inventory/silver-bar-1oz \
  -H "Authorization: Bearer $BITPIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"adjust": -2}'
```

The answer shows the key and what is left to sell:

```json
{ "key": "silver-bar-1oz", "available": 18 }
```

If the count would go below zero, the answer is `409` with the count that is there now.

---
title: Webhooks
description: How the shop sends order, subscription, review and payment events to your server, how each request is signed, and how failed deliveries are retried.
---

Webhooks send events from the shop to a server you run. The shop sends an HTTPS POST with a JSON body when something happens, such as an order being paid. No webhook is set up until the owner adds one under Settings → Webhooks.

## Add a webhook

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/webhook-add-still.webp" />
<img src="/media/webhook-add.webp" alt="An address is typed in, two events are ticked and the signing secret is shown once." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Adding a webhook. The secret belongs to a throwaway shop. The pictures use example data.</figcaption>
</figure>

1. Open Settings → Webhooks and select **Add a webhook**.
2. Enter the address. It must start with `https://`, use a public host name, and use the default port 443. It may not hold credentials, an IP address or an internal name such as `.local`. It may be up to 500 characters.
3. Tick the events you want. Tick none to receive all of them.
4. Confirm with the owner's password. The signing secret is shown once. Copy it then.

The shop keeps up to 5 webhooks. Each can be turned off, tested with **Send test**, or removed.

## Events

| Event | Sent when |
|---|---|
| `order.created` | A new order was placed |
| `order.on_terms` | A company's order was accepted on [payment terms](/sell/business-customers/#let-a-company-pay-later). It can ship; `order.paid` follows when nothing is left to pay |
| `order.deposit_paid` | The deposit of a pre-order was paid. Nothing ships yet |
| `order.paid` | An order was paid in full |
| `order.shipped` | An order was fully shipped |
| `order.cancelled` | An order was cancelled |
| `order.expired` | An unpaid order expired |
| `order.refunded` | A refund was created |
| `payment_issue.opened` | An order's payment needs a person, for example a double payment |
| `subscription.started` | A subscription started after its first payment |
| `subscription.cancelled` | A subscription was cancelled |
| `review.submitted` | A review was sent in and waits for approval |

## Request format

Each request is a POST with these headers:

- `content-type: application/json`
- `user-agent: Bitpify-Webhooks/1`
- `bitpify-event`: the event name
- `bitpify-delivery`: the id of the event, the same on every retry
- `bitpify-endpoint`: the id of this webhook, or of the [app](/developers/apps/)'s installation
- `bitpify-signature`: the signature, described below

The body has the same shape for every event:

```json
{ "id": "evt_…", "type": "order.paid", "created": 1786531200, "data": { … } }
```

For order events, `data.order` holds `id`, `status`, `currency`, `total_cents`, `subtotal_cents`, `discount_cents`, `tip_cents`, `country`, `created_at` and `items`. Each item has `sku` (the stock key), `quantity` and `unit_price_cents`. A bundle item lists its `components`. An item with add-ons has `addon_cents`, on top of its unit price, and `addons` with the names, choices and prices. The text a buyer typed is never sent: `has_text` only says that there is one. A backorder item has `backorder_quantity` and `backorder_date`. `tender_cents` appears only when store credit or a gift card paid part of the order. `deposit_cents` and `balance_due_cents` appear only on an order paid with a deposit; its `status` is `paid` once the deposit is, so ship only when `balance_due_cents` is 0. `terms_days`, `due_at` and `balance_due_cents` appear on an order on payment terms: its `status` is `paid` before the money is there, and it may ship. `taken_off_cents` is what the shop took off instead of being paid. `po_number` is the buyer's own order number, when they gave one. `duty_cents` appears only when [import duties](/orders/import-duties/) were collected; it is part of `total_cents`. `market_id` appears only on an order placed in a [market](/sell/markets/), with `shown_currency` and `shown_rate` when the buyer read another currency. The amounts are always in `currency`. `company_id` appears only on an order for a [company account](/sell/business-customers/): an id, never the name. `vat_relief_cents` appears only under reverse charge in a shop whose prices include VAT: `total_cents` is after it came off.

Other events carry ids and counts only. A refund adds `data.refund` with `amount_cents` and `currency`. A subscription event adds `data.subscription`. A review adds `data.review` with its id, product, rating and whether the buyer was verified.

The body has no buyer name, phone number or address. An endpoint with **Include the buyer's email in order events** ticked also gets `data.buyer.email` on order events. This is off by default. It is added when the event is sent and is never stored. It cannot be changed later. Remove the webhook and add it again.

## Signature

The header is `Bitpify-Signature: t=<unix seconds>,v1=<hex>`. The value `v1` is the HMAC-SHA256, in hex, of `t`, a dot, and the raw body. The key is the whole signing secret, the text that starts with `whsec_`.

Check the signature against the raw body you received, before you parse it. Reject a request whose `t` is more than a few minutes old. The shop does not check this for you.

## Retries

The shop waits up to 5 seconds for an answer. Any status outside 200 to 299 counts as a failure, and redirects are not followed. A failed delivery is retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours. After six attempts it is marked failed. Delivery records are kept for 30 days.

A retry sends the same `bitpify-delivery` id, so store the ids you have handled and skip repeats.

## Watch out for

- The signing secret is sealed with `PASSWORD_PEPPER`. If that secret changes, deliveries fail with "signing secret unreadable". Keep it safe.
- A webhook cannot be added until `PASSWORD_PEPPER` is set. The admin says so.
- The shop sends events from its cron job and from the request that caused them. Your receiver should answer quickly and do slow work later.
- These pages were written from the source code, not tested against a live receiver.

## Example: check a signature in Node.js

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

// rawBody: the request body exactly as received, as a string.
export function isGenuine(secret, signatureHeader, rawBody, maxAgeSeconds = 300) {
  const parts = Object.fromEntries(signatureHeader.split(',').map((p) => p.split('=')));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > maxAgeSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(parts.v1 ?? '');
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Call it with the signing secret from Settings → Webhooks, and the `bitpify-signature` header. Only act on the event when it returns `true`.

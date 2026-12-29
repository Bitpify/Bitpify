---
title: Build an app
description: How an app says what it wants, gets its token, hears about events and is opened from a shop's admin.
---

An app is a program on your server that shops can let in. You publish one JSON file. A shop's owner pastes its address, reads what you ask for and says yes. Your app then uses the [admin API](/developers/admin-api/) with exactly those rights.

A whole app in one file is in [`examples/app`](https://github.com/Bitpify/Bitpify/blob/main/examples/app/app.mjs). To try it, start a local shop with `npm run demo`, then run:

```bash
SHOP=http://127.0.0.1:8787 node examples/app/server.mjs
```

Add `http://127.0.0.1:9922/bitpify-app.json` under **Settings → Apps**. Only a shop in local development takes an `http://` address.

## The manifest

A JSON file at an `https://` address of yours. This is the address you give to shops.

```json
{
  "format": "bitpify-app",
  "version": 1,
  "id": "order-counter",
  "name": "Order counter",
  "about": "Counts your paid orders per country, and tags the large ones.",
  "developer": { "name": "Example Apps", "website": "https://example.com/", "support": "help@example.com", "privacy": "https://example.com/privacy" },
  "scopes": ["orders:read", "orders:write"],
  "why": { "orders:write": "To tag an order above 500 as “big”." },
  "events": ["order.paid"],
  "connect_url": "https://app.example.com/connect",
  "webhook_url": "https://app.example.com/events",
  "open_url": "https://app.example.com/",
  "links": [{ "place": "order", "label": "See the count", "url": "https://app.example.com/order" }]
}
```

| Field | |
|---|---|
| `id` | 3 to 40 lowercase letters, digits and hyphens. It never changes: a shop has one app per id |
| `name`, `about`, `developer.name` | Required, up to 40, 300 and 60 characters |
| `developer.support` | Required: an email address or an `https://` page |
| `developer.privacy` | An `https://` page. Required with `buyers:read` |
| `scopes` | Of the [admin API](/developers/admin-api/). Ask for what you need; a write scope includes reading |
| `why` | Optional: one sentence per scope, shown to the owner as your words |
| `events` | Optional: names of [webhook events](/developers/webhooks/#events). `review.submitted` needs `products:read`, all others `orders:read` |
| `connect_url` | Required: where the shop gives you your token |
| `webhook_url` | Required with `events` |
| `open_url` | Optional: the *Open* button |
| `links` | Optional, up to 4: a button on each `order` (needs `orders:read`) or `product` (needs `products:read`) |

`connect_url`, `webhook_url`, `open_url` and the links are on the same host as the manifest. The file is at most 64 KB and is not redirected.

## Connecting

After the owner's yes, the shop posts to `connect_url`:

```json
{ "type": "app.connected", "installation": "…", "shop": "https://shop.example.com", "api": "https://shop.example.com/api/admin/v1",
  "token": "bp_api_…", "token_expires_at": "2027-06-29T12:00:00.000Z", "secret": "whsec_…", "scopes": ["orders:read"], "events": ["order.paid"] }
```

1. **Check where it comes from.** Anyone can post to you, and anyone can run a shop. This first message can't be signed with a secret you know, because it brings the secret.
   - Take `shop` only as an `https://` address on the public web, never an IP address or a name in your own network, and follow no redirects. Otherwise a stranger could make your server call something inside it.
   - Make sure `api` is exactly `shop` followed by `/api/admin/v1`: that address answers 200 only to a token it knows, and that an `installation` you know still belongs to the same `shop`.
   - Call `GET {api}` with the token. A 200 shows that the message comes from that address, not that you know its owner. Limit how many shops you take, or keep a list of those you serve.
2. Store `installation`, `shop`, `api`, `token` and `secret`, encrypted.
3. Answer with a 2xx within 10 seconds. With anything else the shop throws the token away and shows the owner that you are not connected.

The same message can come again, after a failure or when the owner approved a new version. Take the new token; the old one has ended.

**`app.renewed`** has a new `token` and `token_expires_at`. A token lives 90 days; the shop sends the next one after 60 and tries once a day until you take it. The old one works for one more day.

**`app.removed`** has neither. Delete what you kept about this shop.

Check the signature of both, as of a webhook, with the `secret` you have.

A shop that removed or paused you answers your requests with `401`, `404` or `403 app_paused`. Stop asking.

## Events

They come to `webhook_url` like any [webhook](/developers/webhooks/), signed with your `secret`. The header `Bitpify-Endpoint` is the `installation`. They never hold a buyer's name or email.

## When someone opens you

*Open* and your links lead to your address with `shop`, `installation`, `t` and `sig`, and on a link also `place` and `ref` (the order's id or the product's slug). `sig` is the hex HMAC-SHA256, with your `secret`, of these six lines joined with `\n`:

```
open
<t>
<shop>
<installation>
<place, or empty>
<ref, or empty>
```

Refuse a wrong `sig`, and a `t` (seconds) more than 5 minutes old. A good one means that a person in this shop's admin sent it: staff who may see orders or products for a link, an owner for *Open*. It does not say who, and it proves no more than that: someone who came from a product may not be allowed to see orders, so don't show them buyers' details. Start a session of your own, and don't keep the address.

## Being found

Ask to be listed in the [directory](/developers/directory/). It is free.

## A new version

Change the manifest. Shops keep the version their owner approved until they look for a new one and say yes.

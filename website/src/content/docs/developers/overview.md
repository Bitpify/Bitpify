---
title: Developer overview
description: What you can connect to a Bitpify shop, which parts are off by default, and where each one is documented.
---

Bitpify is a Bitcoin-only shop. It runs as one Cloudflare Worker with a D1 database. These interfaces let your own systems, or outside services, read the shop or act on it. Each one has its own page.

## What you can connect

| Interface | Who calls it | Direction | Default | Page |
|---|---|---|---|---|
| Admin API | Your own programs, with a bearer token | Read, and write for some areas | Off. Turn it on under Settings → API access. | [Admin API](/developers/admin-api/) |
| Webhooks | Your server | Out: the shop sends a POST to you | No endpoints until you add one under Settings → Webhooks. | [Webhooks](/developers/webhooks/) |
| Apps | Programs by other developers | As the owner approved | None until the owner adds one under Settings → Apps. | [Build an app](/developers/apps/) |
| Storefront API | A shop front of your own, in the browser or on a server | Read, and price a cart | Off. Turn it on under Online store → Preferences → Storefront API. | [Storefront API](/developers/storefront-api/) |
| UCP | AI shopping agents | Read, and prepare an order | Off, each on its own. Turn it on under Online store → Preferences → AI shopping agents. | [AI agents](/developers/ai-agents/) |
| Product feed | Shopping comparison services | Read only | Off. Turn it on under Online store → Preferences → Product feed. | [Product feed](/developers/product-feed/) |

## What these interfaces do not do

- The admin API has no routes for settings, staff accounts, secrets, customers, refunds, store credit or gift cards.
- The admin API creates no orders and makes no refunds. Order answers leave out the buyer's name, email, address, phone number and note; those need a scope of their own.
- The Storefront API takes no orders and no buyer details. It opens the shop's checkout with the cart.
- Over UCP an agent can prepare a checkout, but not place the order or pay. The buyer does that on the shop.

## Addresses

- Admin API: `https://shop.example.com/api/admin/v1`
- Storefront API: `https://shop.example.com/api/storefront/v1`
- UCP business profile: `https://shop.example.com/.well-known/ucp`
- Product feed: `https://shop.example.com/product-feed.xml`
- Webhooks: the address you give the shop in Settings → Webhooks.

Replace `shop.example.com` with your own shop address.

## Things to know before you start

- Everything here is off until the owner turns it on.
- The Storefront API, UCP and the product feed answer 404 while the store is password protected. They answer 503 while the store is suspended.
- The admin API answers 404 for every path while it is off. It does not say that an API exists.
- Money is always a whole number of minor units. For a store in EUR, 5900 means 59.00.
- The store has one currency, set in `store.config.ts`. A product priced in bitcoin is shown in that currency only where an interface says so.
- The admin API, UCP and the product feed send no CORS headers, apart from the UCP profile. They are meant for servers, not for browsers on other sites. The Storefront API answers browsers on the websites you list.

## Check that your token works

```bash
curl -H "Authorization: Bearer $BITPIFY_TOKEN" https://shop.example.com/api/admin/v1
```

The answer names your token, its scopes and its expiry date, and gives the store currency:

```json
{
  "token": { "name": "Stock sync", "scopes": ["products:read", "inventory:read", "inventory:write"], "expires_at": "2027-03-14T09:00:00.000Z" },
  "currency": "EUR"
}
```

A `401` means the token was not accepted. A `404` means the API is off.

## How these pages were written

These pages were written from the source code of Bitpify 1.5.0. They have not been checked against a live shop. Where a feature is off by default, the page says so.

For the steps that turn each interface on, see [Settings](/admin/settings/). For what the owner can see in the logs, see [Privacy and data](/admin/privacy-and-data/).

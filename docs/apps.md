# Apps

An app is a program by another developer that works with your shop: it prints labels, keeps books, watches your stock. It runs on **its developer's own server**. None of its code runs in your shop or on your pages. What it can do is what a token of the [admin API](api.md) can do, with exactly the rights you approved.

## For the shop's owner

**Settings → Apps.** Only an owner can add, change or remove apps.

1. Paste the address its developer gave you, and choose *See what it asks for*. Nothing is connected yet.
2. Read who made it, where it runs, what it can read or change, and when it is told something. Rights that can cost you money or expose your buyers stand first.
3. Enter your password (and authenticator code) and choose *Let it in*. Every owner is told, by email when email is set up.

An app gets all it asks for, or nothing. If you don't want to give it a right, don't add it.

- **Pause:** it can read and change nothing and hears of no events, until you let it go on. Its token is still renewed, so it can go on later.
- **Remove:** its access ends at once. What it has read by then stays with its developer.
- **Look for a new version:** if a new version asks for more, you see what, and approve it with your password. Until then the version you have goes on. An app can't give itself more.
- **What it did** shows its last 50 requests. Changes are also in the activity log, and each buyer it reads is in the access log under *Privacy & data*.

An app hangs on the owner who let it in. When that account is removed or no longer an owner, the app stops, and its page says so. Another owner chooses *Connect again*.

Apps work whether or not *API access* is on: that switch is for your own programs. An app can never reach settings, staff, secrets, customer accounts, store credit or gift cards, refund, mark an order as paid, or make another token. A shop can have 20 apps.

Apps in the [directory](directory.md) were looked at before they were listed; the page says so. Nobody has checked any other. Add ones from developers you trust. If an app reads your buyers' details, name its developer in your privacy policy.

## For developers

[`examples/app`](../examples/app/app.mjs) is a whole app in one file without packages. Try it with a local shop: `npm run demo`, then `SHOP=http://127.0.0.1:8787 node examples/app/server.mjs`, and add `http://127.0.0.1:9922/bitpify-app.json`. Only a shop in local development takes an `http://` address.

### The manifest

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
| `scopes` | Of the [admin API](api.md). Ask for what you need; a write scope includes reading |
| `why` | Optional: one sentence per scope, shown to the owner as your words |
| `events` | Optional: names of [webhook events](https://docs.bitpify.com/developers/webhooks/#events). `review.submitted` needs `products:read`, all others `orders:read` |
| `connect_url` | Required: where the shop gives you your token |
| `webhook_url` | Required with `events` |
| `open_url` | Optional: the *Open* button |
| `links` | Optional, up to 4: a button on each `order` (needs `orders:read`) or `product` (needs `products:read`) |

`connect_url`, `webhook_url`, `open_url` and the links are on the same host as the manifest. The file is at most 64 KB and is not redirected.

### Connecting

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

### Events

They come to `webhook_url` like any [webhook](https://docs.bitpify.com/developers/webhooks/), signed with your `secret`. The header `Bitpify-Endpoint` is the `installation`. They never hold a buyer's name or email.

### Adding to checkout

With `checkout:write` you can put a text, a question or a tick box on the checkout page, stop an order, or hide a delivery option. You describe it, the shop shows it and checks it; you are not asked while a buyer waits. What buyers read waits for the owner's yes each time it changes, and so does a rule with when it applies, so tell them to look under *Settings → Checkout questions and rules*. See [checkout-blocks.md](checkout-blocks.md#from-an-app-or-your-own-program).

```js
await fetch(`${api}/checkout`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ parts: [{ id: 'insure', kind: 'tick', label: 'Insure my parcel', place: 'delivery', when: { min_cents: 10000 } }] }) });
```

### When someone opens you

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

### Being found

Ask to be listed in the [directory](directory.md#getting-your-app-or-theme-listed). It is free. When you ask for more rights later, tell us first: until the new version was looked at, shops read that your app asks for something else than when it was reviewed.

### A new version

Change the manifest. Shops keep the version their owner approved until they look for a new one and say yes.

## How it is built

`src/core/apps.ts` reads the manifest, `src/lib/apps.ts` talks to the app, `src/routes/admin/apps.tsx` has the pages. Tables: `apps`, and `app_id` on `api_tokens` and `webhook_endpoints` (`migrations/0101_apps.sql`).

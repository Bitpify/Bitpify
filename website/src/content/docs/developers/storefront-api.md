---
title: Storefront API
description: Build your own shop front on any address. Read products and content from the shop, price a cart, and open the shop's checkout with it.
---

You build the pages, on any address and with any tools. Bitpify gives them the products, prices the cart and takes the order:

1. Your page reads products, collections, pages and blog posts from the API.
2. Your page keeps the cart: a list of items and quantities, in the visitor's browser. `POST /cart` says what it costs.
3. A link from that answer opens your shop's own checkout with the cart in it. The buyer enters their details and pays there.

So your front end never sees a name, an address or a payment, and there is one admin, one stock and one set of rules.

A whole front end in two files, with no build step, is in [`examples/storefront`](https://github.com/Bitpify/Bitpify/blob/main/examples/storefront/front.mjs).

## Turn it on

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/storefront-api-on-still.webp" />
<img src="/media/storefront-api-on.webp" alt="The Storefront API is turned on for one website, and the example front end shows the shop’s products." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>From the setting to a front end of your own. The pictures use example data.</figcaption>
</figure>

In *Online store → Preferences → Storefront API*, tick the box and list the websites that may use it, one per line: `https://www.example.com`, without a path. `http://localhost:3000` works while you build. Requests from a page on another website get `403 origin_not_allowed`, and the browser keeps the answer from it.

There is **no key**. Everything here is public in your shop already, and a key in a web page can be read by anyone. A program on a server sends no `Origin` and gets the same answers.

The address is `https://<your shop>/api/storefront/v1`. The two can be on different domains. A common setup is the front end on `www.example.com` and the shop on `shop.example.com`.

To try the example: `npm run demo`, turn the API on for `http://localhost:3000`, then `npx serve -l 3000 examples/storefront` (or any file server) and open `http://localhost:3000/?shop=http://127.0.0.1:8787`.

## Reading

All of these are `GET`. Every one takes `?lang=fr` (a language that is on in your shop) and `?country=DE` (for shops with [markets](/sell/markets/)).

| Path | Gives |
|---|---|
| `/shop` | Name, logo, currency, languages, menus, where you ship to, and the price of one bitcoin |
| `/products` | A list of products, `page` by `page` |
| `/products/<handle>` | One product in full: description, pictures, variants, add-ons, quantity rule, subscriptions, quantity prices, custom fields, related products |
| `/products/<handle>/reviews` | Approved reviews, ten per page, while reviews are on |
| `/collections`, `/collections/<handle>` | Collections; their products are at `/products?collection=<handle>` |
| `/search?q=` | Products, collections, pages, articles and content entries |
| `/pages`, `/pages/<handle>` | Pages |
| `/blogs`, `/blogs/<blog>`, `/blogs/<blog>/<handle>` | Blogs and their published articles |
| `/policies`, `/policies/<handle>` | Policies that have text |
| `/content`, `/content/<type>`, `/content/<type>/<handle>` | Published [content entries](/store/content-types/), also of types without pages of their own |

`/products` takes `collection`, `q`, `handles` (`a,b,c`), `type`, `vendor`, `tag`, `available=1`, `min` and `max` (in the currency shown), `o.<option>=<value>` (repeat it for several), `sort` (`manual`, `best-selling`, `title`, `price-asc`, `price-desc`, `newest`), `page` and `limit` (24, at most 100). The answer has `total`, `pages` and `filters`: the options and values this list can be narrowed by.

```json
{
  "handle": "silver-bar-1oz", "name": "Silver bar 1 oz", "url": "https://shop.example.com/shop/silver-bar-1oz",
  "price": { "min": { "amount": 3900, "currency": "EUR" }, "max": { "amount": 3900, "currency": "EUR" } },
  "compareAt": null, "available": true, "needsChoice": false, "kind": "physical", "image": "https://…", "summary": "…"
}
```

- **Money** is `{ amount, currency }` in hundredths of the store currency. In a market with another currency, `local` is what to show the buyer. A product priced in BTC also has `sats`. `price` is `null` while such a product has no usable rate.
- **`needsChoice`**: false means the `handle` can go straight in the cart. True means there is a variant to pick, a required add-on or a price to name. Ask for the product in full and use the `item` of a variant.
- **Text** that can be formatted (products, pages, articles, policies, content entries) comes as `markdown` and as `html`. The description of a collection is plain text. The HTML is made by Bitpify from the text (no HTML from the text itself gets through). Pictures in it have full addresses; links to pages of the shop stay paths such as `/pages/care`, so your front end can answer them.
- Answers may be reused for 30 seconds (`cache-control`). A change in the admin shows after that.

## The cart

Keep the lines yourself, for example in `localStorage`, and send them whenever they change. Nothing is saved in the shop, so there is no cart id.

```js
const r = await fetch('https://shop.example.com/api/storefront/v1/cart', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    lines: [{ item: 'silver-bar-1oz', quantity: 2 }],
    country: 'DE',
    returnUrl: 'https://www.example.com/cart',
  }),
});
const cart = await r.json();
location.href = cart.links.checkout;
```

| You send | |
|---|---|
| `lines` | Up to 20 of `{ item, quantity }`. `item` is a product's handle, or the `item` of a variant. Optional: `plan` (a subscription), `amount` (pay what you want, in the `unit` the product names), `addons` (an object: the id of each add-on, with the text typed, the id of the choice, or `true`) |
| `codes` | Up to 5 discount codes |
| `country` | Where it goes: for shipping, taxes, duties and the market's prices. `postalCode` and `city` make it exact where a shop prices by postal code or carrier; `shippingRate` picks one of the rates |
| `tip` | `{ "percent": 5 }` or `{ "cents": 200 }`, when tips are on |
| `returnUrl` | A page on one of the listed websites: where the shop's *Continue shopping* and *Back to the shop* lead |

| You get | |
|---|---|
| `ready` | True when all of it can be ordered: no `problem`, no smallest order missed, and a delivery to `country` where one is given |
| `stopped` | Why the shop's own [rules](/admin/checkout-questions/) stop this cart, as sentences for the buyer. Empty when they don't; `ready` is false when there is one |
| `lines` | Each with name, picture, `price`, `total`, and `problem` when it can't be bought: `not_found`, `out_of_stock`, `quantity`, `addons`, `amount`, `no_price` or `unavailable`, with a sentence |
| `subtotal`, `discounts`, `shipping`, `tax`, `duty`, `deposit`, `total` | The figures of the shop's own cart. Without a country, `total` has no shipping in it |
| `codes` | `applied`, and `errors` with a reason each |
| `links` | `cart` and `checkout`: the same cart opened there |

Messages are in English; go by `code` to word them yourself.

The price that counts is worked out again when the order is placed. If something changed in between, the checkout says so before the buyer sends the order.

### What the link does

`links.checkout` opens `/shop/cart/open#…`. The cart is in the part after `#`, which browsers send to no server, so it is in no log. The shop checks it, **puts it in place of the cart that browser had there**, applies the codes, selects the country and goes on to checkout. If something is no longer on sale, the buyer sees the cart first, with a note.

After an order, *Back to the shop* leads to your `returnUrl` with `?ordered=1` added: empty your cart then. Not every buyer clicks it, so also let people empty the cart themselves.

Orders that came this way have the sales channel *Own shop front* in [reports](/store/reports/).

## Limits and errors

Per IP address: 120 reads and 60 carts a minute, then `429 rate_limited` with `retry-after`. A front end that is rendered on a server asks from one address for all its visitors, so keep answers there for a minute instead of asking for each visitor. Wrong discount codes count as they do in the shop.

Errors are `{ "error": "<code>", "message": "<a sentence>" }`: `400 invalid_request`, `403 origin_not_allowed`, `404 not_found`, `429 rate_limited`, `503 store_suspended`. While the API is off or the store is password protected, everything is `404`.

## What it does not do

- Orders, sign-in and order history stay on the shop's pages. Link to `/account` for them.
- Company prices and prices for a customer segment need a signed-in buyer, so they show only at the shop's checkout.
- Visits to your front end are not in the shop's analytics.
- Gift cards and store credit are entered at checkout.

If your front end is on the **same** address as the shop, you can also keep your own checkout page: see *External storefront* in the [README](https://github.com/Bitpify/Bitpify#readme).

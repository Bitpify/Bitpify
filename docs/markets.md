# Markets: prices and currency by country

How markets behave, and what they refuse. The help page for shop owners is [Sell in other countries](https://docs.bitpify.com/sell/markets/).

*Settings → Markets* shows buyers of some countries their own currency, at prices you decide. A shop without markets works as before; there is nothing to turn on. Only the owner can open it. Code: `src/core/market.ts` (what a market does to prices), `src/lib/markets.ts` (the database), `src/lib/fx.ts` (rates), `src/routes/market.ts` (the country picker). Migration `0088`.

## One rule: the shop's books stay in one currency

Orders, invoices, VAT, refunds, store credit, gift cards, limits and reports are in the store currency (`currency` in `store.config.ts`). A market changes what a product costs, and the currency a buyer reads. The Bitcoin amount is worked out from the store currency, as always.

An order placed in a market with another currency keeps that currency, its rate at that moment, and the amounts exactly as shown. Its page and its emails read the same for good, whatever the rate does later. They also say what is billed: “Billed as €57.03”.

## Prices

- **Converted:** the normal price, changed by the market's percentage (−90 to +300), times the rate, then rounded if you want (whole amounts, .99, .95, to 5 or 10).
- **A price of its own** for a product or a variant is what the buyer reads, to the cent, whatever the rate does. The crossed-out “was” price is not shown next to it. If the market changes its currency, the price stops counting and the market's page says so.
- **Only converted:** shipping, add-ons, tips, minimum orders, discounts of a fixed amount, gift cards, pay what you want, and products priced in BTC (their percentage applies in satoshis). A company with a [catalog](business.md#catalogs) keeps its catalog's prices, shown in the market's currency.
- **Sums add up.** Each line is its shown price times the quantity, and each total is the sum of what stands above it. Converting the total alone would often be a cent off.
- Currencies whose prices have no decimals in daily use (JPY, KRW, HUF, UAH and others) are shown without.
- Two different prices less than a cent of the store currency apart can read the same, one of them off by a cent. What is billed is not affected.

## Exchange rates

The European Central Bank's daily reference rates, for about 30 currencies. The Worker asks for them every few hours while a market is active, never while a buyer waits. A failed answer, an older file, or a rate that doubled or halved since the last one changes nothing. A rate 14 days old is no longer used: the market then shows the store currency, and *Settings → Markets* says so.

For any other currency, such as UAH, or to fix a rate yourself, enter your own. A market can also use the store currency, to change prices only.

## Who gets which market

On a market's [own address](#an-address-of-its-own), everyone gets that market. Elsewhere:

1. The country picked at the foot of a shop page, or typed at checkout. It is kept in the cookie `bp_country` for 180 days: a two-letter code, nothing else.
2. Otherwise the country the visitor connects from, as Cloudflare reports it. It is used for that request and not stored.
3. A country in no market gets the market for *every other country*, if you made one, and otherwise the normal prices.

**At checkout the delivery country decides**, whatever was picked. When a buyer enters another country, the page loads that country's prices, says so and keeps what they typed. The server checks it again: an order that comes from a page with other prices, or with another day's rate, is refused with `409 market_changed`, and the buyer sees the new total before anything is ordered. A digital order has no delivery, so the country the buyer enters is what counts.

## Where it applies

- **Subscriptions:** each renewal costs what the delivery country pays on that day.
- **Saved carts:** a reminder email shows the prices and the currency of the country that was typed.
- **Changes and exchanges:** an item added to an order costs what its market charges, at the order's own rate.
- **Orders you create yourself, and the counter,** use the normal prices.
- **The agent catalog and marketing emails** use the normal prices.
- **The product feed** has one address per market, see [below](#a-product-feed-per-market).
- **Page caching:** the market and its rate are part of the key of a cached page. A visitor who picked a country is not served from the cache.

## An address of its own

A market of specific countries can have a host name of its own, such as `shop.example.fr` or `fr.example.com`, and a language to open in. Migration `0090`.

1. **Add the host name to the shop's Worker** in Cloudflare (*Workers → your Worker → Settings → Domains & Routes → Add → Custom domain*). Without this it leads nowhere.
2. **Add it to the Turnstile widget**, under *Hostname management*. Otherwise the bot check refuses orders placed there.
3. **Enter it** on the market's page.

What it does:

- **Everyone there sees that market,** in its language, wherever they connect from. That language has no prefix there; the others do (`shop.example.fr/en/shop`).
- **The country picker** leads from one address to the other: to the same page, in the same language, with the cart. At checkout nobody is sent elsewhere: the page switches to the prices of the delivery country, as on the shop's own address.
- **Search engines:** each address names itself as canonical and has its own `sitemap.xml`. Every page lists all its versions with `hreflang`, per language and country, plus `x-default` for the shop's own address.
- **The admin, the Admin API and the agent catalog answer `404` there.** Cloudflare Access and passkeys are set up for the shop's own address only.
- **Accounts:** a sign-in is per address. A customer can sign in with the same password on each.
- **Emails, order pages and the way back from the payment page** use the shop's own address.
- Taking the address off the market makes the host show the shop as usual, with canonical links to the shop's own address. Remove the host from the Worker in Cloudflare too when you no longer use it. `/admin` opens on no host without a valid Cloudflare Access token, because the Worker checks it itself (unless you set `ADMIN_WITHOUT_ACCESS=1`: then the shop's own sign-in guards it).

The market for *every other country* can't have one: its visitors use the shop's own address.

**Without addresses of their own,** all markets share the shop's pages. Search engines mostly read them from the United States, so a market for it also decides the prices they see there.

## A product feed per market

While the [product feed](product-feed.md) is on, `/product-feed.xml?market=<id>` has the prices, currency and language of that market. The market's page shows the address. On a market's own address it is simply `/product-feed.xml`. An id without an active market is a `404`.

The page a feed links to must show the same price to whoever opens it. A market's own address does that by itself. Elsewhere the link names a country (`?country=FR`), which counts for that page only and is not remembered. While markets are active, the links of the shop's own feed have `?country=*`: the prices of a country that no market names.

## For programs

- `POST /api/cms/orders` takes `market`: `{ "id", "rate", "currency" }` as the page had it, or `null`. In a shop with markets, a checkout of your own must send it. The page's data (`#shop-data`) and `GET /api/cms/cart-lines?keys=…&country=…` hold the current one.
- Amounts in these answers stay in cents of the store currency. `market.shown` and `shown` list the amounts, as pairs of store cents and hundredths of the market's currency, that do not simply convert at the rate.
- [Admin API](api.md) orders and order webhooks have `market_id`, and `shown_currency` with `shown_rate` when the buyer read another currency. The orders CSV has `market_id`, `buyer_currency` and `buyer_rate` at the end.

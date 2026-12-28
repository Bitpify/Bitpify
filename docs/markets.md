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

1. The country picked at the foot of a shop page, or typed at checkout. It is kept in the cookie `bp_country` for 180 days: a two-letter code, nothing else.
2. Otherwise the country the visitor connects from, as Cloudflare reports it. It is used for that request and not stored.
3. A country in no market gets the market for *every other country*, if you made one, and otherwise the normal prices.

**At checkout the delivery country decides**, whatever was picked. When a buyer enters another country, the page loads that country's prices, says so and keeps what they typed. The server checks it again: an order that comes from a page with other prices, or with another day's rate, is refused with `409 market_changed`, and the buyer sees the new total before anything is ordered. A digital order has no delivery, so the country the buyer enters is what counts.

## Where it applies

- **Subscriptions:** each renewal costs what the delivery country pays on that day.
- **Saved carts:** a reminder email shows the prices and the currency of the country that was typed.
- **Changes and exchanges:** an item added to an order costs what its market charges, at the order's own rate.
- **Orders you create yourself, and the counter,** use the normal prices.
- **The product feed, the agent catalog and marketing emails** use the normal prices.
- **Page caching:** the market and its rate are part of the key of a cached page. A visitor who picked a country is not served from the cache.

## For programs

- `POST /api/cms/orders` takes `market`: `{ "id", "rate", "currency" }` as the page had it, or `null`. In a shop with markets, a checkout of your own must send it. The page's data (`#shop-data`) and `GET /api/cms/cart-lines?keys=…&country=…` hold the current one.
- Amounts in these answers stay in cents of the store currency. `market.shown` and `shown` list the amounts, as pairs of store cents and hundredths of the market's currency, that do not simply convert at the rate.
- [Admin API](api.md) orders and order webhooks have `market_id`, and `shown_currency` with `shown_rate` when the buyer read another currency. The orders CSV has `market_id`, `buyer_currency` and `buyer_rate` at the end.

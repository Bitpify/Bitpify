---
title: Sell in other countries
description: How to show buyers their own currency, set prices per country, use your own exchange rate and round prices.
---

A market is a group of countries with its own prices and its own currency. Buyers there read prices, their cart, the order page and emails in that currency.

Only the owner can add or change a market.

Your own books don't change. Orders, invoices, VAT, refunds and reports stay in your store currency, and buyers still pay in Bitcoin.

## Add a market

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/market-add-still.webp" />
<img src="/media/market-add.webp" alt="A market for the United States is added with US dollars, 5 percent on top and prices ending in .99, and a table lists what buyers there see." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Adding a market. The pictures use example data.</figcaption>
</figure>

1. Go to **Settings**, then **Markets**, and choose **Add market**.
2. Enter a **Name**. Only you see it.
3. Pick the **Countries**. A country can be in one market only. **Every other country** covers all countries that no market names.
4. Enter the **Currency buyers see**, such as `USD`.
5. Save. Buyers from those countries see it right away.

A market does not decide where you ship. Set that under [Shipping](/orders/shipping/).

## Set the prices

| You want | Do this |
|---|---|
| Your normal prices in another currency | Leave the rest empty. The daily rate of the European Central Bank is used. |
| Higher or lower prices there | Enter a **Price change in percent**, such as `10` or `-5`. |
| Tidy prices | Choose a **Rounding**, such as **Ending in .99**. |
| One exact price for an item | Type it in the table **Prices per item** on the market's page. It stays the same whatever the rate does. |
| A rate that doesn't move | Enter **Your own exchange rate**. |
| A currency without a daily rate, such as UAH | Enter **Your own exchange rate**. The market can't be active without it. |

The percentage and the rounding apply to product prices. Shipping, extras, tips and discounts of a fixed amount are only converted.

## What buyers see

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/market-buyer-still.webp" />
<img src="/media/market-buyer.webp" alt="A buyer picks the United States at the foot of the shop, the price changes from euros to dollars, and checkout shows the total in dollars and what is billed in euros." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Changing the delivery country, from the buyer’s side. The pictures use example data.</figcaption>
</figure>

- Visitors get the prices of the country they connect from.
- **Delivery country** at the foot of every page lets them pick another.
- At checkout, the delivery country decides. If it changes the prices, the page shows the new ones and says so.
- Under the total, the page says what is billed in your currency, for example **Billed as €57.03**. The payment page shows that amount too.

An order keeps the rate it was placed at. Its page and emails read the same later.

## Give a market its own address

A market can have an address such as `shop.example.fr`, and open in its own language.

1. In Cloudflare, open the shop's Worker. Under **Settings**, **Domains & Routes**, add the address as a **Custom domain**.
2. Open your Turnstile widget and add the address under **Hostname management**. Without this, orders placed there are refused by the bot check.
3. On the market's page, under **Address and language**, enter the address and pick the **Language**. Save.
4. Open the address and check a product's price.

Everyone who opens that address sees this market. The country picker leads from one address to the other and takes the cart along. Search engines are told which address is for which country and language.

- The admin stays at the shop's own address.
- Customers sign in on each address separately, with the same password.
- Emails link to the shop's own address.
- A market for **Every other country** can't have an address.

## Send a market's products to shopping services

Turn on the product feed under **Online store**, **Preferences**. Each active market then shows its own feed address on its page, with its prices, currency and language. See [Product feed](/developers/product-feed/) for the format.

Some services only take shops with a card or bank payment. Check their rules first.

## On an order

The order page in the admin shows amounts in your currency, and one line with what the buyer read and at which rate. The printed invoice is in your currency and says the same.

Refunds are in your currency. The refund email shows the buyer the amount in theirs.

## If prices show in your own currency

- **The market is off.** Open it and tick **Active**.
- **There is no exchange rate.** **Settings**, **Markets** shows a warning. The daily rate is asked for every few hours, and isn't used once it is 14 days old. Enter your own rate if you can't wait.
- **You are looking from another country.** Pick the country at the foot of a shop page.

## Good to know

- Each renewal of a subscription costs what the delivery country pays on that day.
- Orders you create yourself and counter sales use your normal prices.
- A company with a [catalog](/sell/business-customers/) keeps its catalog's prices, shown in the buyer's currency.
- To stop, turn a market off or delete it. Its countries see your normal prices again, and old orders stay as they were.

---
title: Inventory
description: How to set the stock you can sell, read committed, sold and waiting units, and give a product a backorder ship date in the Bitpify admin.
---

Inventory is the stock page. It sets how many units of each product or variant buyers can order. Names, prices and photos are edited on the [Products](/sell/products/) page.

Stock never goes below zero. An order cannot take more units than are available, unless the item is on backorder.

## The columns

- **Committed** counts units tied up in order requests and open invoices. If they expire, the units return to Available.
- **Sold** counts units on paid and shipped orders.
- **Waiting** is units owed to backorders that you have not yet been able to fill.
- **Available** is what buyers can order now. You edit this number.
- **Backorder: ships by** is the date the item ships when it is on backorder.

## Set stock

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/stock-set-still.webp" />
<img src="/media/stock-set.webp" alt="The available numbers of two products are changed and saved." width="1200" height="798" loading="lazy" decoding="async" />
</picture>
<figcaption>Setting stock. The pictures use example data.</figcaption>
</figure>

1. In the admin, open **Products**, then **Inventory**.
2. Find the product, or the variant row under it. Variants show their SKU.
3. Change the **Available** number.
4. Choose **Save**.

A row with a low number is outlined in amber when it is at or below the low-stock threshold. The default threshold is 5. You can change it under Settings, in **Store details**, as **Low-stock alert at**.

If a checkout reserves units while you are editing, that row is not saved. The page says so. Reload the page and enter the number again.

## Backorders

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/backorder-still.webp" />
<img src="/media/backorder.webp" alt="A ship date is set for a product with no stock, and the shop shows the date to buyers." width="1200" height="798" loading="lazy" decoding="async" />
</picture>
<figcaption>Taking orders for an item that ships later. The pictures use example data.</figcaption>
</figure>

A backorder lets buyers keep ordering an item after its stock runs out, until the ship date you set.

1. On **Inventory**, find a physical product or variant. Products that are digital, gift cards or bundles do not show the date field.
2. Enter a date under **Backorder: ships by**. Choose a date today or later.
3. Choose **Save**.

Buyers see the ship date before they order. New stock goes first to waiting backorders, paid orders before unpaid ones and the oldest first. To stop a backorder, clear the date. Orders already placed keep their ship date. A date that has passed turns the backorder off.

## Stock in several locations

Your shop keeps one count per item until you add a location. If you store items in more than one place, see [Stock in several locations](/sell/locations/).

## Stock from suppliers

Write down what you order from a supplier, see what is on its way and receive it with one form. See [Buy stock from suppliers](/sell/purchasing/).

## Unpaid order requests

Stock held by an order request that never gets an invoice is released after a set number of hours. The default is 48 hours. You set it under Settings, in **Unpaid order requests**, as **Expire order requests not invoiced within (hours)**. Setting it to 0 turns the expiry off. Then unpaid requests keep their stock until you cancel them. Expired requests also erase the personal data they hold.

## Watch out for

- A bundle has no stock of its own. Its row shows a number that comes from its items. See [bundles and price breaks](/sell/bundles-and-price-breaks/).
- Order requests reserve stock before they are paid. Committed units are not sold yet. They return to Available if the request or its invoice expires.
- Backorders have no store-wide switch. Each product or variant is on backorder only while it has a future ship date.

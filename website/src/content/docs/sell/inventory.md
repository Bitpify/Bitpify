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

1. Go to **Inventory** in the admin.
2. Find the product, or the variant row under it. Variants show their SKU.
3. Change the **Available** number.
4. Choose **Save**.

A row with a low number is outlined in amber when it is at or below the low-stock threshold. The default threshold is 5. You can change it under Settings, in **Store details**, as **Low-stock alert at**.

If a checkout reserves units while you are editing, that row is not saved. The page says so. Reload the page and enter the number again.

## Backorders

A backorder lets buyers keep ordering an item after its stock runs out, until the ship date you set.

1. On **Inventory**, find a physical product or variant. Products that are digital, gift cards or bundles do not show the date field.
2. Enter a date under **Backorder: ships by**. Choose a date today or later.
3. Choose **Save**.

Buyers see the ship date before they order. New stock goes first to waiting backorders, paid orders before unpaid ones and the oldest first. To stop a backorder, clear the date. Orders already placed keep their ship date. A date that has passed turns the backorder off.

## Stock in several locations

Your shop keeps one count per item until you add a location. Add locations when you store items in more than one place.

1. Go to **Settings**, then **Locations**, and choose **Add location**. The first location takes over all the stock you have now.
2. Give it a name and a country. Leave **Active** and **Sells online** ticked if buyers can order from it.
3. Under **Ships to**, keep **Everywhere** or pick the countries it can ship to.
4. Add your other locations. Use the arrows to set the order they are used in.
5. On **Inventory**, set the count at each location. To move units, use **Move units between locations** at the bottom of the page.

Buyers can order what active locations that sell online hold. At checkout, an item is refused if no location that ships to the buyer's country has enough of it.

An order ships from the first location that holds everything in it. If none does, it is split. The order page and the packing slip show where to pick each line. If an order is cancelled, expires or is returned to stock, its units go back to the location they came from.

You can't delete a location. Move its units away and untick **Active**.

## Unpaid order requests

Stock held by an order request that never gets an invoice is released after a set number of hours. The default is 48 hours. You set it under Settings, in **Unpaid order requests**, as **Expire order requests not invoiced within (hours)**. Setting it to 0 turns the expiry off. Then unpaid requests keep their stock until you cancel them. Expired requests also erase the personal data they hold.

## Watch out for

- A bundle has no stock of its own. Its row shows a number that comes from its items. See [bundles and price breaks](/sell/bundles-and-price-breaks/).
- Order requests reserve stock before they are paid. Committed units are not sold yet. They return to Available if the request or its invoice expires.
- Backorders have no store-wide switch. Each product or variant is on backorder only while it has a future ship date.

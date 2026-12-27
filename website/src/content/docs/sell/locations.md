---
title: Stock in several locations
description: How to keep a stock count for each warehouse, shop or stall, choose where each one ships, and move units between them.
---

Your shop keeps one count per item until you add a location. Add locations only when you store items in more than one place.

:::caution
The first location you add takes over all the stock you have now. A location can't be deleted later, only switched off, because orders refer to it.
:::

## Add a location

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/locations-add-still.webp" />
<img src="/media/locations-add.webp" alt="Settings, Locations is opened, a location is added with a name and country, two countries it ships to are ticked and it is saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Adding the first location. The pictures use example data.</figcaption>
</figure>

1. Open **Settings**, then **Locations**, and choose **Add location**.
2. Enter a **Name** and pick the **Country it is in**. The name shows in the admin and on packing slips.
3. Leave **Active** and **Sells online** ticked if buyers can order from it. For a market stall that sells only at the counter, untick **Sells online**.
4. Under **Ships to**, keep **Everywhere** or choose **Specific countries**.
5. Choose **Save location**.

A shop can have up to 20 locations. At least one active location must sell online. Use the arrows in the list to set the order they are used in.

## Set the count at each place

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/locations-stock-still.webp" />
<img src="/media/locations-stock.webp" alt="Inventory shows a field for each location under every item. Two counts are typed in and saved, then the form that moves units is shown." width="1200" height="798" loading="lazy" decoding="async" />
</picture>
<figcaption>A count for each location on the Inventory page. The pictures use example data.</figcaption>
</figure>

1. Open **Products**, then **Inventory**. Each item now has a field for each location.
2. Type the counts and choose **Save**.

## Move units

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/stock-move-still.webp" />
<img src="/media/stock-move.webp" alt="In the form at the bottom of Inventory an item, two locations and a number of units are picked, and the units are moved." width="1200" height="798" loading="lazy" decoding="async" />
</picture>
<figcaption>Moving ten units to the market stall. The pictures use example data.</figcaption>
</figure>

1. On **Inventory**, scroll to **Move units between locations**.
2. Pick the item, where it moves **From** and **To**, and the number of **Units**.
3. Choose **Move units**. All of the units move, or none if the first location doesn't hold that many.

## Where an order ships from

- Buyers can order what active locations that sell online hold.
- An order ships from the first location in the list that holds everything in it. If none does, it is split. The order page and the packing slip say where to pick each line.
- Checkout refuses an item when no location that ships to the buyer's country has enough of it, even if there is stock elsewhere.
- Units of a cancelled, expired or returned order go back to the location they came from.
- At the [point of sale](/sell/point-of-sale/), stock comes only from the location picked at the top of the till.

## Watch out for

- The product page shows the count for all countries together. A buyer may only learn at checkout that an item can't be sent to them.
- Which countries the shop ships to at all, and for how much, is set in [Shipping](/orders/shipping/). A location can only narrow that down.
- Pickup orders and digital items may use any location that sells online.
- The product CSV and the Admin API see one number, the total buyers can order. Set exact counts in **Inventory**.
- To stop using a location, move its units away and untick **Active**.

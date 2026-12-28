---
title: Buy stock from suppliers
description: How to write a purchase order, receive the goods and keep track of what each item costs you.
---

A purchase order is your list of what you ordered from a supplier. When the goods arrive, your stock goes up and Bitpify works out what each item cost you.

You need the permissions **Products and stock** and **Cost per item**.

## Add a supplier

1. Go to **Products**, then **Purchase orders**, and choose **Suppliers**.
2. Choose **Add supplier**.
3. Enter the **Name** and the **Currency you pay in**. Add an **Email** if you want to send orders from Bitpify.
4. Save.

## Write a purchase order

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/purchase-order-still.webp" />
<img src="/media/purchase-order.webp" alt="A purchase order is created for a supplier, two items are picked, their quantities and prices are typed in, and it is marked as ordered and emailed." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Ordering two items from a supplier. The pictures use example data.</figcaption>
</figure>

1. In **Purchase orders**, choose **Create purchase order** and pick the supplier.
2. Under **Add items**, pick what you want and choose **Add items**. Or add everything that is low on stock with one button.
3. Enter the **Quantity** and the **Price** of each item, and save the items. If you don't know a price, leave it empty.
4. Under **Details**, enter what else you know: the expected date, the freight, the address the goods go to. Save the details.
5. Choose **Mark as ordered**. Tick **Email it** to send it to the supplier. You can also print it or download it as a file.

The units now show as **Incoming** in **Inventory**. Buyers can't order them yet.

## Receive the goods

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/purchase-receive-still.webp" />
<img src="/media/purchase-receive.webp" alt="Receive goods is opened on the order, sixty of one hundred units are entered for one item, and Inventory shows the units that are still incoming." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Only a part of one item came. The pictures use example data.</figcaption>
</figure>

1. Open the order and choose **Receive goods**.
2. Enter how many units of each item arrived. Only count what you can sell.
3. Choose **Receive goods**.

If only a part came, receive the rest later. When everything is there, the order closes by itself. If the rest isn't coming, choose **Close order**.

Orders that wait for these items get theirs first. See [Backorders](/sell/inventory/#backorders).

If you made a mistake, correct the stock in **Inventory** and the cost on the product.

## What an item costs you

Bitpify adds a share of the freight and customs to the price of each item. Enter both on the order before you receive the goods.

It then averages the new units with those you still have. If you have 10 that cost €10.00 and buy 10 at €20.00, each costs €15.00.

- For an order in another currency, check the **Exchange rate**. It starts at the daily rate of the European Central Bank. Enter what your payment really cost.
- Leave out VAT that you get back.
- A variant can have a cost of its own. You see it in the variants table of the product.
- The product file (CSV) holds the costs too. If you import a file you exported before goods arrived, its older costs come back. Export a new file first, or delete the cost columns.

Each sale keeps the cost of the day it was paid. So the profit of earlier sales does not change when you buy at another price.

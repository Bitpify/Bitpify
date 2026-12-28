---
title: Bundles and price breaks
description: How to sell a set of products as one bundle, and how to set quantity price breaks and wholesale prices in the Bitpify admin.
---

Two features change what a buyer pays for a given quantity. A **bundle** is a product made of other products, sold at its own price. A **price rule** lowers the unit price once a buyer orders enough of an item.

## Bundles

A bundle is one product with its own price and no stock of its own. Selling one takes the set quantities out of each item's stock. The product page lists what is in the bundle, and packing slips list what to pick.

### Make a bundle

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/bundle-still.webp" />
<img src="/media/bundle.webp" alt="Two items and their quantities are picked in the Bundle card, and the shop lists what is in the bundle." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Making a bundle. The pictures use example data.</figcaption>
</figure>

1. Go to **Products** and open the product you want to be the bundle.
2. Find the **Bundle** card and open **Make this product a bundle**.
3. Choose an item in each row, and enter its quantity from 1 to 100.
4. Choose **Save bundle**. Save again to get more empty rows, up to 20 different items.

Saving a bundle sets the product's own stock to 0. To make the product an ordinary product again, set every item to None and save.

### Rules for bundles

- A bundle cannot have options or variants. Remove them first.
- A bundle cannot be a digital product, a gift card, a pay-what-you-want product or a subscription.
- A bundle cannot be inside another bundle.
- An item must be active, and it must not be digital, pay-what-you-want or a pre-order. If an item stops meeting these rules, the bundle shows that it cannot be sold until you change it.
- A bundle never backorders. It sells only what its items have in stock.
- A bundle weighs its items together, unless you give the bundle a weight of its own.

Each order keeps the items as they were when it was placed. Editing a bundle later does not change old orders.

## Price rules

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/price-breaks-still.webp" />
<img src="/media/price-breaks.webp" alt="A price rule with three quantity breaks is saved, then a product page lists the lower prices." width="1120" height="700" loading="lazy" decoding="async" />
</picture>
<figcaption>Making a price rule and seeing it on the shop. The pictures use example data.</figcaption>
</figure>

A price rule lowers the price of some products from a set quantity up. Rules are for everyone, or for one saved customer segment.

1. Go to **Discounts** and choose **Price rules**.
2. Choose **Create price rule**.
3. Enter a **Title**. Buyers see it on the product page, at checkout and on the order.
4. Choose who gets it: **Everyone**, customers in one segment, or companies with one [catalog](/sell/business-customers/#give-a-company-its-own-products-and-prices).
5. Choose which products it applies to: all products, specific collections, or specific products.
6. Choose a **Type**. **Percentage off** works for any number of products. **Price each** works for one product only.
7. Enter the **Breaks**, one per line, such as `10 = 5` for 5% off from 10 items. Up to 10 breaks are allowed. Use `1 = …` for a wholesale price from the first item.
8. Optionally set a **Minimum order**.
9. Tick **Discounts can be used on top of this price** if discount codes may also apply.
10. Set the status to Enabled, then save.

### How the price is chosen

Where several rules apply to the same item, the buyer gets the lowest price. Rules do not add up. The saving appears in the cart, at checkout and on the order, like a discount.

Some items are left out of the minimum order: gift cards, subscriptions and pay-what-you-want items. A product priced in bitcoin cannot use a fixed price each, because that price would go stale.

## Watch out for

- A segment price needs a signed-in account with a verified email. Visitors who are not signed in do not see it.
- The rules can name up to 5 different segments in total.
- The product page shows the breaks to buyers, so write the title and breaks the way you want buyers to read them.

Next, see [discounts and gift cards](/sell/discounts-and-gift-cards/) for codes and automatic discounts, and [inventory](/sell/inventory/) for the stock a bundle uses.

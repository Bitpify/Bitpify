---
title: Products
description: How to add, price, publish and archive products in the Bitpify admin, and what each product field does for buyers.
---

A product is what the shop sells. It has a title, a price, photos, a description, specifications and a status. You manage products in the admin under **Products**. Quantities are set separately on the [Inventory](/sell/inventory/) page.

## Add a product

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/product-add-still.webp" />
<img src="/media/product-add.webp" alt="A product is added with a title, handle, description, photo and price, set to Active and given stock." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Adding a product, then its stock. The pictures use example data.</figcaption>
</figure>

1. Go to **Products** and choose **Add product**. The product is saved as a draft unless you set its status to Active.
2. Enter a **Title**, up to 120 characters.
3. Enter a **URL handle**. Use lowercase letters, digits and single hyphens, up to 80 characters. The handle cannot be changed later, because stock rows and order lines refer to it.
4. Add a **Description**, up to 5,000 characters. Add **Specifications** as one `Label: value` line each.
5. Add photos under **Media**. A product can have up to 12 photos. Use **Make main** on a photo to make it the main one.
6. Set the **Price**. Choose whether the price is set in your store currency or fixed in bitcoin.
7. Set **Delivery** to Physical, Digital or Gift card. Gift card appears only when gift cards are on.
8. Set **Status** to Active, Scheduled, Draft or Archived, and choose a **Position**. Lower numbers show first in the shop.
9. Save the product.

## Schedule a product to go live

1. Open the product, or add a new one.
2. Set **Status** to Scheduled. The **Goes live on** field appears.
3. Pick the date and time, in your shop's time zone. Save.
4. Set its stock before that date.

The product stays hidden until then: its page is not found, it is in no list or search result, and it cannot be ordered. When the time comes it goes on sale by itself. **Products** has a **Scheduled** tab with every date.

If you pick another status, the date is dropped. An active product can be scheduled too: it leaves the shop until the date. With [page caching](/store/search-engines-and-speed/) on, a list can take up to a minute to show a product that just went live.

## Pricing fields

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/product-price-still.webp" />
<img src="/media/product-price.webp" alt="A compare-at price is added, and the shop shows the old price struck through." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Showing a sale price. The pictures use example data.</figcaption>
</figure>

- **Compare-at price** is the old price. It is shown struck through beside the price, with a Sale badge. It must be higher than the price.
- **Pay what you want** lets the buyer enter an amount. The price becomes the minimum. The suggested price and the maximum are optional. A pay-what-you-want product has no compare-at price, and it cannot be a bundle.
- **Cost per item** is what the item costs you. Customers never see it. Only staff with the cost permission can see the field. A variant can have its own cost, in the variants table. When you [buy stock with a purchase order](/sell/purchasing/), it is worked out for you.

## Variants and options

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/product-variants-still.webp" />
<img src="/media/product-variants.webp" alt="Two options with their values are typed in, and six variants are made from them." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Two options become six variants. The pictures use example data.</figcaption>
</figure>

A product can have up to three options, such as Finish or Size, each with up to 100 values, and up to 500 variants. Each variant has its own price, SKU, barcode, photo and stock. The variants table on the product page shows 50 at a time, filters by option value or SKU, and can change the price, compare-at price, SKU or stock of every matching variant at once. Stock is also set on the [Inventory](/sell/inventory/) page.

## Add-ons: engraving, a gift box and other extras

An add-on is something the buyer adds to a product, with or without an extra price. In the shop it shows under **Extras**, above the quantity.

1. Open the product and find the **Add-ons** card. Open **Offer an engraving, a gift box or another extra**.
2. Enter a **Name**, such as Engraving.
3. Choose **What the buyer fills in**: a text they type, a choice from a list, or a yes or no box.
4. Enter the price, or leave it empty when it is free. For a list, write one choice per line, and add `= 12.00` to a choice that costs extra.
5. For a text, set the **longest text** you can make.
6. Tick **The buyer has to fill it in** if you can't make the product without it.
7. Choose **Save add-ons**. An empty form appears for the next one, up to 10.

Buyers fill it in for each piece. Two rings with two names are two lines in the cart. The order, the packing slip and the emails show which text goes with which piece.

Discounts lower the price of the product, never of an add-on. An add-on has no stock count: use a variant when you need to count it. Gift cards can't have add-ons. What a buyer types is stored encrypted and is erased with their address.

If you change or remove an add-on, orders already placed keep theirs. A buyer who has it in the cart is asked to add the product again.

## Minimums and case sizes

By default a buyer can order from 1 up to your shop's own limit, which is in **Settings** under **Order limits**. Three fields on the product change that:

1. **Minimum quantity**: the smallest order, such as 24.
2. **Case size**: only multiples are sold. With 12, buyers can order 12, 24, 36 and so on.
3. **Maximum quantity**: the most per order. It replaces your shop's limit for this product and can be higher, up to 10,000 (200 for gift cards and products with license keys).

Leave a field empty when it does not matter. The minimum and the maximum must be multiples of the case size.

The product page tells buyers, for example "Sold in cases of 12. Minimum order: 24." The quantity box and the cart move to the next quantity that fits. Each variant counts by itself. When fewer are left than the smallest order, the item shows as sold out, unless it takes backorders.

These rules are for buyers. In an order you create yourself you can sell any number. At the counter only the maximum counts.

## Pre-orders and deposits

Fill in **Pre-order**, such as "Ships in May". The button then says Pre-order. Stock still limits how many can be ordered, unless the item takes backorders.

To take only part of the price at checkout:

1. Enter a whole number from 1 to 99 in **Pre-order deposit (%)** and save the product.
2. The buyer chooses at checkout: pay the deposit now, or everything now. Other items in the order are paid in full with the deposit. Shipping and a tip are paid with the rest.
3. When the goods are ready, open the order and choose **Ask for the rest**. See [Pre-orders paid with a deposit](/orders/payments/#pre-orders-paid-with-a-deposit).

The deposit is counted after discounts, with add-ons and VAT. It is not offered when the order also has a download, a gift card or a subscription, or when one of the two parts would be under 1.00.

## Other fields

- **Barcode**: spaces and dashes are removed. A valid GTIN of 8, 12, 13 or 14 digits is also written into the product's structured data.
- **Weight** in whole grams is used for weight-based shipping rates. Leave it empty to ignore weight. A digital product never counts toward shipping weight.
- **Edition size** shows the buyer "Limited to N".
- **Search engine listing** sets the page title and meta description. Leave them empty to use the product's own title and description.
- **Product type**, **Vendor**, **Collections** and **Tags** help you organise products and feed search.
- **Who can see it** can hide a product from everyone but [companies with it in their catalog](/sell/business-customers/#products-only-for-companies).
- **Tax class** gives the product another VAT rate. See [VAT and taxes](/orders/taxes/#reduced-and-zero-rates).
- **HS code** and **country of origin** are for customs papers. They show once a worldwide carrier is set up. See [Labels and live prices](/orders/labels-and-live-prices/).

## Group products in collections

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/collection-add-still.webp" />
<img src="/media/collection-add.webp" alt="A collection is given a title, set to Automated with a price condition and saved, and the matching products join it." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A collection that fills itself. The pictures use example data.</figcaption>
</figure>

1. Open **Products**, then **Collections**, and choose **Create collection**.
2. Enter a title.
3. Choose **Manual** to add products one by one, or **Automated** to set conditions, such as a price below 60. Matching products then join on their own, now and later.
4. Save.

## Archive or delete

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/product-archive-still.webp" />
<img src="/media/product-archive.webp" alt="A product is set to Archived, saved, and shown in the Archived list." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Archiving a product. The pictures use example data.</figcaption>
</figure>

Only a product that was never ordered can be deleted. Archive any other product instead. An archived product leaves the shop, and old orders keep its name.

## Import and export

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/product-csv-still.webp" />
<img src="/media/product-csv.webp" alt="The product file is chosen on the Import page and the preview lists what will change." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Changing many products with a file. The pictures use example data.</figcaption>
</figure>

Use **Import** to add or update products from a CSV file. You see a preview before anything is saved. The file must be UTF-8 and up to 1 MB. The `publish_at` column schedules a draft, as a time like `2027-03-31T09:00` in your shop's time zone. `deposit_percent` sets the deposit of a pre-order. `min_quantity`, `case_size` and `max_quantity` set how many a buyer can order. `company_only` (`yes` or empty) hides a product from everyone but companies. Use **Export** to get your products in the same format. For a file from another shop, see [Move from another shop](/start/move-from-another-shop/).

## Watch out for

- The URL handle is permanent. Choose it before you save the first time.
- A draft is not sold in the shop. Only Active products get a **View in shop** button.
- Subscription plans are set on a product, under **Purchase options**. A product with a subscription plan cannot be a bundle.
- Digital products have their own settings. See [digital products and subscriptions](/sell/digital-and-subscriptions/).

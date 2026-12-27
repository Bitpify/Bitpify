---
title: Products
description: How to add, price, publish and archive products in the Bitpify admin, and what each product field does for buyers.
---

A product is what the shop sells. It has a title, a price, photos, a description, specifications and a status. You manage products in the admin under **Products**. Quantities are set separately on the [Inventory](/sell/inventory/) page.

## Add a product

1. Go to **Products** and choose **Add product**. The product is saved as a draft unless you set its status to Active.
2. Enter a **Title**, up to 120 characters.
3. Enter a **URL handle**. Use lowercase letters, digits and single hyphens, up to 80 characters. The handle cannot be changed later, because stock rows and order lines refer to it.
4. Add a **Description**, up to 5,000 characters. Add **Specifications** as one `Label: value` line each.
5. Add photos under **Media**. A product can have up to 12 photos. Use **Make main** on a photo to make it the main one.
6. Set the **Price**. Choose whether the price is set in your store currency or fixed in bitcoin.
7. Set **Delivery** to Physical, Digital or Gift card. Gift card appears only when gift cards are on.
8. Set **Status** to Active, Draft or Archived, and choose a **Position**. Lower numbers show first in the shop.
9. Save the product.

## Pricing fields

- **Compare-at price** is the old price. It is shown struck through beside the price, with a Sale badge. It must be higher than the price.
- **Pay what you want** lets the buyer enter an amount. The price becomes the minimum. The suggested price and the maximum are optional. A pay-what-you-want product has no compare-at price, and it cannot be a bundle.
- **Cost per item** is what the item costs you. Customers never see it. Only staff with the cost permission can see the field.

## Variants and options

A product can have up to three options, such as Finish or Size, each with up to 100 values, and up to 500 variants. Each variant has its own price, SKU, barcode, photo and stock. The variants table on the product page shows 50 at a time, filters by option value or SKU, and can change the price, compare-at price, SKU or stock of every matching variant at once. Stock is also set on the [Inventory](/sell/inventory/) page.

## Other fields

- **Barcode**: spaces and dashes are removed. A valid GTIN of 8, 12, 13 or 14 digits is also written into the product's structured data.
- **Weight** in whole grams is used for weight-based shipping rates. Leave it empty to ignore weight. A digital product never counts toward shipping weight.
- **Edition size** shows the buyer "Limited to N".
- **Pre-order** adds a note such as a ship date. The button then says Pre-order. Stock still limits how many can be ordered, unless the item takes backorders.
- **Search engine listing** sets the page title and meta description. Leave them empty to use the product's own title and description.
- **Product type**, **Vendor**, **Collections** and **Tags** help you organise products and feed search.

## Archive or delete

Only a product that was never ordered can be deleted. Archive any other product instead. An archived product leaves the shop, and old orders keep its name.

## Import and export

Use **Import** to add or update products from a CSV file. You see a preview before anything is saved. The file must be UTF-8 and up to 1 MB. Use **Export** to get your products in the same format.

## Watch out for

- The URL handle is permanent. Choose it before you save the first time.
- A draft is not sold in the shop. Only Active products get a **View in shop** button.
- Subscription plans are set on a product, under **Purchase options**. A product with a subscription plan cannot be a bundle.
- Digital products have their own settings. See [digital products and subscriptions](/sell/digital-and-subscriptions/).

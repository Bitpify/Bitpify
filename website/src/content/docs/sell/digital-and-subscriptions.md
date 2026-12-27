---
title: Digital products and subscriptions
description: How to sell downloadable files and license keys, and how to offer subscribe-and-save plans, in the Bitpify admin.
---

Digital products are files buyers download after they pay. They weigh nothing and never count toward shipping. Subscriptions let a signed-in buyer order a product on a schedule. Each renewal is a new order with its own bitcoin invoice.

## Sell a digital product

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/digital-product-still.webp" />
<img src="/media/digital-product.webp" alt="The download period and limit are set and two license keys are added." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Setting up a download with license keys. The pictures use example data.</figcaption>
</figure>

1. Go to **Products**, open the product, or add one, and set **Delivery** to **Digital**.
2. In the **Digital delivery** card, set the **Download period (days)**. The default is 30 days, counted from payment. Enter 0 for links that never expire. The maximum is 3650.
3. Set **Downloads per order**. The default is 5, and it applies to all files of the product together. Enter 0 for no limit. The maximum is 1000.
4. Upload files under **Files**. A product can have up to 10 files, and each file can be up to 90 MB.
5. Optionally, tick **Give each unit sold a license key from this product's pool**, then paste keys under **Add keys**, one per line.
6. Save the product.

Each paid order gets its own download access, with the terms in force when it was paid. Downloads use signed links, and the shop checks the order on every request.

### License keys

Keys are added in batches of up to 1000. A key already in the pool is skipped. An order that is waiting for a key gets one first, and the buyer is sent it by email. **Remove unassigned keys** deletes the keys nobody has received.

### Refunds and cancellations

A refund or a cancelled order revokes the download access for that order. Staff can restore access on the order page with **Restore access**. The button reads **Reset access** while access is still open.

## Offer a subscription

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/subscription-plan-still.webp" />
<img src="/media/subscription-plan.webp" alt="A monthly plan with a discount is added, and the shop offers it next to a one-time purchase." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Adding a monthly plan. The pictures use example data.</figcaption>
</figure>

1. Open the product in **Products**.
2. Find the **Purchase options** card. A one-time purchase is always offered.
3. Enter **Deliver every** and choose **Weeks** or **Months**. The interval can be 1 to 12.
4. Optionally enter a **Discount %** from 0 to 50.
5. Choose **Add plan**. A product can have up to 6 plans.

Shoppers see the plans on the product page. They must be signed in with a verified email to subscribe.

### What happens at each renewal

- The shop creates a renewal order and emails the buyer its bitcoin invoice.
- If the renewal is not paid within 3 days, the buyer gets one reminder.
- If it is still unpaid after 7 days, the renewal order expires, its stock goes back, and the subscription pauses.

Shoppers can pause, resume, skip or cancel a subscription from their account. A subscription that you paused cannot be resumed by the shopper. Only you can resume it.

Track all subscriptions under **Subscriptions** in the admin. The tabs are All, Active, Paused, Waiting for first payment and Cancelled.

## Watch out for

- A gift card cannot be sold as a subscription.
- Bitcoin payments cannot be taken automatically from a buyer's wallet. Each renewal waits for the buyer to pay the invoice.
- Removing a plan hides it from the shop. Current subscribers keep it until they cancel.
- A digital product is still limited by its stock. Set it on the [Inventory](/sell/inventory/) page, for example to the number of keys you have.
- The plan discount is taken off the product price. Check the price on the product page before you publish.
- The automated tests use a mock BTCPay Server, not a live one.

For stock and backorders, see [inventory](/sell/inventory/). For codes and discounts that can apply to a subscription, see [discounts and gift cards](/sell/discounts-and-gift-cards/).

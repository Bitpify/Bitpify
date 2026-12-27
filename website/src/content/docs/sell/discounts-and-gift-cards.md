---
title: Discounts and gift cards
description: How to create discount codes and automatic discounts, decide which ones combine, and turn on and manage gift cards in the Bitpify admin.
---

A discount lowers what a buyer pays. It is either a **code** the buyer types at checkout, or an **automatic discount** that applies on its own. A gift card is a product whose code, once paid, can be spent at checkout. Discounts are under **Discounts** in the admin. Gift cards are turned on in Settings and managed from Customers.

## Create a discount

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/discount-code-still.webp" />
<img src="/media/discount-code.webp" alt="A code for ten percent off the order is made, with a minimum purchase and one use per customer." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Making a discount code. The pictures use example data.</figcaption>
</figure>

1. Go to **Discounts** and choose **Create discount**.
2. Choose a type:
   - **Amount off products**: a percent or fixed amount off some or all products.
   - **Amount off order**: a percent or fixed amount off the whole order.
   - **Buy X get Y**: buy some items, and get others free or at a percent off.
   - **Free shipping**: the shipping quoted on the invoice becomes free.
3. Choose **Discount code** or **Automatic discount**. A code is 3 to 40 letters, digits, hyphens or underscores. Leave it empty to have one generated.
4. Enter the **Title**, the **Value** and, for product discounts, the products or collections.
5. Set any **Minimum purchase requirements**: an amount, or a quantity of items.
6. Set **Total uses** and, if you want, **Limit to one use per customer (by email)**.
7. Tick the discount classes it may combine with.
8. Set the start and end dates. An empty end means no end date.
9. Set the status to Enabled, then save.

Discounts show as Active, Scheduled, Expired or Disabled in the list. You can disable or enable one without deleting it, and you can delete it.

## Decide what combines

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/discount-checkout-still.webp" />
<img src="/media/discount-checkout.webp" alt="A buyer types the code at checkout and the total goes down." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>The code at checkout. The pictures use example data.</figcaption>
</figure>

Two discounts apply together only when each one allows the other. Otherwise the buyer gets the set that saves the most. A free shipping discount cannot combine with another free shipping discount. A buyer can enter up to 5 codes on one order.

Automatic discounts take part in the same choice as codes. A code that cannot be used with the discount that saves more is shown with a message. A code that depends on a shipping price waits until the buyer has picked a country.

## Turn on gift cards

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/gift-cards-still.webp" />
<img src="/media/gift-cards.webp" alt="Gift cards are turned on in Settings, then a gift card product is added." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Turning gift cards on and adding one to sell. The pictures use example data.</figcaption>
</figure>

Gift cards are off until you turn them on.

1. Go to **Settings** and choose **Gift cards**.
2. Tick **Sell gift cards** and save. Only the owner can change this.
3. Create or open a product and set **Delivery** to **Gift card**. Its price, or the price of each variant, is the value on sale.

A gift card is paid in bitcoin, gets no discount, and no VAT is charged when it is sold. VAT applies to what a buyer later spends it on. A gift card cannot be priced in bitcoin, and it cannot be pay-what-you-want.

When a paid order buys a gift card, the code is emailed once. The shop does not store the code. It keeps a keyed hash and the last four characters.

## Manage gift cards

Open **Customers**, then **Gift cards**. The button shows only when gift cards are on, and only to staff with the store credit permission. Search by the last four characters of a code. Each card shows its state and balance. You can:

- **Disable** a card to stop it being spent, and **Enable** it again later.
- **Send a new code**. The old code stops working.
- **Void** a card to remove its remaining balance for good. Do this before you refund the purchase.

The page shows the total still outstanding on all gift cards.

## Watch out for

- A discount limit counts orders that are not cancelled or expired. Those orders give their use back.
- A minimum purchase is counted on the whole cart, before discounts.
- Voiding a card cannot be undone.
- A gift card cannot be sold as a subscription.
- The automated tests use mocks for payments. Test a discount and a gift card on a copy of your shop before you rely on it for real sales.
- The discount and gift card rules have not had an independent security audit. See [what Bitpify is](/start/what-is-bitpify/) for the current status.

For the bundles and quantity prices that work alongside codes, see [bundles and price breaks](/sell/bundles-and-price-breaks/).

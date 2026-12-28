---
title: Point of sale
description: How to sell at a counter, market stall or fair with a phone or tablet, take bitcoin by QR code, and give a cashier access to the till only.
---

The point of sale is a full-screen till for a phone or tablet. The customer pays in bitcoin by scanning a code, into the same wallet as your online shop. It takes no cash or cards. It is off until you turn it on.

## Turn it on

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/pos-setup-still.webp" />
<img src="/media/pos-setup.webp" alt="Point of sale is ticked in Settings, a country is picked, the page is saved and the till is opened." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Turning the till on. The pictures use example data.</figcaption>
</figure>

1. Connect a payment app in **Settings → Payments**, if you have not yet. See [Payments](/orders/payments/).
2. Open **Settings → Point of sale** and tick **Turn on Point of sale**.
3. Pick the **Country of your counter**. Its VAT rate applies to every counter sale.
4. Save. **Point of sale** now shows in the menu. You can also open `/admin/pos` on the device at the counter.

## Make a sale

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/pos-sale-still.webp" />
<img src="/media/pos-sale.webp" alt="Three items are tapped, Charge is pressed, the QR code is shown, the payment is seen and then the sale turns to Paid." width="1200" height="826" loading="lazy" decoding="async" />
</picture>
<figcaption>A sale from the first tap to Paid. The wait for confirmations is cut short here. The pictures use example data.</figcaption>
</figure>

1. If your shop has [locations](/sell/locations/), pick yours at the top. The device remembers it.
2. Tap products, search, or scan a barcode. A scanner that works as a keyboard needs no setup. If a product has add-ons, such as an engraving, fill them in and choose **Add to the sale**.
3. If you like, open **Discount code, receipt email, note**. A tip can be added when tips are on in **Settings → Checkout**.
4. Press **Charge**. The items are reserved and the code shows at once.
5. Let the customer scan the code.

On a phone, the sale opens from the button at the bottom:

<figure class="walkthrough walkthrough-phone">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/pos-phone-still.webp" />
<img src="/media/pos-phone.webp" alt="On a phone a product is tapped, the sale is opened, Charge is pressed and the QR code is shown." width="645" height="1198" loading="lazy" decoding="async" />
</picture>
<figcaption>The same till on a phone. The pictures use example data.</figcaption>
</figure>

## When to hand over the goods

| The screen says | What to do |
|---|---|
| **Waiting for payment** | Let the customer scan the code |
| **Part paid** | The code now asks for the rest |
| **Payment seen, not confirmed** | Not paid yet. Leave it open and press **New sale** if others are waiting |
| **Paid** | Hand over the goods |
| **Expired** | Choose **Make a new code**, or cancel |
| **Underpaid**, **Paid after the sale closed**, **Needs the owner** | Keep the goods. The owner looks in **Orders → Payment issues** |

The till says **Paid** after the number of confirmations set in **Settings → Payments**. A Bitcoin block takes about ten minutes on average, sometimes much longer. With 0 confirmations it says **Paid** as soon as the payment app accepts the payment, but an unconfirmed payment can still be reversed. Decide what your goods are worth to you.

## Find or cancel a sale

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/pos-cancel-still.webp" />
<img src="/media/pos-cancel.webp" alt="The Sales list is opened, a sale that waits for payment is opened and cancelled." width="1200" height="826" loading="lazy" decoding="async" />
</picture>
<figcaption>Cancelling a sale nobody paid. The pictures use example data.</figcaption>
</figure>

1. Press **Sales** to see every open sale and today's sales, from all devices.
2. Open a sale to see its code again, or whether it has been confirmed.
3. Choose **Cancel sale** if nothing has been paid. The items go back in stock.

A sale with money on it can't be cancelled at the till. To take goods back later, exchange them as below, or record a return on the order. See [Returns and refunds](/orders/returns-and-refunds/).

## Exchange items

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/pos-exchange-still.webp" />
<img src="/media/pos-exchange.webp" alt="An order number is typed in at the till, one silver round comes back, a silver bar is picked instead, and the customer pays the difference." width="1200" height="826" loading="lazy" decoding="async" />
</picture>
<figcaption>A silver round for a dearer silver bar. The pictures use example data.</figcaption>
</figure>

Swap something a customer brings back for something else, in one sale. This works for counter sales and for online orders.

1. First turn it on: in **Settings → Point of sale**, enter for how many days after a sale items can be exchanged, and save.
2. At the till, press **Exchange**.
3. Scan the code on the receipt, or type the order number and press **Find the order**.
4. Use **+** to say how many of which item come back, and pick the **Reason**.
5. Untick **The items can be sold again** if they are damaged.
6. Press **Pick the new items** and tap what the customer takes instead.
7. Press **Charge** and let the customer scan the code. If there is nothing to pay, press **Finish the exchange**.

What the customer paid for the returned items comes off the new ones. If the new items cost less, the till shows what is left for the customer. The owner refunds it on the old order.

If the sale is cancelled or nobody pays, nothing has changed: give the items back.

## Give a cashier access

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/pos-cashier-still.webp" />
<img src="/media/pos-cashier.webp" alt="A staff member is added with every area set to No access and only Point of sale ticked." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A cashier who can open the till and nothing else. The pictures use example data.</figcaption>
</figure>

1. Open **Settings → Users and permissions** and enter the person's name, email and a temporary password.
2. Set every area to **No access**, and tick **Point of sale**.
3. Choose **Add staff member**.

A cashier can sell and see today's counter sales. If you turned on exchanges, they can also enter an order number and exchange its items, without seeing who bought them. They can't open other orders, customers, products or settings, change a price, or give a discount without a code.

## Watch out for

- Downloads, gift cards, pre-orders and pay-what-you-want items are not sold at the counter.
- A counter sale is an ordinary order marked **Point of sale**. Once paid it becomes **Handed over**, with no shipping email.
- If the connection drops while you charge, press **Check what happened**. The same sale is never made twice.
- Ask your accountant what a receipt must show, and whether your country asks for a certified till. Bitpify is not one.
- Make one small real sale before your first day at the counter.

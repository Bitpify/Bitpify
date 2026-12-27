---
title: Orders
description: How to find, work through, ship and close orders in the Bitpify admin, from the order list to the order page.
---

Every sale becomes an order. A buyer at the shop checkout sends an order request. You quote shipping, send a Bitcoin invoice, and ship once the payment is in. You can also create an order yourself for a sale agreed by email or message.

## Find an order


<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/order-find-still.webp" />
<img src="/media/order-find.webp" alt="The order tabs are opened one by one, then an order is found by its buyer's email." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Tabs and search. The pictures use example data.</figcaption>
</figure>
1. Open **Orders** in the admin.
2. Pick a tab:
   - **All** shows every order.
   - **Requests** holds order requests you have not invoiced yet.
   - **Invoiced** holds orders with an invoice that is not paid yet.
   - **Needs attention** holds flagged orders and invoices that expired.
   - **Unfulfilled** holds paid orders that have not shipped.
   - **Fulfilled** holds shipped orders.
   - **Closed** holds cancelled and expired orders.
3. Or type in the search box. It matches an order id, a tracking number, an exact email address or a pickup code. Buyer details are sealed, so partial names do not match.

To keep a filter you use often, type a name next to **Save view**. The team can open a saved view from the tabs, up to 12 of them.

## Work through a request

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/invoice-still.webp" />
<img src="/media/invoice.webp" alt="An order request is opened, the shipping cost is typed in, the invoice is created and the order changes to Invoice sent." width="1120" height="700" loading="lazy" decoding="async" />
</picture>
<figcaption>From order request to invoice. The pictures use example data.</figcaption>
</figure>

1. Open the order and check the items, the buyer note and the shipping address.
2. Under **Payment**, find **Quote shipping & send the invoice**, enter the shipping cost and choose **Create [payment app] invoice**. If you approve orders by hand, the button reads **Approve and create [payment app] invoice**.
3. Wait for payment. Select **Re-check payment** to ask your payment app for the latest status. Select **Email invoice again** if the buyer lost the link.
4. Select **Mark as paid** only when the money has arrived. For a request paid some other way, use **Mark as paid (outside BTCPay)**.

If your payment app holds the invoice for approval, the order page says so. Approve or decline it in that app. It cannot be done from the admin.

### When the invoice expires unpaid

1. For a while after the invoice runs out (one hour by default, set in **Settings → Payments**) the order stays open and its stock reserved. Use **Send a new invoice** on the order page.
2. After that the order closes as **Expired** and its stock goes back on sale. To invoice it again, open it and use **Reopen and send a new invoice**. It takes the stock again and keeps the prices of the order.

About an hour after an order closes, its shipping address is erased. The reopen form then asks you to type it again. An order cannot be reopened when a payment arrived late, when the buyer's details were erased, when part of it was paid from a balance, or when it belongs to a subscription or an exchange. The page says which.

## Ship an order

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/ship-still.webp" />
<img src="/media/ship.webp" alt="A paid order is opened, a tracking number is typed in and the order is marked as shipped." width="1120" height="700" loading="lazy" decoding="async" />
</picture>
<figcaption>Shipping a paid order. The pictures use example data.</figcaption>
</figure>

1. Under **Ship this order**, choose the **Carrier** and type the **Tracking number**.
2. Leave **Email the buyer the tracking number** ticked to send it, or untick it.
3. Select **Mark as shipped**.

To print a carrier label instead of typing a number, see [Labels and live prices](/orders/labels-and-live-prices/).

To send part of an order now, lower the quantity under **Items in this parcel**. The rest stays **to ship** and gets its own tracking number later.

Pickup orders use **Ready for pickup** instead. Then select **Mark as picked up** when the buyer collects the order.

## Create an order yourself

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/order-create-still.webp" />
<img src="/media/order-create.webp" alt="Two items and the buyer's details are entered, and the order is saved as a request." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>An order agreed by email or message. The pictures use example data.</figcaption>
</figure>

1. Open **Orders** and choose **Create order**.
2. Enter how many of each item, then the buyer's details.
3. Choose **Save as order request** to quote shipping and send an invoice next. Choose **Already paid** if the money came another way.
4. Choose **Create order**.

To sell face to face, use the [point of sale](/sell/point-of-sale/) instead.

## Cancel, edit and change


<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/order-edit-still.webp" />
<img src="/media/order-edit.webp" alt="The quantity on an order request is changed and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Changing an order request. The pictures use example data.</figcaption>
</figure>
- **Cancel order** and **Expire (unpaid)** apply to unpaid orders and put the stock back.
- **Cancel paid order** puts the stock back if you tick **Put the items back in stock**. It does not refund anything. Refund the buyer yourself, as described in [Returns and refunds](/orders/returns-and-refunds/).
<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/order-cancel-still.webp" />
<img src="/media/order-cancel.webp" alt="An unpaid order is cancelled from More actions, after a confirmation, and its stock goes back." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Cancelling an unpaid order. The pictures use example data.</figcaption>
</figure>

- **Edit** is shown on order requests that are not invoiced yet. You can change quantities and add products.
- **Change items** is shown on paid orders, to the owner only. The change waits for its own payment. While it waits, the order cannot ship, be refunded or take a return.

## Watch out for

- Reserved stock goes back at the time shown under the payment total, unless a payment arrives or you send a new invoice.
- **Erase shipping details** removes the name, phone and address for good. It is offered only on delivered, cancelled or expired orders.
- The access log records each time staff open an order that still has its shipping details, or print packing slips or invoices. See [Privacy and data](/admin/privacy-and-data/).
- Only the owner can create an order marked **Already paid**. If staff choose it, nothing is saved: they save it as an order request instead.
- **Cancel unpaid** in the bulk bar skips paid and shipped orders. Open those one by one.
- Packing slips and invoices print from the **Packing slip** and **Invoice** buttons, or from the bulk bar.

For payment settings, see [Payments](/orders/payments/). For delivery rates, see [Shipping](/orders/shipping/).

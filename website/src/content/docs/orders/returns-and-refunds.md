---
title: Returns and refunds
description: How to record a return, send money back through your payment app, and refund to store credit or a gift card when those features are on.
---

A return and a refund are two separate steps. **Record a return** notes which items came back and whether they went back into stock. It does not move any money. To send money, use the **Refunds** card on the order page.

## Record a return

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/return-record-still.webp" />
<img src="/media/return-record.webp" alt="One returned item, a reason and the restock box are set, and the return is recorded." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Recording a return. The pictures use example data.</figcaption>
</figure>

1. Open a paid or shipped order.
2. In the **Returns** card, select **Record a return**.
3. Enter how many of each item came back. Items already returned are shown, and you cannot return more than the buyer bought.
4. Choose a **Reason** and add a **Note** if you want one.
5. Enter a **Refund amount**. It can be up to the invoice total. The value is only recorded.
6. Leave **Put the returned items back in stock** ticked to restock them, or untick it.
7. Select **Record return**.

A return cannot be recorded while a change to the order is waiting for payment.

If the buyer asked for a return, a banner shows their request on the order. Select **Mark as handled** when you have dealt with it. **Set up an exchange** on a shipped order starts an exchange instead. If the customer comes to your counter, use [Exchange at the till](/sell/point-of-sale/#exchange-items).

## Send a refund through your payment app

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/refund-still.webp" />
<img src="/media/refund.webp" alt="A refund amount and a note are entered, and the refund is created after a confirmation." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Creating a refund. The pictures use example data.</figcaption>
</figure>

Only the owner sees the refund forms.

1. Open the order and go to the **Refunds** card.
2. Check the **Refund amount**. It starts at what is still owed, if the items were changed.
3. Add an optional **Note**.
4. Leave **Email the buyer the claim link** ticked to send the buyer their link, or untick it.
5. Select **Refund through BTCPay**.

The buyer then enters their own address. You approve the payout in BTCPay. Refunds through BTCPay need a payment app that supports them. If yours does not, the card says so and the form is hidden.

### If a refund is interrupted

Sometimes the refund is counted but the answer from BTCPay is never recorded. The card then shows **Interrupted**. First look in BTCPay for a pull payment named "Refund" followed by the order id. If it exists, send its link to the buyer from BTCPay. If it does not exist, the owner can select **Release this amount**. That is only allowed after no answer for 10 minutes. Releasing the wrong amount can refund the buyer twice, so check first.

## Refund to store credit or a gift card

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/store-credit-still.webp" />
<img src="/media/store-credit.webp" alt="Store credit is turned on in Settings, and an order then offers a refund to store credit." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Turning store credit on. The pictures use example data.</figcaption>
</figure>

These options appear only when the feature is on. Both are off by default.

- **Refund to store credit** appears when store credit is on. The owner adds the amount to the customer's balance. It is not sent in bitcoin.
- **Refund to gift card** appears when gift cards are on and the card that paid for the order is still valid.

## Watch out for

- Cancelling a paid order does not refund it. Use the Refunds card, or refund in BTCPay with **Invoice → Issue refund**.
- A record is not a refund. Always send the money as a separate step.
- Gift cards an order bought can be refunded only after they are voided.
- Money paid from a balance is refunded from the order page.

See [Orders](/orders/orders/) for cancelling and changing orders, and [Customers](/orders/customers/) for store credit.

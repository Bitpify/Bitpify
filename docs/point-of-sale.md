# Point of sale

Sell at a counter, market stall or fair from a phone or tablet. The customer pays in Bitcoin by scanning a code, into the same wallet as your online store. There is no cash or card payment. Off by default.

## Turn it on

1. Connect a payment app in **Settings → Payments**, if you have not yet.
2. Open **Settings → Point of sale**, tick *Turn on Point of sale*, pick the country of your counter and save.
3. For each cashier, tick **Point of sale** in **Settings → Users and permissions**. A cashier with only that can sell and see today's counter sales. They can't open other orders, customers, products or settings, change a price, or give a discount without a code. If you turn on [exchanges](#exchange-items), they can also enter an order number to see and exchange its items.
4. Open **Point of sale** in the menu (`/admin/pos`) on the device at the counter.

## Make a sale

- Tap products, search, or scan. A scanner that works as a keyboard needs no setup: it types the SKU or barcode and presses Enter. For a product with variants, a variant's own SKU or barcode adds it straight away; otherwise you pick the variant. A product with [add-ons](selling.md#add-ons) asks for them before it goes into the sale.
- If the shop has stock locations, pick yours at the top. The device remembers it, and stock is taken from there only.
- Optional: a discount code, a tip (only when tips are on in *Settings → Checkout text*), an email for the receipt, and a note.
- **Charge** reserves the items and shows the code, the BTC amount, the amount in your currency and the time left. It does so at once, even when you approve online orders by hand.
- *Other ways to pay* shows the code of your payment app's own page for the invoice. If your app offers more ways to pay than on-chain Bitcoin, they are there.

## What the screen says

| Screen | What it means | What to do |
|---|---|---|
| Waiting for payment | Nothing has arrived | Let the customer scan |
| Part paid | Less than the total has arrived | The code now asks for the rest |
| Payment seen, not confirmed | **Not paid yet.** The payment is on the network and waits for the confirmations your shop requires | Leave it open and press *New sale* |
| Paid | Paid by your shop's own rules | Hand over the goods |
| Expired | Nobody paid in time | *Make a new code*, or cancel |
| Underpaid, Paid after the sale closed, Needs the owner | Money needs a decision | Keep the goods; the owner looks in *Orders → Payment issues* |
| Waiting for approval | Your payment app holds the invoice for you | Approve it in the app |

**Plan for confirmations.** The till uses the number set in *Settings → Payments*, for the whole shop. A Bitcoin block takes about ten minutes on average, sometimes much longer. With 0 confirmations the till says *Paid* as soon as the payment app accepts the payment, but an unconfirmed payment can still be reversed: decide what your goods are worth to you.

**Sales** lists every open sale and today's sales, from all devices. Open one to see its code again, or to see whether it has been confirmed.

If the connection drops while you charge, the button turns into *Check what happened*. Press it: the same sale is never made twice.

## Cancel

*Cancel sale* works while nothing has been paid. The items go back in stock and the invoice is voided in the payment app. If a payment arrives anyway, the order shows in *Orders → Payment issues* as *Paid after the order closed*. The till looks for such payments for a day after the sale closes.

A sale with any money on it can't be cancelled at the till. To take goods back later, [exchange](#exchange-items) them, or record a return on the order (*Orders*) and refund it there.

## Exchange items

The customer brings something back and takes something else, in one sale. Off by default: enter the days after a sale in **Settings → Point of sale → Exchanges**.

1. Press **Exchange**. Scan the code on the receipt, or type the order number from the receipt or the order email. The search field takes it too.
2. Say how many of which items come back, why, and whether they can be sold again.
3. Tap the new items as in any sale. What the customer paid for the old ones comes off the total.
4. **Charge** what is left. With nothing left to pay, the button says *Finish the exchange* and it is done at once, without a code.

- **Which orders:** counter sales and online orders that were handed over, shipped or picked up, for the days you set. They count from the handover or delivery. Staff who can open Orders have no limit. Not at the till: orders sold under reverse charge or on open payment terms, an order that is itself an exchange, downloads and gift cards.
- **What an item is worth:** what the customer paid for it, after discounts and with VAT, but without shipping, tip and [add-ons](selling.md#add-ons), as in every [exchange](selling.md#exchanges). The new items have today's prices and the discounts of any counter sale. An exchange has no tip.
- **The new items cost less:** the till shows what is left for the customer. It pays nothing out: the owner refunds it on the old order, in *Orders*.
- **Take only what is in front of you.** Bitpify can't see whether the items really came back. For a parcel that is still on its way, wait until the customer has it.
- **The returned items** count as received when the new sale is paid. They then go back in stock at the location of the sale, unless you unticked it. If the sale is cancelled or runs out, nothing changed: give the items back.
- **What a cashier sees:** the items of the order whose number they enter, and nothing about the buyer. The buyer of the old order gets the receipt by email if they gave an address then.

Code: `src/lib/posExchange.ts`, migration `0095`. Tests: `test/pos.test.ts` ("exchange:") and *Exchange at the counter* in `test/run.mjs`.

## What is sold there

Physical products and bundles that are in stock. Not sold at the counter, and refused with the reason: downloads and gift cards (they are delivered by email), pre-orders, items on backorder beyond what is in stock, and pay-what-you-want items. Products with a subscription option are sold once, at the normal price. The limit per item in *Settings → Order limits* applies, or the product's own maximum. [Minimums and case sizes](selling.md#quantity-rules) are for buyers and do not.

## Orders, VAT and customer data

- A counter sale is an ordinary order, marked *Point of sale*. When it is paid it becomes *Handed over*, with no shipping email.
- The goods change hands at the counter, so VAT uses the rate of the counter's country, never the customer's. A location with a country of its own uses that one.
- A walk-in customer has no name, email or address on the order, and does not appear under *Customers*. If an email is given, it is stored encrypted, used for the receipt, and erased with the order's other details after your retention period. Counter sales get no payment reminders and no review requests.
- A discount that works once per customer needs the customer's email.
- The receipt prints in the shop's default language and includes your *Contact information* policy, so put your business details there. Ask your accountant what a receipt must show where you sell, and whether the law there asks for a certified till: Bitpify is not one.

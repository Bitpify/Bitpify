# Point of sale

Sell at a counter, market stall or fair from a phone or tablet. The customer pays in Bitcoin by scanning a code, into the same wallet as your online store. There is no cash or card payment. Off by default.

## Turn it on

1. Connect a payment app in **Settings → Payments**, if you have not yet.
2. Open **Settings → Point of sale**, tick *Turn on Point of sale*, pick the country of your counter and save.
3. For each cashier, tick **Point of sale** in **Settings → Users and permissions**. A cashier with only that can sell and see today's counter sales. They can't open other orders, customers, products or settings, change a price, or give a discount without a code.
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

A sale with any money on it can't be cancelled at the till. To take goods back later, record a return on the order (*Orders*), refund it there, and ring up the replacement as a new sale.

## What is sold there

Physical products and bundles that are in stock. Not sold at the counter, and refused with the reason: downloads and gift cards (they are delivered by email), pre-orders, items on backorder beyond what is in stock, and pay-what-you-want items. Products with a subscription option are sold once, at the normal price. The limit per item in *Settings → Order limits* applies, or the product's own maximum. [Minimums and case sizes](selling.md#quantity-rules) are for buyers and do not.

## Orders, VAT and customer data

- A counter sale is an ordinary order, marked *Point of sale*. When it is paid it becomes *Handed over*, with no shipping email.
- The goods change hands at the counter, so VAT uses the rate of the counter's country, never the customer's. A location with a country of its own uses that one.
- A walk-in customer has no name, email or address on the order, and does not appear under *Customers*. If an email is given, it is stored encrypted, used for the receipt, and erased with the order's other details after your retention period. Counter sales get no payment reminders and no review requests.
- A discount that works once per customer needs the customer's email.
- The receipt prints in the shop's default language and includes your *Contact information* policy, so put your business details there. Ask your accountant what a receipt must show where you sell, and whether the law there asks for a certified till: Bitpify is not one.

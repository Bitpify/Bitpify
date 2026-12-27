---
title: Payments
description: Connect Bitpify Payments or BTCPay Server, set payment terms and handle payment problems.
---

Bitpify takes on-chain Bitcoin only. Your payment app creates the invoices, and buyers pay to your own wallet. Choose [BTCPay Server](https://btcpayserver.org/) or Bitpify Payments, made by the same project.

| | BTCPay Server | Bitpify Payments |
|---|---|---|
| Refunds from the admin | Yes, through BTCPay | No. Send them from your own wallet |
| Holding an invoice for your approval | No | Yes, if your Bitpify Payments store is set up that way |

[Bitpify Payments](https://github.com/Bitpify/Bitpify-Payments) is a release candidate for capped use and has not been audited by a human; it has a default cap of 0.01 BTC per invoice. Read its own status notice. Test either app with a small real payment before you rely on it.

## Connect the app


<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/payment-settings-still.webp" />
<img src="/media/payment-settings.webp" alt="The payment terms are reviewed and saved, a payment app is chosen and its fields are shown." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>The Payments page in Settings. The pictures use example data.</figcaption>
</figure>
Only the owner can do this.

1. In your payment app, create an API key for this store only, with permission to view, create and modify invoices.
2. Add a webhook for all invoice events that points to `https://shop.example.com/api/cms/btcpay/webhook`. The exact address is shown as **Webhook URL** in the admin.
3. In Bitpify, open **Settings → Payments**.
4. Choose the app. Enter **Server address**, **Store ID**, **API key** and **Webhook secret**.
5. Enter your password, then choose **Test only** or **Test and save**.

The server must have a public `https://` host name on the standard port. Keys are stored encrypted and never shown again, and every owner is emailed about a change, if email is set up.

Moving an existing connection to another server, store or app also needs a code from your authenticator app. Check unpaid invoices first: their status will no longer update in Bitpify.

With Bitpify Payments, also add your shop's address under **Settings → Return addresses** in Bitpify Payments, so buyers come back after paying. With BTCPay Server, turn Lightning off. Keep the server updated: the test warns about versions older than 2.4.2.

## Payment terms

Set these under **Payment terms**, then choose **Save payment terms**. Defaults may differ if your `store.config.ts` differs.

| Field | Default | Range |
|---|---|---|
| Confirmations before shipping | 2 | BTCPay Server: 0, 1, 2 or 6. Bitpify Payments, once chosen under **Payment app** below: 1 to 6, the same number as in its dashboard |
| Invoice window (hours) | 6 | 1–168 |
| Create the invoice at checkout | On | On or off |
| When an unpaid invoice expires | Give the stock back | Or keep it and flag the order |
| Grace period (minutes) | 60 | 0–1440 |
| Reminder after (hours) | 3 | 0 (off) or less than the window |
| Return overpayments from | 5.00 | An amount in your currency. Your Pay with Bitcoin page names it |

With **Create the invoice at checkout** off, you approve each order in **Orders**, or choose **Decline order**.

## How an order gets paid

- **Invoice sent:** waiting for the buyer.
- **Confirming:** the payment is seen but needs more confirmations. Do not ship yet.
- **Paid:** confirmed. You can ship.

If the app cannot create an invoice at checkout, the order stays reserved. Bitpify tries up to five times in total and then you send the invoice by hand. When you approve orders by hand, nothing is retried: open the order and approve it again. The shop also re-checks open invoices in case a webhook is missed.

## Payment issues


<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/payment-issues-still.webp" />
<img src="/media/payment-issues.webp" alt="The list of payment issues is opened, and one issue shows what happened and what can be done." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Dealing with a payment that needs a decision. The pictures use example data.</figcaption>
</figure>
**Orders → Payment issues** lists underpaid, overpaid, late, double and unrecognised payments. The owner can **Accept and mark paid** an underpayment or create a refund. Staff with access to orders can **Mark as resolved**.

Overpayments are not sent back automatically. Your shop's Pay with Bitcoin page tells buyers you will get in touch to return overpayments from the amount you set, so do that yourself. A late payment does not mark a closed order as paid.

## Refunds

With BTCPay, the owner uses **Refund through BTCPay** on the order. The buyer enters an address on a claim link, and you approve the payout in BTCPay. See [Returns and refunds](/orders/returns-and-refunds/).

:::caution
**Mark as paid** skips the payment check. Use it only when you have seen the money arrive.
:::

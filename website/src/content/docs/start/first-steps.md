---
title: First steps
description: Set up a new shop in the admin, from sign-in to your first test order.
---

Start here once you have created the owner account. You find the admin at `/admin` on your shop's address. Work through the list in order.

## 1. Secure your sign-in

1. Open **Settings → Users and permissions**.
2. Under **Your passkeys**, choose **Add a passkey**. Or choose **Set up an authenticator app** and save the recovery codes.
3. Set up the authenticator app even if you use a passkey. You need it to move payments to another server or store later.

See [Staff and sign-in](/admin/staff-and-sign-in/).

## 2. Set up email

1. Open **Settings → Notifications**.
2. Under **Integration keys**, paste your Resend API key and choose **Save keys**.
3. Under **Email sender**, enter an address such as `Example Mint <shop@example.com>` and choose **Save sender**. Its domain must be verified in Resend.

Without email, the shop cannot send invoices, confirmations or password resets. Home shows "Email is not set up" until you finish.

## 3. Enter your store details

Open **Settings → Store details**. Set the **Store name**, **Contact email**, **Search engine description** and **Time zone**. Replace any placeholder email address.

## 4. Connect payments

1. Open **Settings → Payments**.
2. Connect Bitpify Payments or BTCPay Server and choose **Test and save**.
3. Read the **Payment terms**, adjust them, tick **I have reviewed these terms** and choose **Save payment terms**.

Until a payment app is connected, checkout is closed. See [Payments](/orders/payments/).

## 5. Shipping and taxes

1. Open **Settings → Shipping and delivery** and add your zones and rates. With no zones, checkout accepts every country and you quote shipping by hand on each invoice.
2. Open **Settings → Taxes and duties** if you charge VAT.

See [Shipping](/orders/shipping/).

## 6. Add products

1. Open **Products** and add your products and photos. Edit or remove any example products.
2. Open **Inventory** and set the quantities.

See [Products](/sell/products/) and [Inventory](/sell/inventory/).

## 7. Make it yours

- Open **Online store** to set your logo, colors, menus and home page. See [Themes](/store/themes/).
- Open **Settings → Policies** and write your refund, privacy, terms, shipping and contact pages. See [Pages and content](/store/pages-and-content/).
- To hide the shop while you build it, use password protection under **Online store → Preferences**.

## 8. Place a test order

1. Buy a low-priced product from your own shop.
2. Pay the invoice with a small real amount.
3. In **Orders**, check that the order turns **Paid** after the confirmations you chose.
4. Check that the emails arrived.

## Watch out

- Keep your keys backed up offline. The admin cannot recover them.
- The shop's currency is set in `store.config.ts`, not in the admin. Do not change it once you have orders.
- Bitpify has not had an independent security audit. Start small.

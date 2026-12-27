---
title: First steps
description: Set up a new shop in the admin, from sign-in to your first test order.
---

Start here once you have created the owner account. You find the admin at `/admin` on your shop's address. Work through the list in order.

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/admin-tour-still.webp" />
<img src="/media/admin-tour.webp" alt="The menu is opened page by page: Home, Orders, Products, Online store and Settings." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A quick tour of the admin. The pictures use example data.</figcaption>
</figure>

## 1. Secure your sign-in

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/two-step-still.webp" />
<img src="/media/two-step.webp" alt="The authenticator setup page shows a code to scan, then the six digits and the password are asked for." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Setting up an authenticator app. The code belongs to a throwaway shop. The pictures use example data.</figcaption>
</figure>

1. Open **Settings → Users and permissions**.
2. Under **Your passkeys**, choose **Add a passkey**. Or choose **Set up an authenticator app** and save the recovery codes.
3. Set up the authenticator app even if you use a passkey. You need it to move payments to another server or store later.

See [Staff and sign-in](/admin/staff-and-sign-in/).

## 2. Set up email

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/email-setup-still.webp" />
<img src="/media/email-setup.webp" alt="A Resend API key is pasted under Integration keys, then a sender address is typed in." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Setting up email. The pictures use example data.</figcaption>
</figure>

1. Open **Settings → Notifications**.
2. Under **Integration keys**, paste your Resend API key and choose **Save keys**.
3. Under **Email sender**, enter an address such as `Example Mint <shop@example.com>` and choose **Save sender**. Its domain must be verified in Resend.

Without email, the shop cannot send invoices, confirmations or password resets. Home shows "Email is not set up" until you finish.

## 3. Enter your store details

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/store-details-still.webp" />
<img src="/media/store-details.webp" alt="The contact email, the description and the time zone are filled in and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Filling in the store details. The pictures use example data.</figcaption>
</figure>

Open **Settings → Store details**. Set the **Store name**, **Contact email**, **Search engine description** and **Time zone**. Replace any placeholder email address.

## 4. Connect payments

1. Open **Settings → Payments**.
2. Connect Bitpify Payments or BTCPay Server and choose **Test and save**.
3. Read the **Payment terms**, adjust them, tick **I have reviewed these terms** and choose **Save payment terms**.

Until a payment app is connected, checkout is closed. See [Payments](/orders/payments/).

## 5. Shipping and taxes

1. Open **Settings → Shipping and delivery** and add your zones and rates. With no zones, checkout accepts every country and you quote shipping by hand on each invoice.
2. Open **Settings → Taxes and duties** if you charge VAT.

See [Shipping](/orders/shipping/) and [VAT and taxes](/orders/taxes/).

## 6. Add products

1. Open **Products** and add your products and photos. Edit or remove any example products.
2. Open **Products**, then **Inventory**, and set the quantities.

See [Products](/sell/products/) and [Inventory](/sell/inventory/). To bring products from an old shop, see [Move from another shop](/start/move-from-another-shop/).

## 7. Make it yours

- Open **Online store** to set your logo, colors, menus and home page. See [Themes](/store/themes/).
- Open **Settings → Policies** and write your refund, privacy, terms, shipping and contact pages. See [Pages and content](/store/pages-and-content/).
- To hide the shop while you build it, use password protection under **Online store → Preferences**.

## 8. Place a test order

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/buyer-order-still.webp" />
<img src="/media/buyer-order.webp" alt="A buyer picks a product, fills in checkout, accepts the terms, sends the order and sees its status page." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>An order from the buyer's side. The pictures use example data.</figcaption>
</figure>

1. Buy a low-priced product from your own shop.
2. Pay the invoice with a small real amount.
3. In **Orders**, check that the order turns **Paid** after the confirmations you chose.
4. Check that the emails arrived.

## Watch out

- Keep your keys backed up offline. The admin cannot recover them.
- The shop's currency is set in `store.config.ts`, not in the admin. Do not change it once you have orders.
- Bitpify has not had an independent security audit. Start small.

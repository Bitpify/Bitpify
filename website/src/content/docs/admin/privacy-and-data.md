---
title: Privacy and data
description: See what customer data Bitpify keeps, when it erases it and how to handle requests.
---

Bitpify encrypts buyer details before storing them and erases them on a schedule. You still need your own privacy policy and must meet the law where you sell.

## What is encrypted

Names, email addresses, street addresses, city, postal code, phone numbers, order notes and answers to your own checkout questions are sealed in the database. So are locker IDs and pickup codes.

Country, amounts, products, dates, statuses and tracking numbers stay readable.

Your Worker holds the key that opens sealed data, so anyone who controls your Cloudflare account must be trusted.

## When order data is erased

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/privacy-settings-still.webp" />
<img src="/media/privacy-settings.webp" alt="The number of days to keep buyer details after delivery is changed and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Choosing how long details are kept. The pictures use example data.</figcaption>
</figure>

An hourly job removes the buyer's details, including a company name and VAT number. These are the defaults. Change most of them in **Settings → Privacy & data**, under **How long to keep buyer details**:

| Situation | Erased |
|---|---|
| Delivered | 30 days after delivery |
| On [payment terms](/sell/business-customers/#let-a-company-pay-later) and not paid | Kept until it is paid, then as for other orders |
| Shipped, no delivery recorded | 60 days after shipping |
| Closed unpaid: cancelled, expired or never invoiced | Address and phone about an hour later, name and email 30 days after that |
| Invoice expired unpaid and left alone | The order closes after 7 days, then as above |
| Order request never invoiced | The request expires after 48 hours, then as above |
| A checkout an [AI assistant](/developers/ai-agents/#preparing-an-order) prepared | When the order is sent from its link (the order then follows this table), at the latest a day after its last change |

The order number, date, items, amounts and country remain as a sales record. The job works in batches, so a large backlog takes several hours. A paid order that is never shipped keeps its details.

If your invoices or accounting need names and addresses, save what you must before they are erased.

Other data: saved checkouts go after 30 days. Unconfirmed accounts and newsletter sign-ups go after 7 days, once email is set up. Active and paused subscriptions keep their delivery address until cancelled.

## Change the order-request expiry

1. Open **Settings → Privacy & data**.
2. Set **Expire order requests not invoiced within (hours)**, from 0 to 720.
3. Choose **Save**.

`0` turns it off. Requests then hold stock and data until you cancel them.

## Handle a customer's request

Signed-in customers can do this in their account:

- **Download (JSON)** gives them their account details, addresses, orders and newsletter status.
- **Delete my account** removes their login and saved addresses, cancels subscriptions and gives up store credit. Delivered, cancelled and expired orders lose the buyer's details at once; orders still on their way keep them until delivery.

For an order, the owner can open it and choose **Erase shipping details (privacy)**. This appears for delivered, cancelled and expired orders and cannot be undone. The owner can also use **Delete account** on the customer's page. That does not erase any order's details; they follow the schedule above, or erase them on the order.

## Access and activity logs

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/data-log-still.webp" />
<img src="/media/data-log.webp" alt="The data access log and the activity log are opened." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>The two logs. The pictures use example data.</figcaption>
</figure>

The **Data access log** under **Settings → Privacy & data** records staff views, edits, exports and erasures of customer data. It also records sign-ins, and each buyer a program reads through the [admin API](/developers/admin-api/#reading-a-buyer). The **Activity log** lists changes such as products, discounts, shipping and the theme, and only the owner sees it. Both are kept for 12 months.

## Services that may receive data

- **Payment app:** order ID, amount and item names, not the buyer's details.
- **Resend:** the emails you send, with their addresses and content.
- **Cloudflare:** hosts the shop and runs the bot check.
- **Webhooks:** no names or addresses. The buyer's email is sent only if you tick it.
- **Carriers:** tracking numbers, if you set up live tracking. If you make labels, also the buyer's name, address and phone number, and an email address with some carriers. If you use live prices, FedEx, UPS and DHL Express get the country, city and postal code before the order is placed.
  Label files that the shop keeps are encrypted and deleted after 30 days at most.
- **VIES, the EU's VAT service:** the VAT number of a business buyer, and your own, if you offer **Buying for a business**.

## Watch out

- Erased data can still be recovered from Cloudflare's database Time Travel until that window passes.
- Your own exports, backups, emails and payment app records are not erased by Bitpify.
- Give **Export customer data** only to people who need it.
- Never put customer data in a public issue or a chat.

See [Staff and sign-in](/admin/staff-and-sign-in/) to limit who can see data.

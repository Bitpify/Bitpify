---
title: Customers
description: How the Bitpify admin groups buyers and accounts by email, and how to find, import, segment, edit and delete customers.
---

A customer is an email address. Everyone who placed an order, has an account or signed up for the newsletter appears once under **Customers**. Names and emails are stored sealed. You search by exact email, and the address opens only when a page shows it.

## Find a customer

1. Open **Customers** in the admin.
2. Pick a tab: **All**, **Paid buyers**, **Repeat buyers**, **With account** or **Subscribers**.
3. Or type an exact email address in the search box.

Each row shows the newsletter status, whether there is an account, the number of paid orders and the amount spent.

## Open a customer

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/customer-open-still.webp" />
<img src="/media/customer-open.webp" alt="A customer is opened from the list, and a note and a tag are saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A customer's page. The pictures use example data.</figcaption>
</figure>

The customer page shows the amount spent, the paid orders, the average order and the order list. From there you can:

- Save a private **Note** and **Tags**. The customer never sees them.
- **Create order** for this customer.
- **Send password reset** for their account.
- **Sign out everywhere** to end all their sessions.
- **Send opt-in email** for a newsletter sign-up, or **Unsubscribe** them.
- Add or remove store credit, if store credit is on. Only the owner can add it.
- **Delete account**. Their login, saved addresses, sessions and reviews are removed. Their orders stay, with their shipping details, until you erase them or the retention period ends.

## Companies

**Companies**, under **Customers**, is for business customers with several buyers. See [Business customers](/sell/business-customers/).

## Import customers from a CSV file

This import takes this shop's own file format. For a file from another shop, use [Move from another shop](/start/move-from-another-shop/#2-customers).

1. Select **Import** on the Customers page.
2. Download the template if you want one.
3. Upload a UTF-8 CSV file of up to the size and row limits shown on the page. Only the `email` column is required.
4. Check the preview. If there are errors, nothing is saved. Fix the file and upload it again.
5. Select **Create N accounts**, where N is the number of new accounts shown.

Imported people get an account with no password. They set one with **Forgot password** on the sign-in page, which also confirms their email. The import does not subscribe anyone to the newsletter and sends no email. People who already have an account are skipped.

Import only people whose data you are allowed to hold. The import is written to the access log.

## Segments

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/customer-segment-still.webp" />
<img src="/media/customer-segment.webp" alt="A segment of people who bought in the last 90 days is made, and its members are listed." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Making a segment. The pictures use example data.</figcaption>
</figure>

**Segments** are saved groups, for example "repeat buyers in the last 90 days". A person must match every filter you fill in. Orders and spending count only paid and shipped orders. You can send an email campaign to a segment. See [Marketing](/store/marketing/).

## Watch out for

- A draft campaign that uses a segment blocks its deletion. Change or delete the draft first.
- Exports and list views are written to the access log.
- Store credit needs a verified email. It is off by default.

For who may see customer data, see [Staff and sign-in](/admin/staff-and-sign-in/) and [Privacy and data](/admin/privacy-and-data/).

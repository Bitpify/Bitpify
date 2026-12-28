---
title: Business customers
description: How to add a company, invite the people who buy for it, share addresses and orders, give it its own products and prices, and let it pay later.
---

A company account is for a business customer with more than one buyer. Each person signs in with their own email and password. Their orders are made out to the company, and its managers see all of them.

You don't need a company account to sell to a business once. Turn on **Buying for a business** under **Settings**, **Taxes** instead, and any buyer can enter a company name and VAT number at checkout. See [VAT and taxes](/orders/taxes/).

## Add a company

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/company-add-still.webp" />
<img src="/media/company-add.webp" alt="A company is added by its name, and a manager is invited by email." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Adding a company and its first buyer. The pictures use example data.</figcaption>
</figure>

1. Go to **Customers**, then **Companies**, and choose **Add company**.
2. Enter the **Name** as it should be on orders and invoices, and the **VAT number** if there is one.
3. Save. The company's page opens.
4. Under **People**, enter an email, choose a **Role** and send the invitation. Make the first person a **Manager**.
5. Under **Delivery addresses**, add the places you deliver to. The company's managers can do this too.

## What the people see

The invited person gets an email. They sign in, or create an account with that same address, and accept the invitation in their account. It is open for 30 days. Until they accept, nothing changes for them.

| | Buyer | Manager |
|---|---|---|
| Orders for the company | Yes | Yes |
| Picks a company address at checkout | Yes | Yes |
| Sees their own orders | Yes | Yes |
| Sees all orders of the company | No | Yes |
| Invites and removes people, changes addresses | No | Yes |

While they are signed in, all their orders are for the company. The checkout says so. To buy something for themselves, they sign out.

## Give a company its own products and prices

A **catalog** decides what the buyers of a company see and pay. Several companies can use the same one.

1. Go to **Discounts**, then **Catalogs**, and choose **Create catalog**.
2. Enter a **Title**. Only you see it.
3. Choose the **Products**: all, specific collections or specific products. Its buyers see only these.
4. Enter a **Percentage off the normal prices**, or leave it empty.
5. Optionally enter a **Minimum order**. Checkout refuses smaller ones.
6. Save. A table of all its items opens below. There you can give an item its own price, and a product its own minimum, case size and maximum. Save the table with **Save prices and quantities**.
7. Open the company and pick the catalog under **Catalog**. Save.

Discount codes and other discounts do not lower a catalog's prices, unless you tick the box that allows them. For a lower price from a larger quantity, make a [price rule](/sell/bundles-and-price-breaks/#price-rules) and choose the catalog under **Who gets it**.

### Products only for companies

On a product, set **Who can see it** to **Only companies with it in their catalog**. Everyone else gets "page not found", and it is left out of search, the sitemap and the product feed.

## Let a company pay later

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/company-terms-still.webp" />
<img src="/media/company-terms.webp" alt="Thirty days to pay and a limit are entered on the company page and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Giving a company payment terms. The pictures use example data.</figcaption>
</figure>

By default a company pays at checkout, like everyone. With payment terms its orders ship first, and it pays by a due date. Only the owner can set them.

1. Open the company and find **Payment terms**.
2. Enter the **Days to pay**, for example 30.
3. Under **May owe at most**, enter the largest amount of unpaid orders you accept. Leave it empty for no limit.
4. Keep **While an order is overdue, new ones are paid at checkout** ticked if you want that.
5. Choose **Save terms**.
6. Optionally enter an **Email for invoices** under **Company**. Emails about these orders then also go to that address.

At checkout its buyers now choose between a due date and paying now. They can also enter their own order number, which you see on the order and on the printed invoice.

### What happens with such an order

- It shows **Payment due** and is ready to ship like a paid order. If you approve orders by hand, you accept it first on the order page.
- The buyer pays with **Pay now** on their order page. The amount is fixed in your currency; the Bitcoin amount is worked out when they pay.
- They get a reminder three days before the date, and again when it has passed, a week later and a month later. You are told when it is overdue.
- Under **Orders**, the tabs **Payment due** and **Overdue** list what is open. The company's page says how much it owes.

On the order page, under **Payment**, you can send a reminder. The owner can also change the due date, take something off, for example when goods came back, or choose **Mark as paid** if the money arrived another way.

You can also put an order you created for a company on payment terms: open it and use **Let the company pay later**. Staff can do this within the days and limit of the company; only the owner can go further.

:::caution[VAT]
These orders count as sales on the day they are paid. In many countries VAT is due earlier, when you deliver or invoice. The [tax report](/orders/taxes/) lists them apart, with their VAT. Ask your accountant.
:::

## Create an order for a company

Open the company and choose **Create order**. The order is made out to the company, with its default address filled in. Enter the email of the person who asked for it, so that they find it in their account.

## Remove a person or a company

Choose **Remove** next to a person. They keep their account and the orders they placed, and no longer see the company.

**Delete company** turns its people into ordinary customers. Orders already placed keep the company's name.

## Watch out for

- A person can belong to one company at a time.
- A change of name or VAT number applies to new orders only.
- Managers see who placed an order and where it goes. The invitation tells people this before they accept.
- Staff need the **Customers** permission to see companies, and **Discounts** to change catalogs or pick one for a company.
- Buyers with a catalog can't start a subscription.
- Downloads, gift cards and subscriptions are always paid at checkout. So is an order that uses store credit or a gift card.
- Payment terms are credit you give. Bitpify reminds, but does not collect, charge interest or check whether a company can pay.
- A company that still owes something can't be deleted.
- If you change a product's price from your currency to BTC, or back, its own price in a catalog no longer counts. The catalog page shows which ones.

Next, see [minimums and case sizes](/sell/products/#minimums-and-case-sizes) and [price rules](/sell/bundles-and-price-breaks/#price-rules) for wholesale prices.

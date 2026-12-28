---
title: Import duties
description: How to collect import duties and taxes at checkout for a country, or tell buyers that they pay on delivery.
---

Many countries charge duties and taxes on parcels from abroad. For each country, you choose: collect them at checkout, or let the buyer pay the carrier on delivery.

Only the owner can change this. A country you don't add works as before, and checkout says nothing.

:::caution
Bitpify works out the amount from the percentages you enter. It doesn't know customs rules. Look the rates up in the country's customs tariff, or ask your carrier. If customs asks for more than you collected, you pay the difference.
:::

## Add a country

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/duty-add-still.webp" />
<img src="/media/duty-add.webp" alt="The United Kingdom is added with a duty and an import tax to collect, and checkout then shows a line for import duties and taxes." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Collecting import duties at checkout. The pictures use example data.</figcaption>
</figure>

1. Go to **Settings**, then **Taxes and duties**. Under **Import duties**, choose **Add country**.
2. Pick the country.
3. Choose who pays:
   - **Collect them at checkout.** The buyer sees a line **Import duties and taxes** and pays it with the order.
   - **The buyer pays on delivery.** Checkout and the order page say that they are not included.
4. If you collect them, enter the rates.
5. Save. The page then shows an example, so you can check the result.

## The rates

| Field | What it means |
|---|---|
| **Duty (%)** | A percentage of the goods, after discounts and without your VAT. |
| **Duty is also due on the shipping price** | Tick it if the country counts shipping for duty. |
| **Import tax (%)** | Such as import VAT. A percentage of goods, shipping and duty together. |
| **Only when the goods are above** | No duty, or no import tax, up to this amount. It is in your store currency. |
| **Goods with a duty of their own** | One HS code and percentage per line, such as `7114 2.5`. A shorter code covers all that begin with it. |

Enter a product's HS code on its page, under **Customs**. Downloads and gift cards have no duties.

## Send the parcel

When you collected the duties, the carrier must bill them to you. On the label page, **Import duties and taxes** is then set to **You pay** (DDP). If you buy labels elsewhere, choose the same there. Otherwise the buyer is asked to pay a second time.

## If something changes

- **You change the items or the shipping.** The amount is worked out again, at the rates the order was placed with.
- **The delivery country changes.** Before the invoice, the order gets the new country's duties. After it, they stay as they are.
- **You refund an order.** A full refund includes them. For one returned item, add them to the suggested amount yourself if you get them back.
- **You change the rates.** Only new orders use them.

Import duties are not part of your VAT. The VAT report leaves them out, and the sales report shows them in a column of their own.

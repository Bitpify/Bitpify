---
title: Reports
description: How to see sales by product, country, discount and channel, compare periods, build your own report, export CSV files and get them by email.
---

Reports show what you sold, to whom and where, for any dates. They need the **Analytics** permission.

## Open a report

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/reports-still.webp" />
<img src="/media/reports.webp" alt="From Analytics the reports are opened, By product and By country are shown, the period is changed and Export CSV is pointed out." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Switching reports and changing the period. The pictures use example data.</figcaption>
</figure>

1. Open **Analytics** and choose **Reports**.
2. Pick a report from the tabs.
3. Pick a **Period** and choose **Show**. For your own dates, pick **Custom** and fill in **From** and **To**.
4. Select a column heading to sort by it.
5. Choose **Export CSV** to get every row in a file.

Each figure is compared with the period of the same length before it.

## What each report shows

| Report | Use it to see |
|---|---|
| **Sales over time** | Orders, goods, shipping, tips, VAT and refunds by day, week or month |
| **By product**, **By variant** | What sells best, and the profit if you filled in **Cost per item** |
| **By country** | Where your buyers are |
| **By discount** | What each code or automatic discount brought in and cost |
| **By sales channel** | Online store, orders made in the admin, [point of sale](/sell/point-of-sale/), [your own shop front](/developers/storefront-api/), and orders an [AI assistant](/developers/ai-agents/#preparing-an-order) prepared |
| **New and returning** | How many buyers came back |
| **Stock** | What you hold, what it is worth and how many days it will last |

Only staff with **Cost per item** see the profit.

## Build your own report

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/report-build-still.webp" />
<img src="/media/report-build.webp" alt="A report is named, grouped by country, two more figures are ticked, and it is previewed and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Sales by country, with shipping and the average order. The pictures use example data.</figcaption>
</figure>

When the tabs don't answer your question, put a report together yourself.

1. In **Reports**, open the **Your reports** tab.
2. Pick an example, or choose **Create report**.
3. Under **What to count**, choose **Orders** or **Items sold**.
4. Under **One row for each**, choose how to split it, such as **Country**. Add a second one under **Then split by** if you like.
5. Tick the **Figures** you want.
6. To look at some orders only, open **Only some orders or items** and pick them.
7. Choose **Preview**. Change what you like, then give it a name and choose **Create report**.

Everyone with the **Analytics** permission can open it. On the report you can pick another period, sort by any column, export it, or duplicate it.

As the owner you can also get it by email: under **Send it by email**, choose **Every week** or **Every month**, then **Save**.

:::note
An order with two tags counts under both, and so does a product in two collections. The rows can then add up to more than the total. The total is right.
:::

## Get a summary by email

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/reports-email-still.webp" />
<img src="/media/reports-email.webp" alt="At the bottom of Reports, Every week is picked and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Turning the weekly summary on. The pictures use example data.</figcaption>
</figure>

1. As the owner, scroll to **Report by email** at the bottom of **Reports**.
2. Choose **Every week** or **Every month**, then **Save**.

It goes to the owner accounts, with sales, orders, refunds and the top products. The first one arrives within about 10 minutes, if [email is set up](/start/first-steps/#2-set-up-email).

## How sales are counted

- An order counts on the day it was paid, in your shop's time zone.
- Shipping and tips are included. VAT added on top of prices is not.
- Refunds are shown apart and are not taken off.
- A gift card counts when it is spent, not when it is sold.
- Product figures are price times quantity, before discounts. They don't add up to the sales total.
- Profit uses what each item cost on the day of the sale. Sales made before your shop had this feature, and items that had no cost then, use today's cost.

For visitors and conversion, see [Marketing](/store/marketing/#see-how-the-shop-is-doing). For VAT, use the [tax report](/orders/taxes/#read-the-tax-report).

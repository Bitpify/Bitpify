# Reports you build yourself

*Analytics → Reports → Your reports.* The ready-made reports answer the usual questions. Here you put your own together: what to count, how to split it, and which orders or items to look at.

## What a report has

| Part | Choices |
|---|---|
| **What to count** | *Orders* (each paid order once) or *Items sold* (each line of those orders, without gift cards) |
| **One row for each**, **Then split by** | Day, week, month, quarter, year, day of the week, hour, country, sales channel, market, language, delivery method, first or repeat order, company account, with or without a discount, order tag. For items also product, variant, SKU, product type, vendor, product tag, collection |
| **Figures**, up to 10 | Orders, buyers, units, units per order. For orders: sales, goods, shipping, tips, import duties, discounts, VAT inside and on top, refunds, sales less refunds, average order. For items: line sales, average price, cost, profit, margin |
| **Only some orders or items** | *is one of* or *is none of* for 15 of the things above, and the order total at least or at most |
| **Order of the rows** | Any column, only the first rows, and the period before next to the main figure |

*Preview* shows the report without saving it. A saved report is open to everyone with the *Analytics* permission. There can be 100.

## How it counts

- The figures are those of the ready-made reports: paid orders, by payment date, in the shop's time zone. *Sales* is the figure of the Analytics page.
- **Refunds of these orders** are all refunds made for the orders in the report, also later ones. The *Sales over time* report counts refunds by the day they were made instead.
- **First or repeat:** an order is a repeat when the same email address paid for an order before it. Counter sales without an email, and orders whose email was erased, are under *No email on record*.
- **Tags and collections:** an order or item with two of them counts under each, so rows can add up to more than the total. The total counts everything once.
- **Product type, vendor, tags and collections** are those of today, not of the day of the sale.
- **Cost** is what an item cost on the day of the sale. Sales from before that was kept, and items without a cost then, use today's cost. A dash means that an item in the row has no cost.
- With orders counted, a product filter keeps the orders that hold such an item, and counts them whole.
- A row can't be compared with the period before when the rows are days, weeks, months, quarters or years. The totals always are.
- The page shows 200 rows, a CSV file up to 10,000.

## Who sees what

- No report has a name, email or address. A narrow one can still show a single order: its amount, hour, country, delivery method and tags. Give *Analytics* only to people who may see that.
- Staff with *Analytics* create, change and delete reports. Changes are in the activity log.
- *Cost*, *profit* and *margin* are left out for staff without *Cost per item*, also in the CSV. If they change a report that has them, they stay in it for the others.
- Only the owner has a report emailed: every week or month, to the owner accounts, for the last full week or month. The email has the totals and the first 20 rows, and no buyer details.

## For programs

A definition is JSON in `custom_reports.spec`. `src/core/reportSpec.ts` lists every name it can hold and drops anything else; `src/lib/reportBuilder.ts` has the SQL.

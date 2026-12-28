# Import duties and taxes

How duties are worked out and collected. The help page for shop owners is [Import duties](https://docs.bitpify.com/orders/import-duties/).

*Settings → Taxes and duties → Import duties* (owner) has one rule per delivery country. A country without a rule works as before: checkout says nothing. Code: `src/core/duties.ts`, `src/routes/admin/duties.tsx`. Migration `0089`.

Bitpify knows no customs law. Every percentage and threshold is typed by the owner. What customs asks for can differ, and with duties collected at checkout the shop pays the difference.

## Two ways, per country

- **Collect them at checkout:** a line of its own, *Import duties and taxes*, on checkout, the order, its emails and the printed invoice. The shop pays them to the carrier, so the parcel goes as *You pay* (DDP). The label page picks that for such an order.
- **The buyer pays on delivery:** checkout, the order page, the emails and the invoice say that duties and taxes are not included. The rates are not used.

## How they are worked out

1. **Value of the goods:** what the buyer pays for them, after discounts, with add-ons, without the shop's own VAT. Downloads and gift cards cross no border and count for nothing.
2. **Duty:** a percentage of that value, per line. A product whose HS code begins with one you listed has that rate; the longest match counts. With *Duty is also due on the shipping price*, shipping is charged at the average rate of the goods.
3. **Import tax**, such as import VAT: a percentage of goods, shipping and duty together.
4. **Thresholds:** duty and import tax each apply only when the goods are worth *more than* their amount. A threshold is in the store currency.

An order the buyer collects has none.

## On the order

- `duty_cents` is part of the order's `total_cents`, like a tip. It is no part of the shop's VAT, and the VAT report leaves it out. The sales report has a column for it.
- **The rates are kept with the order.** Changing its items, or the shipping on its invoice, works the amount out again at those rates, never at today's.
- **Another delivery country:** before the invoice, the order gets that country's duties. After it, they stay, and the timeline says so.
- **Checkout shows what is ordered.** The page sends the amount it showed; another one is refused with `409 duty_changed`, and the buyer sees the new total first.
- **Orders you create** and **subscription renewals** have them too. A counter sale and the replacement of an exchange have none.
- **Refunds:** a full refund gives them back like the rest of the total. For a returned item, the suggested amount leaves them out: whether customs gives them back depends on the country.
- **In a [market](markets.md)** the buyer reads them in their currency.

## For programs

- `POST /api/cms/discounts/preview` returns `duty` with `mode` (`collect` or `notice`) and `cents`. A checkout of your own sends `duty`, the cents it showed, with `POST /api/cms/orders`.
- [Admin API](api.md) orders and order webhooks have `duty_cents` when there are any. It is the last column of the orders CSV.

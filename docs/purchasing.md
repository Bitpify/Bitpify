# Buying stock

Suppliers, purchase orders and what arrived, and what each item costs you. *Products → Purchase orders*. It needs the permissions *Products and stock* and *Cost per item*. Code: `src/core/purchasing.ts` (arithmetic), `src/lib/purchases.ts` (database), `src/routes/admin/purchases.tsx`; migrations `0091` and `0092`. Tests: `test/purchases.test.ts` and *Purchase orders* in `test/run.mjs`.

## A purchase order

1. **Draft.** Pick a supplier, then the items: products and variants you keep stock of. An item you bought there before starts with the quantity, price and item number of last time. *Add items low on stock* takes everything at or below your low-stock number.
2. **Ordered.** Print it, download it as CSV, or email it to the supplier. *Inventory* then shows its units as *Incoming*. They are not for sale yet.
3. **Received,** at once or in parts. Enter what arrived. More than you ordered is fine. The order closes itself when nothing is missing.
4. **Closed** by hand when the rest isn't coming, or **cancelled** when nothing came. Both can be opened again.

Bundles, downloads and gift cards can't be ordered: a bundle's stock is that of its items.

Receiving is one transaction. The units join the stock (at the location you pick, if you have [several](selling.md#stock-in-several-locations)), waiting [backorders](selling.md#backorders) get theirs first, and the costs are worked out. A form that is sent twice counts once.

**A wrong count is corrected by hand:** the stock in *Inventory* and the cost on the product. Received goods can't be undone in one step.

## What an item costs

- **Per product, and per variant** where one differs. A variant without a cost of its own has the product's.
- **What a purchased unit cost** is its price at the order's exchange rate, plus a share of *Freight and fees* and of *Customs and other costs*. The shares go by value, over all units ordered. Enter both before you receive the goods. A cost, price, quantity or exchange rate that you change later counts only for goods that come after it.
- **When goods arrive, the cost becomes the average** of the units you hold and those that came: 10 at €10.00 and 10 at €20.00 make €15.00. Units held are those at every location, and those set aside for orders that are not paid yet.
- **No price on the line:** the units join the stock and the cost stays as it is.
- **Exchange rate:** it starts at the European Central Bank's daily rate. Enter what your payment really cost. A currency without a daily rate needs yours before the order can be placed.
- **VAT you get back** is no cost: leave it out.

## Profit in the reports

Each sale keeps what its items cost on the day it was paid (`order_lines.cost_cents`), so a dearer purchase later does not change the profit of earlier sales. A bundle without a cost of its own costs what is in it. Sales from before migration `0091`, and items that had no cost then, use today's cost. *Stock value* in the reports uses the cost as it is now.

## In files

In the product CSV, `cost_per_item` is the product's cost and `variant_cost` a variant's own. Both are empty for staff without *Cost per item*, who can't import them either. The Admin API does not show or change costs.

## Suppliers

A name, a contact person, an email address, a phone number, an address, a note for staff and the currency you pay in. These are business contacts and are stored as they are, not sealed like buyer data. A supplier you ordered from is archived, not deleted. To forget a contact person, empty the fields: the orders keep only the supplier's name.

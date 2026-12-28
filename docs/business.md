# Business buyers

How company accounts behave, and what they refuse. The help page for shop owners is [Business customers](https://docs.bitpify.com/sell/business-customers/). Minimums and case sizes are per product: see [quantity rules](selling.md#quantity-rules). Wholesale prices for a customer segment, without company accounts, are [price rules](selling.md#price-rules).

## Company accounts

*Customers → Companies* holds the shop's business customers. A shop without companies works as before; there is nothing to turn on. Code: `src/lib/companies.ts`, `src/routes/companyAccount.tsx` (the buyer's side), `src/routes/admin/companies.tsx`. Migration `0085`.

- **People:** staff add a company and invite people by email, as a *buyer* or a *manager*. A buyer orders for the company. A manager also sees every order placed for it, and keeps its people and delivery addresses, from *Company* in their account. Up to 100 people, open invitations included.
- **Joining takes a yes.** An invitation only shows in the account of the invited email, once that email is confirmed, and says that the company's managers will see the orders placed for it. It is open for 30 days, then deleted. Orders from before joining stay private.
- **One company per account.** Someone who already buys for another company has to leave it first. A manager who invites them is not told.
- **The last manager** can't leave or step down while other people remain. Staff can change anyone.
- **Orders:** a member who is signed in always buys for the company. The server puts the company's own name and VAT number on the order, not what the page sent. With *Settings → Taxes → Buying for a business* on, the number is checked for each order and VAT is left out where [the rules](settings.md) allow it. With it off, the number is only printed.
- **To buy for themselves,** someone signs out or uses another account.
- **Addresses:** up to 50 per company. At checkout the default one is filled in and the others can be picked. A buyer can still type another address.
- **Staff orders:** start one from the company's page. It is made out to the company, and listed in the account of the person whose email you enter.
- **Subscriptions** a member starts are for the company. Each renewal is made out to it with the name and VAT number it has then. Someone who has left renews for themselves, with VAT.
- **Deleting a company** turns its people into ordinary customers with their own accounts. Its orders stay, made out to the name they had.
- **Privacy:** the company's name, VAT number, phone, note, addresses and invited emails are stored sealed, like all buyer data. Staff need the Customers permission, also to start an order for a company, and every view and change is in the data access log. Webhooks and the [Admin API](api.md) carry only `company_id`.
- **Not at the counter:** a [point of sale](point-of-sale.md) sale is never for a company account.

## Catalogs

A catalog (*Discounts → Catalogs*, the Discounts permission) says what the buyers of a company see and pay. Pick it on the company's page; several companies can share one. A company without a catalog sees the shop as everyone does. Code: `src/core/catalogView.ts`, `src/lib/catalogs.ts`, `src/routes/admin/catalogs.tsx`. Migration `0086`.

- **Products:** all, some, or those of collections. Its buyers see only these: in lists, search, the product pages, the cart and checkout. A draft collection works too, so a range can be for companies without showing in the shop.
- **For companies only:** a product can be hidden from everyone else (*Who can see it* on the product page). It then does not exist in the shop, the sitemap, the product feed, the agent catalog or marketing emails, and can't be ordered without a catalog that has it.
- **Prices:** a percentage off the normal prices, and a price of its own for any product or variant. A price of its own may also be higher. It is in the product's price unit; if you switch the product between your currency and BTC, it stops counting and the catalog page says so. The crossed-out "was" price is not shown next to a changed price. Gift cards and pay-what-you-want items keep their price, and add-ons cost the same.
- **Quantities:** a minimum, case size and maximum per product, in place of the product's own [quantity rules](selling.md#quantity-rules).
- **Minimum order:** the smallest order in goods, at the catalog's prices, before discounts and shipping. The cart says it, checkout enforces it. Staff orders may be smaller.
- **Quantity discounts:** a [price rule](selling.md#price-rules) can be for one catalog. It lowers that catalog's prices, for its buyers alone.
- **Other discounts** (price rules for everyone or a segment, codes, automatic discounts) apply only when the catalog allows them.
- **Subscriptions** are not offered to buyers with a catalog. One they already have goes on at the normal price.
- **Staff orders,** exchanges and changes to an order of the company use the catalog's prices, also for a product outside it.
- **At the counter** catalogs don't apply, and a cashier can sell a product that is for companies only, at its normal price.
- **How it works:** the view is set once per request, from the database, and the product loaders apply it. So the page, the cart and the order can't disagree. Signed-in pages are never cached.
- **Limits:** 100 catalogs; prices are set in the admin, not by CSV or API. A catalog a company uses can't be deleted.

## Payment terms

A company can get a number of days to pay (*Customers → Companies*, *Payment terms*; only the owner sets them). Its orders then ship before they are paid. Code: `src/core/terms.ts`, `src/lib/terms.ts`, `src/routes/admin/terms.tsx`; the payment itself is `src/lib/balances.ts`, shared with [pre-order deposits](selling.md#pre-order-deposits). Migration `0087`.

- **At checkout** its buyers choose: pay by the due date, or pay now. They can add their own order number, which is on the order, its emails and the printed invoice. The order number is asked of every company, also one that pays at once.
- **Accepted:** at once in a shop that sends invoices by itself. In a shop that approves each order by hand, it waits as an order request, and staff accept it, change the days, or send an invoice to pay now.
- **Staff** can put an order request of a company on payment terms, within the days and the limit you gave it. Only the owner can go further: more days, above the limit, while something is overdue, or for a company without terms. The page says what the company owes.
- **The amount** is fixed in your currency when the order is accepted. Its BTC amount is worked out when the buyer opens the invoice, from the order page. There is no automatic payment.
- **Shipping:** the order ships like a paid one: tracking, labels, pickup. It has the badge *Payment due*, later *Overdue*, and two tabs under *Orders*.
- **Due** means until the end of that day in the shop's time zone.
- **Emails** go to the buyer and to the company's *Email for invoices*, if it has one: when the order is accepted, three days before the date, once it has passed, and a week and a month after it. You are told when it is overdue. Nothing is cancelled by itself, and no interest is added.
- **The limit** (*May owe at most*) counts every order that is accepted and unpaid, and the ones still waiting for you. An order above it is paid at checkout. It is checked again in the transaction that writes the order, so two checkouts at once can't pass it together.
- **While an order is overdue,** new ones are paid at checkout, unless you untick that.
- **Taking something off:** for goods that came back before they were paid, or a price agreed afterwards. An open invoice is voided first, and the buyer is asked for the new amount. Only the owner can do this, or change a due date. In the reports it is a refund, on the day the order is paid.
- **Refunds, exchanges:** possible once it is paid. The items of an order on terms can't be changed; take something off, or cancel it before it ships and make a new one.
- **Sales, reports and the VAT report** count the order on the day it is paid. The VAT report lists the orders accepted in the period and not paid in it apart, with their VAT: in many countries that VAT is due when you deliver or invoice, not when you are paid. Ask your accountant.
- **Not for** downloads, gift cards and subscriptions, which are delivered on payment, nor together with store credit, a gift card or a pre-order deposit. An order with one of these is paid at checkout.
- **Buyer details** are kept until the order is paid or cancelled, then for the usual time. One that is never paid keeps them: cancel it before it ships, or take off what will not come. The buyer's order number is erased with the other details.
- **The company's managers** see what is to pay on *Company* in their account. Each order is paid on its own.
- **A company that owes something** can't be deleted. New terms apply to new orders.
- **Programs:** an accepted order has the status `paid`, meaning cleared to ship, with `terms_days`, `due_at` and `balance_due_cents`. The webhook `order.on_terms` is sent then, and `order.paid` when nothing is left to pay. `taken_off_cents` is the part you took off, so the money that came is the total less that. Your own checkout sends `payLater` (the days from `terms` in the answer of `POST /api/cms/discounts/preview`) and `poNumber`; `409 terms_changed` means the order can't be paid later any more.

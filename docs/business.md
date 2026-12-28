# Business buyers

How company accounts behave, and what they refuse. The help page for shop owners is [Business customers](https://docs.bitpify.com/sell/business-customers/). Minimums and case sizes are per product: see [quantity rules](selling.md#quantity-rules). Wholesale prices for a customer segment are [price rules](selling.md#price-rules).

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

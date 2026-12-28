# Rules

*Settings → Rules*: when something happens, your shop emails someone or tags the order or the customer, by itself. None by default, up to 50. Owner only.

Code: `src/core/rules.ts`, `src/lib/rules.ts`, `src/lib/ruleQueue.ts`, `src/routes/admin/rules.tsx`, migration `0096`. Tests: `test/rules.test.ts` and *Rules* in `test/run.mjs`.

## When

An order is placed, paid (in full), shipped or handed over, cancelled, or expires unpaid. A refund is made. A buyer asks for a return or an exchange. A payment needs someone. An item runs low.

**An item runs low** when what is for sale falls to your number or below, whichever way it falls: online, at the till, in a file, through the Admin API, by a transfer or a count by hand. Each variant is counted on its own, and a bundle through its items. It starts once per fall: again only after the item was above your number.

## If

Everything you fill in has to be true. Without conditions, the rule is for every order or item.

| Condition | Meaning |
|---|---|
| Products | The order has one of them, or the item is one of them |
| Total at least, at most | What the order comes to, with shipping |
| Discount code used | This code is on the order |
| Buyer: first order, or paid for an order before | Other paid orders with the same email address |
| Paid orders, paid in all, at least | All paid orders of the buyer, this one included once it is paid |
| Company account | The order is for a [company](business.md), or not |
| Delivery | Shipped, [local delivery](local-delivery.md), pickup, locker, sold at the counter |
| Countries | The buyer's country |

## Then

- **Email** the shop's alert addresses (*Settings → Notifications*), staff accounts, or both, with a text of your own. The email has the order number, total, number of items, country and a link. It has no buyer details. Someone you pick gets it whether or not they can open *Orders*: take them off the rule when that changes.
- **Tag the order,** for filters and saved views in *Orders*.
- **Tag the customer.** The tag is stored sealed with the customer's note. Counter sales without an email have no customer to tag.

A rule can't hold, cancel or refund an order, or hide a product.

## Good to know

- Rules run every minute and look at the order as it is then. What happens within the same minute comes in one email.
- **Try it on your last orders** on a rule shows which of the last 20 orders fit. Nothing is sent or tagged. A rule only acts on what happens after you create it or turn it on.
- An email that fails is tried three times in all, some minutes apart. The rule then shows why.
- The order's timeline says which rule did what.
- To send events to other programs, use *Settings → Webhooks*.

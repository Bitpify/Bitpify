# Checkout questions and rules

*Settings → Checkout questions and rules*: add a text, a question or a tick box to your checkout, and rules that stop an order or hide a delivery option. None by default, up to 60 in all. Owner only.

Code: `src/core/checkoutParts.ts` (pure), `src/lib/checkoutParts.ts`, `src/routes/admin/checkoutParts.tsx`, migration `0103`. Tests: `test/checkout-parts.test.ts` and *Checkout questions and rules* in `test/run.mjs`.

## Blocks

| Block | What it is |
|---|---|
| Text | [Markdown](https://docs.bitpify.com/store/pages-and-content/): bold, lists, links. No pictures. Can stand in a box. Links open in a new tab, so nothing typed is lost |
| Question | One line (200 characters), several lines (1,000), a choice from a list (2 to 30) or a date. With a help text. Required or not |
| Tick box | With links in its text if you want. Required, or left to the buyer |

Each stands in one of five places: above the details, below the note, below the delivery options, with the ticks before sending, or, for a text, under the total. Move them up and down within a place.

## Rules

- **Stop the order.** The buyer reads your message at checkout, and in the cart when the cart alone is the reason. The order can't be sent. A stop rule needs at least one condition.
- **Hide a delivery option.** Some options, or every one of a kind: shipped to an address, your own delivery, pickup, lockers. If nothing is left, the buyer is asked to email you.

A rule can't change a price, add a fee or change the payment.

## When

Each block and rule is for every order, or only when all you fill in is true:

| Condition | Meaning |
|---|---|
| Products, collections, product tags | The cart has something of these. Or: only of these |
| Number of items, at least, at most | Of those named, all their variants together. Of the whole cart when none are named |
| Items come to at least, at most | In your store currency, after discounts, without delivery |
| Countries | The delivery country is one of these, or is not. Not true before the buyer picked one |
| Postal codes that start with | Together with a country. A pickup, a locker and a download have no postal code |
| Delivery picked | Not for a rule that hides delivery options |
| Company account, signed in | An order for a [company](business.md); a customer signed in with a confirmed email |

## Answers

They are on the order page, the packing slip (questions, not ticks), in the orders file (`checkout_answers`), on the buyer's own order page and in the file a customer can download of their data. Your own programs get them with the scope `buyers:read`; an app only those to its own questions.

- An answer is stored encrypted with the buyer's details, and erased with them ([retention](../SECURITY.md#retention)). That goes for ticks too: if you have to prove a consent for longer, keep a copy.
- It is kept with the words the question had. If you change a question while someone is at checkout, they are asked to reload the page: no answer is kept for words the buyer did not see.
- An order that expired and whose address was erased has no answers any more if you reopen it.
- Ask only what you need. What you ask is personal data, so name it in your privacy policy.
- Blocks that don't apply are hidden, not secret: their text is in the page.

## Where they apply

In your online store, for a front end of your own over the [Storefront API](storefront-api.md) (it gets `stopped`) and for orders prepared by [AI assistants](ucp.md) (they hear why an order is stopped, and that the buyer has questions to answer). The buyer always answers at your own checkout. The server checks everything again when the order is sent.

Not for orders you create in the admin, sales at the counter, exchanges and subscription renewals.

## For a checkout page of your own

A page on the shop's own address that posts to `/api/cms/orders` (README, *External storefront*) does not get your texts and questions by itself. With only optional questions its orders go through without answers. A required one, or a rule, needs this:

- `POST /api/cms/discounts/preview` returns `stops` (messages: show them, and don't let the order be sent), `asks` (the labels of what is required) and `blocks` (the keys of all that this order sees, in your order). Options hidden by a rule are left out of `shipping.rates`. `shipping.asksPostal` is `true` when a rule depends on the postal code: send `postalCode` too.
- Send `answers` with the order: `{ "<key>": "text" }`, `true` for a tick, `"2027-01-31"` for a date, one of the choices word for word. The key changes when you change the question.
- `409 order_stopped` has `messages`. `409 checkout_changed`: a question was reworded after your page was opened; load it again. `400 invalid` with `field: "answers"` has `part` (the key) and a `message`.

The words of a question are not in these answers, except the labels in `asks`, so write them in your page. When that is too much, send buyers to the shop's own checkout with the [Storefront API](storefront-api.md).

## Languages

*Translate* on the page has the text, questions, help, choices and messages. The buyer reads the translation; the answer you get is in your own words, so "Eiche" reaches you as "Oak".

## From an app or your own program

Over the [admin API](api.md), with the scope `checkout:write` (or `checkout:read`). A part is a description, never code: nothing of an app runs at checkout, and no app is asked while a buyer waits.

`GET /checkout` answers `parts` (your own only) and `delivery_options` (`id`, `name`, `zone`, `way`).

`PUT /checkout` sends **all** of your parts, at most 20. What is not in the list goes.

```json
{
  "parts": [
    { "id": "insure", "kind": "tick", "label": "Insure my parcel", "place": "delivery", "when": { "min_cents": 10000, "delivery": ["ship"] } },
    { "id": "no-islands", "kind": "stop", "name": "Not to the islands", "message": "We can’t ship this to the islands. Email us and we’ll look for a way.",
      "when": { "countries": ["ES"], "postal_codes": ["35", "38"], "tags": ["heavy"] } },
    { "id": "no-pickup", "kind": "hide", "name": "No pickup of furniture", "ways": ["pickup"], "when": { "collections": ["furniture"] } }
  ]
}
```

| Kind | Fields |
|---|---|
| `text` | `text`, `notice` (true: in a box), `place` |
| `question` | `label`, `help`, `input` (`line`, `long`, `choice`, `date`), `choices`, `required`, `place` |
| `tick` | `label`, `required`, `place` |
| `stop` | `name` (for staff), `message` |
| `hide` | `name`, `rates` (ids of delivery options), `ways` (`ship`, `local`, `pickup`, `locker`) |

`place` is `top`, `details`, `delivery`, `send` or `summary` (texts only). `when` takes `countries` or `except_countries` (codes of two letters), `postal_codes`, `products` (slugs), `collections` (handles), `tags`, `only_these`, `min_quantity`, `max_quantity`, `min_cents`, `max_cents`, `delivery` (the ways, and `digital`), `company` and `signed_in` (true or false). A field that does not exist is refused, with its name.

Each part comes back with `state` and `live`:

- **What an app wants buyers to read waits for the owner** (`waiting`), the first time and each time the words change. This is where people pay, and one sentence there could send their money elsewhere. Until the owner says yes, the words approved before go on (`live` is true).
- **A rule waits as a whole:** when it applies is part of the yes, because it can stop orders. When a text, a question or a tick box shows follows at once.
- `off`: the owner turned it off or said no. The same words don't ask again.
- An app's part can't change its kind. Give the new one another id.
- What your own programs send is on at once. All your own tokens share one list.

An app's parts stop when you pause it, when it no longer has the right or when the owner who let it in is no longer one, and go when you remove it. **A stop rule of a paused app stops nothing**, so don't leave a rule you must have to an app.

The answers are in `GET /orders/{id}/buyer` as `buyer.answers`: `question`, `answer` (text, or true and false for a tick), and `id` with `mine: true` for what the caller asked. An app gets only the answers to its own questions, your own tokens get all.

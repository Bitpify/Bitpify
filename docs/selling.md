# Selling features

How the features that touch prices, stock and money behave, and what they refuse. The [README](../README.md#features) has the overview.

## Combining discounts

Each discount says which others it may combine with: product discounts (amount off products, buy X get Y), order discounts and free shipping. Two apply together only when each allows the other. Product discounts come off first, at most one per cart line, then order discounts on what is left, and the total never goes below zero. A shopper can enter up to 5 codes; automatic discounts take part, and the order gets the allowed set that saves the most.

## Price rules

*Discounts → Price rules* lowers the price of products from a quantity up, for everyone or for the signed-in customers (verified email) in one saved segment, with an optional minimum order (gift card, subscription and pay-what-you-want lines don't count towards it). Variants of a product count together. Where several rules fit, the buyer gets the lowest price; rules don't add up, and each says whether discount codes can be used on top. Pay-what-you-want, gift card and subscription lines keep their normal price, and staff-created orders are not repriced. A rule can also be for the buyers of one company [catalog](business.md#catalogs); rules for everyone reach them only where the catalog allows it.

## Quantity rules

A product can have a *Minimum quantity*, a *Case size* and a *Maximum quantity* (product page, *Inventory and shipping*). All three are empty to start with, and the product then sells from 1 up to the shop's own limit (*Settings → Order limits*).

- **Case size:** buyers order multiples of it. With 12, the quantity goes 12, 24, 36. The minimum and the maximum have to be multiples of it too.
- **Maximum:** replaces the shop's limit for this product, and may be higher, up to 10,000. Gift cards and products with license keys stop at 200, because each one sold gets its own code. A subscription holds at most 1,000 of an item.
- **What counts:** one item, so each variant by itself. Cart lines of the same item with other [add-ons](#add-ons) count together.
- **In the shop:** the product page says the rule and its quantity box follows it. The cart moves to the next quantity that fits, and says so. An item from before the rule stays in the cart as it was, with a message; checkout refuses it until it fits.
- **Stock:** when fewer are left than the smallest order, the item shows as sold out, unless it takes [backorders](#backorders).
- **Buyers only:** orders you create or change yourself and exchanges can be for any number (up to 10,000 of an item, or 200 where each one gets a code). A sale at the counter ignores the minimum and the case size, and stops at the maximum. Renewals of a running subscription keep their quantity.
- **Elsewhere:** the [product feed](../README.md#features) gives the price of the smallest order and says so in the title, the structured data has `eligibleQuantity`, and AI agents read the rule in the description.
- **Programs:** `POST /api/cms/discounts/preview` names a line that does not fit in `lineErrors`, with its `rule` (`min`, `step`, `max`). `POST /api/cms/orders` refuses it with `400` and the field `lines.qty`. The CSV columns are `min_quantity`, `case_size` and `max_quantity`; the [Admin API](api.md) uses the same names.

## Bundles

A bundle is a product with its own price, made of set quantities of other products or variants: open a product and use *Make this product a bundle*. It has no stock of its own (saving it sets that count to 0): it is available as many times as its items allow, and selling one reserves them in the same transaction as the order, so a bundle and one of its items bought at the same moment cannot oversell. The product page lists the contents, order pages and packing slips show them, and each order keeps the items it was placed with, whatever the bundle holds later. Give the bundle a weight, or leave it empty to use its items' weights together.

Not supported, and refused with the reason: choosing your own items, a bundle inside a bundle, a digital, gift card or pay-what-you-want bundle or item, a bundle sold as a subscription, and pre-order items (put the pre-order note on the bundle). Returns and exchanges take whole bundles. Items must be active products, so that a bundle's page never names an unpublished one. An item that is later unpublished or archived makes its bundles unavailable, and their contents are not listed. On an order made before a bundle changed, staff can lower that line or take it off, but not add more of it.

## Store credit and gift cards

Both are off by default. Each is a balance that pays part or all of an order; the Bitcoin invoice is for the rest, and an order covered in full is paid with no invoice.

- **Store credit** (Settings → Store credit) is held by a customer account with a verified email. Only the owner adds it, up to 500.00 at a time; staff with the *Store credit and gift cards* permission can remove it. Both need a reason, and the owner can refund an order to it.
- **Gift cards** (Settings → Gift cards): set a product's Delivery to *Gift card*. Once an order for it is fully paid, a code is emailed to the buyer, and whoever has it can pay with it at checkout, in one go or bit by bit. A card can't buy a gift card.
- **Codes can't be read back.** Only a keyed hash of each code is stored, so a lost code is replaced from the buyer's order. Keep `PII_INDEX_KEY`: changing it voids every code.
- **Refunds stay where they came from.** What a gift card paid goes back to that card, and what store credit paid goes back to store credit, never to bitcoin. The part paid in bitcoin is refunded in bitcoin, or to store credit if the owner chooses. Void a card before refunding its purchase.
- **Before you turn them on:** outstanding balances are money you owe your customers. Check how to book them, and the rules on expiry and cash refunds where you sell. Neither feature has had an independent security audit.

## Custom fields

The owner adds fields under *Settings → Custom fields*: text, long text, number, yes/no, date, web address or entries of a [content type](content-types.md), for products or for collections (up to 30 of each). Staff fill them in on the product or collection page. A filled field marked *Show on the page* is listed on its storefront page; the theme editor's *Custom field* section places one field wherever you want it in the product or collection template. Product fields are also columns `field:<key>` in the product CSV export and import. A web address must be `https://`, `http://` or a path of your shop. Names and texts are translated on the Translate page of the product or collection. Everything in them is public once shown.

## Backorders

Give a product or variant a ship date under *Admin → Inventory*, or in the product CSV (`backorder_date`, `YYYY-MM-DD`), and it keeps selling when its stock reaches zero. An empty or past date turns it off, which is the default. Digital products and gift cards can't be backordered. Neither can a bundle: it sells only what its items have in stock, even when one of them takes backorders on its own.

- **What buyers see:** an *On backorder* note with the date on the product page, in the cart, at checkout, on the order page and in the order emails. If an item went on backorder or its date changed while they were shopping, checkout asks them to look again before the order is placed. It checks the date, not the count: with the same date, more units may be backordered than the page showed.
- **Stock:** it never goes below zero. The order records how many units it is waiting for. When stock comes in, it is set aside for waiting orders first (paid ones, then the oldest) before anyone else can buy it. The *Waiting* column on the Inventory page shows what is still owed.
- **Orders:** staff see which units are waiting. The shop does not hold back shipping, so check the order before you mark it shipped. The items of a paid order with a backorder can't be changed. Staff orders, exchanges and subscription renewals may also backorder.
- **Programs:** your own checkout must send the date it showed as `lines[].backorder`, otherwise a backorder is refused with `409 backorder_changed`.

## Add-ons

Things a buyer adds to a product without it being another variant: an engraving, a gift box, a certificate. Set them up in the *Add-ons* card on the product page, up to 10 per product. The shop shows them as *Extras*.

- **Three kinds:** a text the buyer types (up to 500 characters; you set the limit), one choice from a list (each choice with its own price), or a yes or no box. Each can be free or paid, and required or optional. Prices are in the product's own price unit, so also in BTC.
- **For each piece.** Two rings with two texts are two lines in the cart, and one order line that says which text is for which piece. An add-on has no stock of its own: use a variant or a [bundle](#bundles) when the extra has to be counted.
- **Money:** an add-on is charged on top of the product at the product's VAT rate, and counts toward free shipping and the tip. Discount codes, automatic discounts, [price rules](#price-rules) and *Subscribe and save* lower the product's price only, never an add-on.
- **Where you see it:** on the order, the packing slip, the invoice, the buyer's order page and the emails. Staff fill in the same fields when they create, edit or change an order or an exchange, and at the [till](point-of-sale.md).
- **Later changes:** an order keeps the add-ons and prices it was placed with. If you change or remove one, carts that had it say so and the buyer adds the item again. A subscription renews with the same add-ons at today's price, and pauses when one is no longer offered.
- **Returns and exchanges:** a returned item is worth its product price. What the buyer paid for the extras is not part of the credit; give it back with *Refunds* if you want to. In an exchange, the credit can pay for the extras of the replacement.
- **Privacy:** what a buyer types is their data. It is stored encrypted like their address, erased with it, and never in a webhook, the Admin API, the order's history or a CSV. Until they order, it is also in their own browser's cart, and encrypted with the saved cart when *Abandoned checkouts* is on.
- **Not covered:** gift cards; add-ons in the product CSV (importing a file leaves them as they are); uploading a picture; a required add-on on a product that is inside a bundle (put it on the bundle).
- **Programs:** your own checkout sends `lines[].addons`, an object of add-on id to the text, the choice id, or `true`. The same item may be sent more than once when its add-ons differ. Prices are never accepted.

## Pre-order deposits

A pre-order can take part of the price at checkout and the rest when it is ready. Fill in *Pre-order* and *Pre-order deposit (%)* on the product page, from 1 to 99. It is off until you set one, and the buyer may always pay everything at once instead.

- **How much:** the deposit is that part of what the pre-order costs the buyer: after discounts, with its [add-ons](#add-ons) and VAT. Other items in the same order are paid in full with it. Shipping and a tip are paid with the rest. Both amounts are fixed in your currency when the order is placed; each is worked out in BTC when it is paid.
- **When it is offered:** not when the order also has a download, a gift card or a subscription, because those are delivered on payment. Not when either part would be under 1.00.
- **After the deposit** the order says *Deposit paid* and *Balance due*, and has its own tab under *Orders*. Its items stay held. Nothing of it can ship, no label can be made and a pickup address stays hidden, until the rest is paid. The database refuses it too.
- **Ask for the rest** on the order page when the goods are ready, with a number of days (14 unless you change it). The buyer gets an email, one reminder 3 days before the date, and pays from their order page with *Pay the rest*. They can also pay earlier by themselves. An invoice that runs out is replaced when they open it again.
- **Not paid in time:** you get one alert, and nothing is cancelled by itself. Ask again, or cancel the order. If the money arrived outside your payment app, the owner can choose *Mark the rest as paid*.
- **Refunds:** to give a deposit back, cancel the order first, then refund it on the same page. Cancelling voids the open invoice for the rest. A rest that arrives after that is in *Payment issues*. Say in your terms when a deposit is not refundable: that is for you and your local law to settle.
- **Store credit and gift cards** pay toward the deposit. The rest is paid in Bitcoin.
- **Sales, reports and the VAT report** count the order on the day it is paid in full. A deposit you keep after cancelling is not in them. The VAT report lists the deposits received in the period apart, because in many countries, the EU among them, VAT on a payment in advance is usually due when it arrives. Ask your accountant how to report it.
- **Changing the order:** a request can be edited before its invoice, and the deposit follows. After that, an order with a deposit can't be changed; cancel it and make a new one.
- **Staff orders:** tick *Take only the deposit of pre-order items now, and the rest later* when you create an order.
- **Programs:** `POST /api/cms/discounts/preview` returns `deposit` with `nowCents` and `laterCents` when it applies. Your own checkout sends `deposit`, the `nowCents` it showed; another amount is refused with `409 deposit_changed`. Without it, the order is paid at once. Webhooks send `order.deposit_paid` for the deposit and `order.paid` when all of it is paid. The product CSV column is `deposit_percent`.

## Scheduled products

Set a product's status to **Scheduled** and pick when it *goes live*, in the shop's time zone. Until then it is a draft: its page answers 404, it is in no list, search, sitemap, feed or catalog, and an order for it is refused. From that moment it is on sale, with no one signed in.

- **How exact:** the shop checks the date itself, so the product page and checkout open on time. With [page caching](html-caching.md) on, a list that was cached before can show without it for up to a minute.
- **Stock and links:** set the stock before the date. The address `/shop/<handle>` is fixed from the start, so you can prepare a post.
- **Changing your mind:** pick another date or another status. Any other status drops the date, so it never comes back by itself. An active product can also be scheduled: it leaves the shop until the date.
- **In bulk:** the CSV has a `publish_at` column (`2027-03-31T09:00`, shop time) for drafts; the Admin API has `publish_at` (UTC). See [api.md](api.md).

## Stock in several locations

A shop has one count per item until you add a location under *Settings → Locations*. The first one takes over all the stock you have. *Admin → Inventory* then shows a count per location and moves units between them, at once or as a [transfer](purchasing.md#transfers) that you can follow.

- **What can be ordered:** the stock at active locations that sell online. A location that is off, or does not sell online, keeps its count, but buyers can't order it. At least one active location must sell online.
- **Where it ships:** a location ships everywhere, or only to the countries you pick. Checkout refuses a line when no location that ships to the buyer's country has enough of it, also if there is stock elsewhere. The product page shows the count for all countries together. Pickup orders and digital items may use any location that sells online: the shop does not match a pickup rate to a location.
- **Which location:** the first one in the list that holds everything in the order. If none does, each item is taken from the top of the list down. The order page and the packing slip say where to pick each line. An item that is on a line of its own and inside a bundle in the same order is counted for the whole order.
- **Coming back:** units of a cancelled, expired, edited, reopened or returned order go back to the location they were taken from, also when it is off by then. Units of orders placed before your first location go to the first location that sells online.
- **Backorders:** new stock fills a waiting order only from a location that ships to its buyer.
- **One number:** the product CSV and the Admin API read and set the total buyers can order. An increase goes to the first location that sells online, a decrease is taken from the top of the list. Set exact counts per location in Inventory.
- **Turning it off:** a location can't be deleted, because orders refer to it. Move its units away and make it inactive.
- **Programs:** your own checkout gets `409 not_shippable` with the `slug` when an item is in stock but not for that country.

## Admin API

Off until the owner turns it on under *Settings → API access*. A token can read or write products and inventory and read orders (without any buyer data), expires after at most a year, is shown once and can be revoked. It cannot reach settings, staff, secrets, customers, refunds, store credit or gift cards. See [docs/api.md](api.md).

## Exchanges

On a shipped order (a pickup order once collected), *Returns → Exchange* swaps returned items for other variants or products. Check the price, then confirm. The replacement becomes its own order: stock is held at once, it ships and tracks like any order, and shipping on it is free.

- **The value of a returned item is what the buyer paid for it**: after the order's discount, VAT included, without shipping or tip. [Add-ons](#add-ons) are not part of it. Replacements are priced at today's prices. The owner can tick *Waive any price difference*, for example for a size swap of an item bought with a discount.
- **Equal or cheaper:** only the owner can confirm it, because there is nothing to pay and the replacement can ship before the returned items are back. It is then ready to ship and the buyer is emailed. A difference stays refundable on the original order; send it with *Refunds* (Bitpify Payments: from your own wallet).
- **Dearer:** the buyer gets a Bitcoin invoice for the difference. The replacement cannot ship until it is paid. If it expires unpaid, the order closes, its stock goes back and the exchange counts as never made.
- **Returned items:** mark them *Items received* and choose whether they go back in stock. To undo an exchange, cancel the replacement order before it ships.

At the counter, an exchange is one sale at the till: see [Point of sale](point-of-sale.md#exchange-items).

Not covered: digital items, an order that is itself a replacement, orders not fully shipped, and orders whose buyer details were already erased (30 days after delivery).

## Changing a paid order

Before anything of a paid order has shipped, the owner can add, remove or swap its lines: *Change items* on the order page. Check the price, then confirm.

- **Prices:** lines already on the order keep the price the buyer paid, also when you raise their quantity; added products use today's price. The same goes for [add-ons](#add-ons), which have a quantity of their own: to add more of an item with another text, pick it again under *Add products*. An order with a discount can't be changed, because it doesn't record which line the discount came off. Shipping and any tip stay as they are.
- **Equal or cheaper:** items, stock and totals change at once. The difference is owed to the buyer: the order page shows it and pre-fills *Refunds* with it (to Bitcoin, store credit or a gift card as for any refund). Nothing is sent by itself.
- **Dearer:** the extra stock is held and the buyer is emailed a second Bitcoin invoice for the difference. The order cannot ship until it is paid, and the items change only then. If the invoice expires, or you cancel the change, the order stays as it was. Money that arrives on a dropped invoice is listed under *Payment issues*.

Not supported, and refused with the reason: shipped or partly shipped orders; orders with a refund, return or open payment issue; pre-orders, subscription orders, exchange replacements; digital items and gift cards; adding pay-what-you-want items; a difference under 1.00; a higher total on an order paid fully with store credit or a gift card, or with a payment app that holds invoices for manual approval. The VAT rates and shipping price are not re-quoted (an added product with a tax class has its class's rate, and an order under reverse charge stays without VAT), and no outbound webhook is sent for a change.

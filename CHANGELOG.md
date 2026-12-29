# Changelog

All notable changes to Bitpify. Versions follow [Semantic Versioning](https://semver.org/): from 1.0, a database migration that needs anything beyond `wrangler d1 migrations apply` only comes with a new major version.

## 2.0.0 — 2026-12-30

Bitpify opens up: orders in the admin API, apps by other developers, a shop front of your own on any address, orders prepared by AI assistants, your own questions and rules at checkout, and a free directory of apps and themes. Your shop looks and works the same for buyers until you use one. It is a major version because other programs can now build on it, not because the upgrade needs a manual step.

### Upgrading from 1.12.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migrations `0101` to `0104`:** run `wrangler d1 migrations apply` **before** `deploy`. All of them only add.
3. **If you read the orders CSV by column position:** `checkout_answers` is a new last column.
4. **API tokens you have** keep exactly the rights they had. To ship or change orders, read a buyer or add to checkout, make a new token with the new scopes.
5. **If you have your own checkout page** (it posts to `/api/cms/orders`): it doesn't show checkout questions. Before you add a required one or a stop rule, read [for a checkout page of your own](docs/checkout-blocks.md#for-a-checkout-page-of-your-own).
6. **The directory** is asked for when someone opens it in the admin, when an owner looks at an app, when a theme is added from it, and once a day if you use apps. The request comes from your shop and holds nothing about it but its domain. To turn it off, set `DIRECTORY_URL = "off"` under `[vars]` in `wrangler.toml`.
7. **If AI shopping agents may read your catalog:** agents that name the buyer's country now get that market's prices. Preparing orders is a tick of its own and stays off.

### Changes

- **A directory of apps and themes,** free, in the admin and on bitpify.com. *Settings → Apps → Browse the directory* and *Online store → Themes → Browse the directory*. Each entry was looked at before it was listed. Before you let an app in, its page says whether it still asks for the same as then, whether another app of that name is the listed one, or whether it was taken out and why. A theme is added only when it is byte for byte the file that was looked at. If an app you use is taken out, you hear of it once; nothing is switched off for you. Your shop asks for the list itself, so the keeper sees your shop's domain and nothing else; `DIRECTORY_URL` turns it off or names another directory. See [docs/directory.md](docs/directory.md). Migration `0104` only adds.
- **Add a theme by link** (*Online store → Themes → Add a theme*), next to adding one from a file.
- **Checkout questions and rules** (*Settings → Checkout questions and rules*). Add a text, a question or a tick box to your checkout, in one of five places. Stop an order with your own message, or hide a delivery option. Each for every order, or only by product, collection, tag, quantity, amount, country, postal code, delivery, company or signed-in customer. Answers are encrypted with the buyer's details, erased with them, and shown on the order, the packing slip, the orders file and the buyer's order page. They can be translated. A front end of your own and AI assistants follow the same rules. See [docs/checkout-blocks.md](docs/checkout-blocks.md). Migration `0103` only adds.
- **Apps and your own programs can add to checkout,** with the new scope `checkout:write`: as a description, never as code. What an app wants your buyers to read waits for your yes, the first time and each time it changes. Apps and tokens you have already can't do it.
- **Changed:** the orders file has one more column at the end, `checkout_answers`, and `GET /orders/{id}/buyer` has `answers`.
- **Fixed:** the red message above *Send order request* could hardly be read in a light theme.
- **Orders through AI assistants** (*Online store → Preferences → AI shopping agents → Let them prepare an order for the buyer*, off by default). An assistant fills the cart, the address, the delivery option and discount codes over the open Universal Commerce Protocol, and gives the buyer a link. It opens your own checkout with everything filled in and a note saying who did it. The buyer checks it, sends the order and pays there. An assistant can't order or pay. What it typed about the buyer is sealed, and erased when the order is sent from that link, or after a day. These orders have a sales channel of their own in reports. Migration `0102_agent_checkouts`. See [docs/ucp.md](docs/ucp.md#preparing-an-order).
- **Changed:** the catalog for AI shopping agents gives the prices of the buyer's market when the agent says the country, and texts and links in the buyer's language when the shop has it.
- **Storefront API** (*Online store → Preferences → Storefront API*, off by default). Build your own shop front, on any address and with any tools, and keep your shop behind it: it reads products, collections, search, pages, blog posts, policies, reviews and content entries, in every language and market, and prices a cart with your discounts, shipping and taxes. A link opens your checkout with that cart. There is no key, nothing about buyers in it, and only the websites you list may use it. Orders from there have a sales channel of their own in reports. An example front end is in `examples/storefront`. See [docs/storefront-api.md](docs/storefront-api.md).
- **Apps** (*Settings → Apps*). Let a program by another developer work with your shop: paste its address, read in plain words what it wants to read and change, and say yes with your password. It runs on its developer's own server; none of its code runs in your shop. It gets exactly the rights you approved, through the admin API, can be told about events, and can have a button on orders and products. Pause it, or remove it and its access ends at once. A new version that asks for more waits for your yes. For developers: the manifest, signed messages, tokens the shop renews by itself, and an [example app](examples/app/app.mjs). See [docs/apps.md](docs/apps.md). Migration `0101_apps`.
- **Webhooks** have a new header, `Bitpify-Endpoint`: the id of the webhook, or of the app's installation.
- **Orders in the admin API.** With the new scope `orders:write` a program can ship an order in one or more parcels, mark it as ready for pickup, out for delivery or delivered, tag it, add a note and cancel it. It is refused what staff would be refused. Order answers also have tags, parcels, refunds and the times it was paid, shipped and delivered, and the list can be narrowed by tag and time. Refunds stay with the owner. See [docs/api.md](docs/api.md#changing-an-order).
- **The buyer of an order in the admin API,** with a scope of its own, `buyers:read`: one order at a time, at most 500 in 24 hours per token, and each one in the access log. Tokens you have already can't do either.
- **Changed:** marking an order as delivered a second time keeps the first time.
- **Fixed:** two people shipping the same order in the same moment could put more in parcels than was ordered.

## 1.12.0 — 2026-12-29

Reports you build yourself, content you write once and show on many products, and themes you can save, move and share as a file. Nothing changes for buyers until you use one.

### Upgrading from 1.11.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migrations `0098` to `0100`:** run `wrangler d1 migrations apply` **before** `deploy`. All of them only add.
3. **Staff who load themes:** to bring a theme's pages along they now need *Pages, blog and policies* too.
4. **If your site uses `/info/…` for something else,** for example in a proxy in front of the shop: content entries with a page of their own now live there.

### Changes

- **Build your own report** (*Analytics → Reports → Your reports*). Count orders or items sold, choose up to two groupings (from day to hour, country, delivery method, first or repeat order, tag, product, vendor, collection and more), up to ten figures and a choice of filters. Preview it, save it for everyone who sees Analytics, export it as CSV, and have it sent to the owner accounts every week or month. The figures are those of the ready-made reports. Cost, profit and margin stay behind *Cost per item*. Migration `0098_custom_reports`.
- **Content types** (*Content → Content types*). Write something once and show it on every product it belongs to: size guides, makers, materials, questions and answers. A type has fields of your choice (text, formatted text, a table you can paste from a spreadsheet, number, date, web address and more). A custom field of the new kind *Entries of a content type* points products and collections to its entries. An entry opens on the product page, or has a page of its own at `/info/<type>/<entry>` that lists its products. A new theme section, *Content*, lists entries as cards or rows. Entries are in search, the sitemap, the product CSV, the Admin API and the Translate pages. Migration `0099_content_types`.
- **Theme files** (*Online store → Themes → Your themes*). Save your theme, download it as one file with its pictures, fonts and the pages you choose, and add it to another shop. Your logo, social links and chosen products stay out unless you say otherwise. A file you add is checked, shows what is inside, and goes into the draft only when you load it. Its custom code comes along only if the owner ticks it. See [docs/theme-files.md](docs/theme-files.md). Migration `0100_theme_library`.
- **Changed:** loading a theme makes or replaces its pages only for staff with the *Pages, blog and policies* permission, because pages are live at once. *Theme* alone was enough before.
- **Custom fields can be translated.** Their names and texts are on the Translate page of the product or collection, and in *Translate missing text*.
- **Fixed:** the *Collections* page, and other pages with little on them, were as narrow as their content.
- **Fixed:** *Sales over time* left out the most recent days of a custom period longer than 800 days. The totals above it were right.
- **Fixed:** the notes under *By product* and *By variant* said that profit uses today's cost. Since 1.11.0 it uses the cost of the day of the sale.

## 1.11.0 — 2026-12-29

Buying and stock: purchase orders and what each item costs you, transfers between locations, your own local delivery, exchanges at the counter, rules that run by themselves, and labels with DHL Parcel Germany. Nothing changes for buyers until you set one up.

### Upgrading from 1.10.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migrations `0091` to `0097`:** run `wrangler d1 migrations apply` **before** `deploy`. All add to what is there, except `0097`, which makes the table of stored label files again with the same rows.
3. **If you have your own storefront:** before you add a local delivery rate, make its checkout send `postalCode` to the preview and `delivery` with the order. Otherwise nobody is offered that rate. See [local delivery](docs/local-delivery.md#for-programs).
4. **If you read the product CSV by column position:** `variant_cost` is a new last column. For staff without *Cost per item* both cost columns are now left out.
5. **Profit reports** keep the cost of the day of the sale from now on. Earlier sales still use today's cost.
6. **A purchase order in another currency** fetches the European Central Bank's exchange rates (`www.ecb.europa.eu`). Nothing about your shop is sent.

### Changes

- **Labels with DHL Parcel Germany (beta).** DHL Paket, Kleinpaket and Warenpost International from an address in Germany: to an address, a Packstation or a post office, and abroad with the customs declaration and a commercial invoice. Cancel, find a lost label, test mode with DHL's own test account. DHL gives no prices for it, so your rates keep their own. Off until you set it up. It was built from DHL's published files and not run with a live account. See [docs/carriers.md](docs/carriers.md#dhl-parcel-germany). Migration `0097`.
- **Rules that run by themselves.** *Settings → Rules*: when an order is placed, paid, shipped, cancelled, refunded or needs someone, or an item runs low, email the owner or staff, or tag the order or the customer. With conditions on the total, country, products, buyer, delivery and more, and a button to try a rule on your last orders. None by default. See [docs/rules.md](docs/rules.md). Migration `0096`.
- **Exchanges at the counter.** At the till, press *Exchange* and scan the receipt or enter the order number, also of an online order. Pick what comes back and what the customer takes instead: they pay the difference by QR code, or nothing. Returned items go back in stock at that location. Off by default: set the days in *Settings → Point of sale*. The printed receipt now has the order number as a code. See [docs/point-of-sale.md](docs/point-of-sale.md#exchange-items). Migration `0095`.
- **Local delivery.** A shipping rate can be your own delivery: for the postal codes you choose, with delivery times that buyers pick from, a limit per time, hours of notice and closed days. *Orders → Local deliveries* lists them by day and prints the route. Off until you add such a rate. For programs: `delivery` with the order, `409 delivery_changed`, and `local_delivery` in the Admin API. See [docs/local-delivery.md](docs/local-delivery.md). Migration `0094`.
- **Transfers you can follow** between your locations. *Inventory → Transfers*: send units, see what is on the way, receive them in parts, and send the rest back or write it off. Buyers can't order units on the way. See [docs/purchasing.md](docs/purchasing.md#transfers). Migration `0093`.
- **Purchase orders.** *Products → Purchase orders*: suppliers, orders in their currency, and what arrived. Print an order, email it or download it as CSV. *Inventory* shows what is incoming. Goods can be received in parts; each item's cost becomes the average of what you held and what came, with its share of freight and customs. See [docs/purchasing.md](docs/purchasing.md). Migration `0092`.
- **A cost per variant,** in the variants table and as `variant_cost`, a new last column of the product CSV. Empty: the product's cost. Migration `0091`.
- **Profit keeps the cost of the day of the sale.** Reports used today's cost for every sale. Sales from before this version, and items that had no cost when they were sold, still do.
- **A request to the European Central Bank:** starting a purchase order in another currency than the shop's fetches the daily exchange rates (`www.ecb.europa.eu`), as markets do. Nothing about the shop is sent.

## 1.10.0 — 2026-12-28

Selling abroad: prices and currency by country, import duties at checkout, and an address, a language and a product feed per market. Nothing changes until you set one up.

### Upgrading from 1.9.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migrations `0088` to `0090`** (all additive): run `wrangler d1 migrations apply` **before** `deploy`.
3. **If you have your own storefront:** before you add a market or import duties, make its checkout send `market` and `duty` with the order. Otherwise orders from those countries are refused with `409`. See [markets](docs/markets.md#for-programs) and [duties](docs/duties.md#for-programs).
4. **If you give a market its own address:** first add the host name to the Worker and to the Turnstile widget.
5. **If you read the orders CSV by column position:** four columns were added at the end.
6. **While a market is active,** the shop fetches the European Central Bank's exchange rates (`www.ecb.europa.eu`) about every three hours. Nothing about your shop or buyers is sent.

### Changes

- **Markets: prices and currency by country.** *Settings → Markets*: choose countries and the currency their buyers see. Prices, the cart, checkout, the order page and emails then show it, at the European Central Bank's daily rate or at your own. Per market: a price change in percent, tidy rounding (.99, .95, whole amounts), and exact prices for single items. Visitors get the prices of the country they connect from and can pick another at the foot of every page; at checkout the delivery country decides. Orders, invoices, VAT, refunds and reports stay in your currency, and every order says what is billed. Nothing changes for a shop without markets. See [docs/markets.md](docs/markets.md). Migration `0088`.
- **An address and a language per market.** A market can open at its own host name, such as `shop.example.fr`, in its own language. Search engines are told which address is for which country (`hreflang`, canonical links, a sitemap each), and the country picker leads from one to the other with the cart. Add the host name to the Worker and to your Turnstile widget first. The admin stays at the shop's own address. See [docs/markets.md](docs/markets.md#an-address-of-its-own). Migration `0090`.
- **A product feed per market,** in its currency, prices and language: `/product-feed.xml?market=<id>`, shown on the market's page.
- **Import duties and taxes per country.** *Settings → Taxes and duties → Import duties*: collect them at checkout, from percentages and thresholds you enter, or tell buyers that they pay on delivery. A duty in percent, also per HS code, and an import tax such as import VAT. They are a line of their own on checkout, the order, emails and the invoice, and no part of your VAT. The label page then bills them to you. Bitpify knows no customs rules: the rates are yours to look up. Nothing changes for a country you don't add. See [docs/duties.md](docs/duties.md). Migration `0089`.
- **Your own storefront, with import duties:** send `duty`, the amount you showed, see [for programs](docs/duties.md#for-programs).
- **If you have your own storefront and add a market:** its checkout must send `market` with the order, see [for programs](docs/markets.md#for-programs). Without markets nothing changes.
- Admin API orders and order webhooks have `market_id`, `shown_currency`, `shown_rate` and `duty_cents` when they apply, and the orders CSV has four new columns at the end (`market_id`, `buyer_currency`, `buyer_rate`, `duty_cents`).

## 1.9.0 — 2026-12-28

Business buyers: company accounts with several buyers, products and prices of their own, orders paid later by a due date, and minimums and case sizes. Nothing changes until you set one up.

### Upgrading from 1.8.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migrations `0084` to `0087`** (all additive): run `wrangler d1 migrations apply` **before** `deploy`.
3. **If a program of yours reads the status `paid` as money received:** before you give a company payment terms, make it check `balance_due_cents`, or use the webhook `order.paid`. An order on terms has the status `paid` as soon as it is accepted.
4. **If you read a CSV by column position:** four columns were added at the end of the orders CSV, and four at the end of the products CSV.
5. **If you charge VAT and want to let companies pay later:** these orders count in the VAT report on the day they are paid, and unpaid ones are listed apart. In many countries the VAT is due earlier: ask your accountant first.

### Changes

- **Quantity rules: a minimum, a case size and a maximum per product.** Sell by the case (12, 24, 36), from a smallest order up, or more of one item than the shop's own limit. The product page says the rule, its quantity box and the cart follow it, and checkout enforces it. Fewer left than the smallest order shows as sold out. Orders you create yourself and the counter can be for any number. In the product CSV and the Admin API too. Nothing changes for products without a rule. See [docs/selling.md](docs/selling.md#quantity-rules). *Migration 0084.*
- **Company accounts.** *Customers → Companies*: a business customer with several buyers. You add the company and invite its people by email; each accepts in their own account. Their orders are then made out to the company, with its own name and VAT number. Managers see all orders of the company and keep its people and delivery addresses. Checkout offers those addresses. You can start an order for a company from its page. Everything that names someone is stored encrypted. Nothing changes for a shop without companies. See [docs/business.md](docs/business.md). *Migration 0085.*
- **Catalogs: products and prices per company.** *Discounts → Catalogs*: choose the products a company's buyers see, a percentage off, a price of its own for any item, quantities per product and a smallest order. Pick the catalog on the company's page. A price rule can be for one catalog, and codes and other discounts apply only where the catalog allows them. A product can also be *for companies only*: nobody else finds it. In the product CSV and the Admin API as `company_only`. See [docs/business.md](docs/business.md#catalogs). *Migration 0086.*
- **Payment terms: a company pays later.** On the company's page, enter the days it has to pay, and optionally the most it may owe. Its buyers can then choose at checkout to pay by the due date. The order ships like a paid one, and they pay it in Bitcoin from the order page, at that day's rate. The buyer and the company's address for invoices get reminders before and after the date; *Orders* has the tabs *Payment due* and *Overdue*. You can change the date, take something off, or put an order you created on terms. It counts as a sale when it is paid; the VAT report lists unpaid ones apart. Off until you give a company terms. See [docs/business.md](docs/business.md#payment-terms). *Migration 0087.*
- **The buyer's own order number.** Buyers of a company can enter it at checkout. It is on the order, the emails and the printed invoice, and the Orders search finds it.
- **If a program of yours treats the status `paid` as money received:** an order on payment terms has that status before it is paid. Check `balance_due_cents`, or use the webhook `order.paid`, which is sent only when nothing is left to pay. New webhook event `order.on_terms` (an endpoint for all events gets it too); new order fields `terms_days`, `due_at`, `taken_off_cents` and `po_number`. The buyer's details of such an order are kept until it is paid or cancelled.
- Admin API orders have `company_id`, webhook orders have it when there is one, and the orders CSV has four new columns at the end (`company_id`, `terms_days`, `payment_due`, `po_number`).
- **Fixed: messages on account pages were too pale to read on light shop themes** ("Saved", errors, and the note to confirm an email address).
- **Fixed: account pages scrolled sideways on phones** when they showed a table of orders.
- A customer's number of paid orders on the order page no longer counts one of which only the deposit is paid.
- The most of one item in an order you create or change yourself is now 10,000 (it was 200, and 100 when editing an order request). The products CSV has four more columns at the end (`min_quantity`, `case_size`, `max_quantity`, `company_only`).

## 1.8.0 — 2026-12-28

Made to order: engraving, gift boxes and other extras on a product, pre-orders with a deposit, products that go on sale at a set time, and options, add-ons and theme text in every language you sell in. The new features are off until you set them up.

### Upgrading from 1.7.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migrations `0080` to `0083`** (all additive): run `wrangler d1 migrations apply` **before** `deploy`.
3. **If a program of yours ships orders on the status `paid`:** before you turn on deposits, make it also check `balance_due_cents`. An order whose deposit is paid has that status, and must not ship while the amount is above 0.
4. **If you read a CSV by column position:** two columns were added at the end of the orders CSV, and two at the end of the products CSV.
5. **If you charge VAT and want to take deposits:** an order counts in the VAT report on the day it is paid in full, and deposits received are listed apart. In many countries VAT on a deposit is due when it arrives: ask your accountant first.

### Changes

- **Schedule a product to go live.** A product has a new status, *Scheduled*, with a date and time in the shop's time zone. Until then it is hidden everywhere and can't be ordered; then it goes on sale by itself. *Products* has a Scheduled tab, the product CSV a new column (`publish_at`), and the Admin API a `publish_at` field. Nothing changes for products without a date. *Migration 0080.*
- **Add-ons: engraving, a gift box and other extras.** A product can offer up to 10 things to add, each free or paid and required or not: a text the buyer types, a choice from a list, or a yes or no box. Each piece has its own answers. They show in the cart, on the order, the packing slip, the invoice and the emails, and staff can fill them in on orders, exchanges and at the till. Discounts never lower them. What a buyer types is stored encrypted, erased with their address, and never sent to a webhook or the API. See [docs/selling.md](docs/selling.md#add-ons). *Migration 0081.*
- Webhook and Admin API order items have `addon_cents` and `addons` (names and prices, never the text a buyer typed) when something was added. `line_cents` is still the product alone; `subtotal_cents` includes both.
- **Pre-order deposits.** A pre-order can take a percentage at checkout and the rest when it is ready. The buyer may also pay everything at once. After the deposit nothing can ship until the rest is paid; you ask for it from the order page with a date, the buyer gets an email and one reminder, and pays from their order page. Orders have a new tab, *Deposit paid*. An order with a deposit counts as a sale, in the reports and the VAT report, on the day it is paid in full; the VAT report lists deposits received apart. Off until you set a percentage on a product. See [docs/selling.md](docs/selling.md#pre-order-deposits). *Migration 0082.*
- New webhook event `order.deposit_paid`; `order.paid` is sent when all of it is paid. If a program of yours ships on the order status `paid`, also check `balance_due_cents`, which is there only on orders with a deposit. The orders CSV has two more columns at the end (`deposit_cents`, `balance_due_cents`), and the product CSV one (`deposit_percent`).
- **Translated options, variant names, add-ons and theme text.** In a second language the shop now also shows product options and values, and so variant names, add-ons, details, the text of your theme sections and menus, and the store description in that language. Options and add-ons are on the product's *Translate* page, each word translated once for all products; the theme has a *Translate* page of its own under *Online store → Themes*. *Translate missing text* drafts them too. Buyers read product, variant and add-on names in their language on their order page and in order emails; orders, invoices and exports keep the default language. The cart drawer no longer shows the default language's name for an item added on another page. See [docs/i18n.md](docs/i18n.md#translating-your-content). *Migration 0083.*
- **Docs: help pages for what 1.7.0 added.** Point of sale, stock in several locations, VAT and taxes, reports, shipping labels and live prices, and moving from another shop. Most how-to sections now show an animated walkthrough with numbered steps, which can be paused or enlarged. Menu names and limits that had changed since the pages were written are corrected.
- **Fixed: editing an order said "Not enough stock" while the page showed units left.** With several locations, *Edit order* and *Change items* now show what can ship to that buyer and what is only elsewhere. Editing or reopening an order says when the stock is at locations that don't ship to the buyer's country, as checkout already did. What an order can take has not changed.
- **Fixed: error messages on light shop themes were too pale to read**, and a cart line without a photo squeezed its text into the space of the photo.
- **Fixed: badges, the stock badge and the pre-order note were too pale to read on light shop themes**, and an order's page in the admin could scroll sideways on phones.
- **Fixed: the Products page scrolled sideways on phones**, because of its row of buttons.
- **Fixed: BTC totals on Home ran into the next box** in windows up to about 1,100 px wide and on phones. On phones, the Analytics page no longer scrolls sideways.

## 1.7.0 — 2026-12-27

Sell from more places and to more buyers: stock in several locations, a point of sale for the counter, VAT for businesses in the EU, labels and live prices from parcel carriers, reports, up to 500 variants per product, and an importer for moving from another shop. Everything new is off, or changes nothing, until you set it up.

### Upgrading from 1.6.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migrations `0072` to `0079`** (all additive): run `wrangler d1 migrations apply` **before** `deploy`.
3. **If you use the example `store.config.ts` carriers:** the list is now international. Nova Poshta, Ukrposhta and InPost are still there when you mark an order shipped, below your own; tick them in Settings → Shipping and delivery → Choose carriers to put them first.
4. **If you charge VAT:** an order now keeps the rate and price mode it was placed with, also when you invoice it later.
5. **If you read the orders CSV by column position:** two columns were added at the end.
6. **If you use Bitpify Payments** (called OpenTill before): open Settings → Payments and check the number of confirmations. You can now choose 1 to 6; enter the number the Bitpify Payments dashboard shows.
7. **If you deploy from the Deploy to Cloudflare template:** the note on carriers above applies to its `store.config.ts` too.

### Changes

- **Stock in several locations (off until you add one).** Settings → Locations: a count per location, moves between them, which places sell online and which countries each ships to. An order remembers where its units came from, and a cancellation, return, exchange or edit gives them back there. Buyers are sold only what a location can ship to their country; otherwise the checkout says which item can't be sent (`409 not_shippable`). The first location you add takes over all your stock. *Migration 0073.*
- **Taxes for businesses, and reduced rates (off by default).** Settings → Taxes can offer *Buying for a business* at checkout: a buyer in another EU country whose VAT number the EU's VIES service confirms is sold to without VAT (reverse charge). If the number isn't confirmed, or VIES doesn't answer, VAT is charged and the order goes ahead. Tax classes add reduced or zero rates per country, receipts show the VAT per rate, and there is a VAT report with CSV. This is not tax advice: check your setup with an accountant. *Migration 0074.*
- **Shipping labels and live carrier prices (beta, off by default).** Make labels from a paid order with your own account at FedEx, UPS, DHL Express, InPost (Poland) or Nova Poshta (Ukraine), print them, and cancel them where the carrier allows it. A shipping rate can take its price from the carrier, plus an extra percentage or amount, with your own price when the carrier gives none, or answers in another currency. FedEx, UPS and DHL Express ship from your address to any country; products can hold an HS code and a country of origin for the customs papers, and each of the three has a test mode. Built from the carriers' documentation and not yet tried on a live account: start in test mode, or make one label first. See [docs/carriers.md](docs/carriers.md). *Migrations 0075 and 0079.*
- **Over 140 carriers to choose from.** Settings → Shipping and delivery has a built-in international list with tracking links: tick the ones you use, put them in order, or add your own. Every carrier in the list can be picked when you enter a tracking number by hand. The example shop now starts with international carriers instead of Ukrainian ones; old orders keep their carrier's name and link.
- **Live tracking for FedEx and UPS**, with the same keys as for labels, and for DHL Express.
- **Reports.** Analytics → Reports: sales over time, by product, variant, country, discount and channel, new and returning buyers, and stock, with any dates, a comparison with the period before, and CSV. Profit shows only to staff with *Cost per item*. Owners can get a weekly or monthly summary by email (off by default). *Migration 0076.*
- **Up to 500 variants per product (was 100)**, and 100 values per option. The variants table in the admin has pages, a filter and bulk changes of price, SKU and stock; Inventory has pages too. The admin API accepts bodies up to 256 KB.
- **Import from another shop.** Import (owner only) takes products with variants and images, customers, and redirects from a CSV file, with a preview, column matching and safe re-runs. Old product addresses redirect to the new ones. Passwords can't be moved, and no email is sent. See [docs/importing.md](docs/importing.md). *Migration 0077.*
- **Point of sale (off by default).** A full-screen till at `/admin/pos` for a phone or tablet: search or scan, variants, discount codes, tips and receipts. Paid in Bitcoin through your payment app, with the code on the screen at once, even if you approve online orders by hand. It says *Paid* only by the shop's own payment terms. A new staff permission, *Point of sale*, opens the till and nothing else. See [docs/point-of-sale.md](docs/point-of-sale.md). *Migration 0078.*
- **Changed: an order keeps the VAT terms it was placed with.** An order invoiced later used the rate and price mode set on that day; it now uses the ones from when it was placed. One placed while VAT was off still gets the settings of the day it is invoiced, as before.
- **Fixed: order emails of shops that add VAT at checkout now include it in the total.**
- **Fixed: a shop with more than 100 products with options could fail to load them**, because of a database limit on parameters.
- **Fixed: cancelling a paid order with restock counted returned units twice.** Units that a return already put back, or left out of stock on purpose, are no longer added again.
- **Fixed: saving Inventory from a page opened earlier could overwrite a sale made since.** A count is now saved only if it is still the one the page showed.
- Webhooks carry `vat_relief_cents` on orders sold under reverse charge in a shop whose prices include VAT; `total_cents` is after it came off. The orders CSV has two more columns at the end (`vat_relief_cents`, `channel`), and the conversion rate in Analytics leaves out counter sales.
- **OpenTill is now called Bitpify Payments.** The payment app has a new name and home ([Bitpify/Bitpify-Payments](https://github.com/Bitpify/Bitpify-Payments)); the admin, the docs and the messages use it. Connections, API keys (`otk_`) and saved settings work as before. No migration.
- **Fixed: the shop can name the confirmations Bitpify Payments really waits for.** Settings → Payments offered 0, 1, 2 or 6, which is what BTCPay Server can wait for, so a store that waits for 3 had to show 2 or 6 to buyers. With Bitpify Payments you can now choose 1 to 6: enter the number its dashboard shows. **Check yours after the update.** This needs the app to be saved in Settings → Payments; a shop connected only through the Worker configuration keeps the old choices, and a saved 0 counts as 1, the least Bitpify Payments waits for. Switching to BTCPay Server later turns 3, 4 or 5 into 6. With BTCPay Server nothing changes. No migration.
- **Fixed: the "Invoice failed" alert no longer promises a retry that never comes.** When you approve orders by hand, a failed invoice is not retried, but the alert said another attempt was scheduled. It now says to open the order and try again. Turning on invoices at checkout later no longer sends an invoice for such an order by itself. This covers failures from this update on: an order that failed earlier keeps its retry date until you send its invoice or close it. No migration.
- **An expired order can be reopened with a new invoice.** When an invoice ran out and the grace after it passed (one hour by default), the order closed as Expired and staff could not invoice it again. The page of an expired order now has **Reopen and send a new invoice**: it takes the items from stock again, at the order's own prices and discounts, voids the previous invoice and emails the buyer a new one. If the stock was sold meanwhile, nothing changes and the page says so. If the shipping address was already erased (about an hour after closing), the form asks for it. Not offered when a payment arrived late, the buyer's details were erased, part was paid from a balance, or the order belongs to a subscription or an exchange; the page says why. No migration.
- **Fixed: a second replacement invoice could be a dead one.** With two or more expired invoices of the same amount on an order, a new invoice could reuse the oldest expired one instead of creating a fresh one.
- **Fixed: a replacement invoice gets its own payment reminder.** The reminder went out once per order, so a buyer who had been reminded about the first invoice was never reminded about the next.
- **Fixed: BTC amounts in Analytics fit their boxes.** The Sales and Average order value tiles and the scale of the Sales chart now show at most 4 decimals (0.0124 BTC). Hover a tile or a bar for the exact amount. An amount under 0.0001 BTC shows as `<0.0001 BTC`, not as zero, and the chart scale switches to sats when sales are that small. No migration.

## 1.6.0 — 2026-12-24

Ready for hosting shops for other people, and easier to start: a Deploy to Cloudflare template, setup cards on the admin home, plan limits a host can set, order alerts by email, and retention periods a business can lengthen for its records. A new admin look, a Custom HTML theme section and more theme sections. Two security fixes from the December code review: the store password is stored hashed, and the per-address limits no longer trust a client's `X-Forwarded-For`. There has still been no independent security audit.

### Upgrading from 1.5.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migration `0071`** (`0071_contact_retention.sql`, additive, one column): run `wrangler d1 migrations apply` **before** `deploy`.
3. **If your store is password protected:** within a minute of the update the password is stored hashed and can no longer be shown in Online store → Preferences. Note it before you update. Visitors who had entered it are asked for it once more.
4. **Order alerts now also come by email** to every owner account, through your Resend key. To stop them, set Settings → Notifications → Email alerts to `off`.
5. **Orders that close unpaid now keep the buyer's name and email for 30 days** (sealed) before they are erased. If that does not suit your privacy promise, shorten it in Settings → Privacy & data.
6. A saved *Confirmations before shipping* of 3 to 5 is now shown as 6, which is what the payment app already waited for.

### Changes

- **Security: the online store password is stored hashed.** Online store → Preferences used to keep the password that opens a password-protected store as plain text in the database, so a copy of the database showed it. It is now stored as a peppered PBKDF2 hash, like account passwords, and the Preferences page no longer shows it: the field stays empty and says a password is set; type a new one to change it, or leave it empty to keep it. A password saved before this version keeps working and is replaced by its hash within a minute of the update (by the every-minute job, or when a visitor enters it). Visitors who had entered it are asked for it once more after that. Going back to an older version afterwards leaves the store locked to everyone: save a new password there. No migration.

- **Security: per-address limits read only Cloudflare's visitor address.** Sign-in tries, discount-code guesses, store-password tries, saved checkouts, failed admin API tokens, search and the other per-minute limits count per IP. When Cloudflare's `cf-connecting-ip` header was missing, these took the address from `X-Forwarded-For`, which the client chooses itself (the checkout's bot check and order limits already read only Cloudflare's header). On Cloudflare that header is always set, so this was not reachable, but a request without it could have dodged every limit by sending a new address each time. `X-Forwarded-For` is now read only in local development (`DEV=1` on localhost); elsewhere such requests share one address, so the limits stay closed. No migration.

- **Development only: docs-site build tool updated for a domutils advisory.** The docs site (`website/`) now builds with `css-select` 7 and `domutils` 4.1.2 (was 6.0.0 and 3.2.2), through an `overrides` entry, because svgo (inside Astro) pins the older pair and domutils 3 has six open advisories (GHSA-qx47-vpjg-465w and others). They only matter when untrusted HTML is searched, and the docs build reads this repository's own files, so nothing was exposed. The built site is byte-for-byte the same. Not part of the shop itself. No migration.

- **Email look: a logo in the top bar and a dark style.** Settings → Email templates has a new **Look** card. **Logo in the top bar** shows your logo (a picture on your site, /site/… or /media/…, or an https address) in place of the shop's name. **Colours** can be Light, as before, or Dark: a black page, a dark card, light text and Bitcoin-orange headings. The look applies to every email the shop sends: order and account emails and Bitpify Email campaigns. Only colours inside the email's own styles change, never text you typed. The campaign preview shows the chosen look. Defaults are unchanged (light, the shop's name). No migration.

- **Retention periods can be changed.** Settings → Privacy & data has a new **How long to keep buyer details** card. The defaults are unchanged (30 days after delivery, 60 after shipping with no delivery scan, 30 days for the name and email after an unpaid order closes, 7 days before an expired invoice closes its order, 365 days of access log). A shop that must keep order records for its accounts or taxes can raise each one up to 10 years, or keep delivered and shipped orders until erased by hand (0). Changes are written to the access log. The storefront's privacy line, the pay-info page and the privacy policy template follow the saved values. No migration.

- **Order alerts now come by email.** New order requests, paid orders, payment problems and the other owner alerts are emailed through the shop's own Resend key to every owner account, with no extra setup. Settings → Notifications → **Email alerts** can send them to up to five other addresses instead, or `off` turns them off (changing it needs your password, like the other keys). ntfy and Telegram keep working as optional extra channels. Alerts carry the order id, amount, items and admin link, never buyer details. No migration.

- **Orders that close unpaid keep the buyer's email for 30 days.** When an order request is never invoiced, an invoice runs out or an order is cancelled, retention still erases the address, phone, note, locker id and pickup code about an hour after it closes, but now keeps the buyer's name and email (sealed, as before) for 30 more days, so you can still write to someone whose order slipped through. The order page shows the email and the date it will be erased; **Erase buyer details now** still erases everything at once. Migration `0071_contact_retention.sql` adds one column; run `wrangler d1 migrations apply` as usual. Orders erased before this change stay erased.

- **Settings → Payments: choose the payment app by its card.** The OpenTill and BTCPay Server cards at the top are now the choice itself, in place of a second pair of buttons further down under "Connect or change the app". The note after a successful test is shorter, so its last part (which address to add in OpenTill) is no longer cut off.

- **Development only:** wrangler 4.176.0 (was 4.173.1) and workers-types 5.20261217.1 (was 5.20261210.1). No behaviour change.

- **Admin wording: payments can be OpenTill or BTCPay Server.** The home banner that says checkout is closed, the order-approval hint in Settings and the error shown when no payment app is connected now name both apps instead of only BTCPay.

- **Docs:** the README screenshots, the README hero and four docs-site walkthroughs (sending an invoice, shipping an order, analytics, price breaks) show the new admin look. Same file names, so no page changes. The theme editor, storefront and languages pictures are unchanged, as those screens did not change.

- **New admin look.** The admin now sits on a white panel with rounded corners inside a dark frame. The side menu holds the logo, search, the sections, Settings and the store; the top bar keeps View store and your account. Buttons are near-black and white, tables and cards are lighter, and the setup cards on Home show their pictures in a tile under a centered heading. Bitcoin orange marks the open section, counts, charts and keyboard focus. The sign-in pages show a white card on the dark frame. Only the admin stylesheet changes (`src/views/adminSkin.ts`, loaded after the shared base): storefronts and the theme editor look the same as before. No setting to change, no migration.

- **Fixed: storefront pages could fail with "Something went wrong" on Cloudflare.** The one-time sample-catalog check kept a promise from one request and waited on it in the next, which the Workers runtime refuses. It now remembers only that the check finished. The admin, `/health` and the API were not affected. No migration.

- **Development only:** the lockfile is back in step with `package.json` (workers-types 5.20261210.1), after three Dependabot bumps were merged one after another. `npm ci` works again.

- **Development only: ready for hono 5.** The admin Markdown preview reads its request body with an explicit type, which hono 5's stricter `c.req.json()` needs. No behaviour change. Unit tests now start Miniflare through one helper (`test/miniflare.ts`), so the move to Miniflare 5, which changes how a worker is described, touches one file.

- **Settings: a list of sections on the left.** Every settings page now shows all the sections you can open in a column on the left, with the current one highlighted (on phones, a collapsible list above the page). Users and permissions moved up the list, and no address or permission changed.

- **Setup cards on the admin home** (off unless the `setup_cards` setting is `1`): a "Set up your store" section with up to six cards (add a product, choose the design, connect payments, set shipping rates, set up email, store details). A card disappears once its job is done, the section hides itself when all are done, and the owner can turn it off with **Hide setup**. The `sells` setting (`physical`, `digital`, `subscriptions`, comma-separated; empty = physical) orders the cards and drops the shipping card for a digital-only shop. No migration; see docs/managed-hosting.md.
- **Side menu regrouped:** Subscriptions now sit under Orders; Collections, Inventory, Reviews and Gift cards under Products; Pages, Blog posts and Redirects under a new Content entry; and Themes and Preferences under Online store. Email is now called Marketing. No page or address changed.
- **Plan limits for hosts** (managed hosting, all off unless set): total storage for photos, theme images, fonts and files (`MEDIA_QUOTA_MB`), a lower photo size cap (`IMAGE_MAX_MB`), resizing each photo once at upload to WebP (`IMAGE_UPLOAD_MAX_PX`) instead of per request (`IMAGE_RESIZE_ON_SERVE=off`), and the number of staff accounts (`MAX_STAFF`). A refused upload says how much is used and how much it needs. Self-hosted shops are unchanged.
- When two-step sign-in is required and you have not set it up yet, the red notice now has a **Set it up** link that jumps to the passkey section (the authenticator app is right under it), instead of leaving you to scroll down Settings → Users and permissions.
- **Custom HTML section:** a theme can include a section of hand-written HTML, cleaned on every render by an allow-list (known tags and attributes only; no scripts, forms, iframes or event handlers; images only from the site's own paths; a short list of style properties). Only the owner can save it, like Custom CSS. It can carry the hooks of the shop's own tabs and scrolling row. Not in the default theme.
- **Feature grid: scrolling row and filter buttons:** the feature grid has a new layout, one scrolling row with arrows, and an optional row of filter buttons built from a new *Tag* on each feature. It holds up to 12 features (was 9). Off by default; without script every feature is shown.
- **Code block tabs:** a code block section can now have up to six tabs (for example curl, Node and Python), each with its own Copy button, with arrow-key navigation. With no tabs it works as before.
- **Hero command:** the hero can show one line of code, such as an install command, under its buttons with a Copy button. Empty by default.
- **Light/dark switch:** a theme can show a round switch at the bottom right that swaps the sections to one chosen color scheme and back (a separately styled cart and checkout keeps its own colors). The visitor's choice is kept in their browser. Off by default (Theme → Colors).
- An empty low-stock field now saves 5, the default, instead of 3.
- The barcode hint no longer says digits only, which the shop never required.
- The 1.5.0 notes are corrected: the UCP catalog does not carry backorder ship dates.
- **Confirmations before shipping** is now a choice of 0, 1, 2 or 6, the counts the payment app can wait for. A saved or configured 3 to 5 already waited for 6; the shop's pages and emails now say 6 too.
- The invoice form names the order's currency instead of euros.
- The Pay with Bitcoin page says the shop will get in touch to return an overpayment, and the payment issue page reminds the owner that nothing is sent back by itself.
- Docs: the owner-lockout recovery command named a wrong column in the 1.5.0 notes. Use the corrected one, which also removes old recovery codes (see *Staff and sign-in* in the docs).
- **Docs site** (`website/`): a help center and developer documentation for 1.5.0, built with Astro Starlight. Not published yet.

- **Deploy to Cloudflare template:** the form asks only for the six generated keys. The shop saves its address when the owner account is created; the sender is set in the admin and the Turnstile keys in the Cloudflare dashboard. Controlled by `SETUP_AFTER_DEPLOY=1`, which is off everywhere else.
- Every page now starts with `<!DOCTYPE html>`, so browsers lay it out in standards mode instead of quirks mode.
- Storefront pages without the bot check now enforce Trusted Types: the browser refuses HTML written from strings there.
- Docs site: `css-what` is pinned to 8.1.0 or later, which closes three advisories in a build-time dependency. The shop does not use it.
- Docs site: animated walkthroughs of invoicing, shipping, price rules, languages, the theme editor and analytics, with a still picture for visitors who reduce motion.
- CI: `github/codeql-action` `init` and `analyze` moved to 4.39.6 together, and Dependabot now proposes them in one pull request. Separate bumps failed, because both steps must run the same version.

## 1.5.0 — 2026-12-14

A bigger shop: product bundles, backorders, price breaks and wholesale prices, discounts that combine, store credit and gift cards, exchanges, changes to a paid order, collection filters, custom fields, an admin API, a product feed, a contact form and header sub-links. Anything that handles money or opens access is off until you turn it on or set it up. The money features have not had an independent security audit.

### Upgrading from 1.4.1
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migrations `0058` to `0061` and `0065` to `0070`** (all additive): run `wrangler d1 migrations apply` **before** `deploy`. The numbers 0062 to 0064 are unused.
3. **Cloudflare rate limit:** if you added the WAF rule from README step 6 (*After the first deploy*) and will use the contact form, add `/contact` to it.
4. **If your own tools read the data:** the orders CSV has new columns `discounts` and `tender_cents`; `order.*` webhooks can carry `tender_cents`, backorder details and, on bundle lines, `components`; the product CSV has a new `backorder_date` column.
5. **Discounts** you already have keep behaving as before until you let them combine.

### Added
- **Product bundles.** A product can be a fixed set: set quantities of other products or variants, sold at its own price (*Bundle* on the product page). It has no stock of its own; what is available is what its items allow, a sale reserves the items, and cancelling, expiry, returns, exchanges and restocking give them back. The product page lists the contents, and packing slips list what to pick. Each order records the items as they were, so editing a bundle later never moves the wrong stock. A bundle weighs its items together unless you give it a weight. Not supported: choosing your own items, a bundle inside a bundle, digital products, gift cards, pay what you want, subscriptions, pre-order items, draft items, and returning a single item of a bundle. Making a product a bundle sets its own stock count to 0. The admin API shows `bundle_items` on a bundle and `components` on an order's bundle lines, `order.*` webhooks carry `components` too, and the product CSV leaves a bundle's quantity empty (bundles are set up in the admin, not in the file). Nothing changes until you make a bundle. **Migration `0070`** (`0070_bundles.sql`, additive): run `wrangler d1 migrations apply` before `deploy`.
- **Backorders (off until you set a ship date).** *Admin → Inventory* (and a new product CSV column, `backorder_date`) takes a date per product or variant: buyers can then keep ordering it at zero stock, and the ship date is shown on the product page, in the cart, at checkout, on the order page, in order emails and to staff. Stock never goes below zero: an order line records how many units were backordered and the date promised, and new stock is set aside for waiting orders first (paid orders, then oldest). A date in the past turns it off. The web checkout refuses a backorder whose date the buyer was not shown. The items of a paid order with a backorder can't be changed. The product feed reports `backorder` with an availability date, and the admin API and `order.*` webhooks carry it too (the UCP catalog reports the `backorder` status without the date). A bundle never backorders: it sells only what its items have in stock. Items without a date behave as before. **Migration `0069`** (`0069_backorders.sql`, additive: new columns and two small tables): run `wrangler d1 migrations apply` before `deploy`.
- **Quantity price breaks and wholesale prices (Discounts → Price rules).** A rule lowers the price of all products, some collections or some products from a quantity up, as a percentage off (or a set price each, for one product), for everyone or for the customers in one saved segment, with an optional minimum order. Rules can use up to 5 different segments. A segment price needs a signed-in account with a verified email. Where several rules fit, the buyer gets the lowest price; rules don't add up. Each rule says whether discount codes can be used on top. The saving is listed in the cart, at checkout and on the order like a discount, and the product page shows the breaks. Pay-what-you-want, gift card and subscription lines keep their normal price, and so do staff-created orders. As with any discounted order, the items of a paid order that got a rule can't be changed. Nothing changes until you add a rule. **Migration `0068`** (`0068_price_rules.sql`, additive): run `wrangler d1 migrations apply` before `deploy`.
- **Product feed for shopping services (off by default, Online store → Preferences → Product feed).** `/product-feed.xml` in the common RSS 2.0 product feed format: active products with a picture, one item per variant, prices in the store currency, real availability, full picture and product addresses. Nothing while the store is password protected or suspended; rate limited and cached for a minute. Some shopping services require at least one conventional payment method and may reject a Bitcoin-only shop, so acceptance is not guaranteed. No migration. See [docs/product-feed.md](docs/product-feed.md).
- **Change the items of a paid order.** Before anything has shipped, the owner can add, remove or swap lines (*Change items* on the order page) with a price preview. A cheaper result applies at once and the difference is owed to the buyer, to be refunded as usual. A dearer one holds the extra stock and sends the buyer a second Bitcoin invoice for the difference; the items change when it is paid, the order cannot ship before that, and an expired or cancelled invoice leaves the order as it was. A payment of another amount never applies the change: it is listed under Payment issues, and the owner can still drop the change. An order with a discount cannot be changed. See [Changing a paid order](docs/selling.md#changing-a-paid-order) for what else is refused. **Migration 0067** (additive): run `wrangler d1 migrations apply` before you deploy.
- **The printed invoice shows what a balance paid.** When store credit or a gift card paid part or all of an order, the invoice lists each under the total, then the amount paid (or still to pay) in Bitcoin. No migration.
- **Admin API (off until you turn it on, Settings → API access).** For your own programs: read and change products and stock, read orders without any buyer data. Tokens are scoped by area (read, or read and write), expire after 7 to 365 days, are shown once, stored only as a hash, can be revoked, and are rate limited; every request and every change is logged. Making one is the owner's, with the password each time. It cannot reach settings, staff, secrets, customers, refunds, store credit or gift cards. See [docs/api.md](docs/api.md). Migration `0066_api_tokens.sql` is additive: `wrangler d1 migrations apply`, nothing else.
- **Custom fields.** The owner defines typed fields (text, long text, number, yes/no, date, web address) for products and collections under *Settings → Custom fields*. Staff fill them in on the product or collection page, the storefront lists them there (or a theme section, *Custom field*, places one), and product fields are columns `field:<key>` in the product CSV export and import. Nothing changes until you add a field. **Migration `0065`** (`0065_custom_fields.sql`, additive): `custom_field_defs` and `custom_field_values` tables; run `wrangler d1 migrations apply` before `deploy`.
- **Collection filters.** The shop and collection pages can be filtered by price range and by product options (size, colour and so on), next to *In stock only* and sorting. A product with variants is listed only when one variant passes every filter. Filtered lists are links, work without JavaScript and are not indexed by search engines. The collection grid's *Show filters* setting hides them. No migration.
- **Stacking discounts.** Each discount now says which others it may combine with: product discounts (amount off products, buy X get Y), order discounts and free shipping. Two discounts apply together only when each allows the other. Product discounts come off first, at most one per cart line; order discounts are worked out on what is left; the total never goes below zero. A shopper can enter up to 5 codes, automatic discounts take part, and the order gets the allowed set that saves the most. Every discount an order got is listed in the cart, at checkout, on the order page, in order emails, on printed invoices, in the admin and in the orders CSV (a new column, `discounts`). **Migration 0058** (run `wrangler d1 migrations apply` before deploying): existing discounts are marked so they behave as before, one amount discount plus free shipping. The preview and order requests also accept `codes` / `discountCodes`; the single `code` / `discountCode` still works. Recovered checkouts record all the codes entered.
- **Exchanges in returns.** A shopper can ask for a refund or an exchange, and staff can set up an exchange on any shipped order (*Returns → Exchange*): pick what comes back and what goes out instead, check the price, confirm. The replacement is an order of its own, so its stock is held at once, it ships with its own tracking, and returned items can be restocked when you mark them received. Equal value ships free. A cheaper replacement leaves the difference to refund on the original order. A dearer one is invoiced for the difference in Bitcoin and can ship only once paid; if the invoice runs out, the stock goes back after the usual grace period and the exchange is cancelled. If you cancel a replacement whose difference was already paid, refund that payment in BTCPay, as for any cancelled paid order. What an exchange uses can no longer be refunded on the original order. Only the owner can waive a price difference, or confirm an exchange with nothing to pay (that replacement can ship before the returned items arrive). Migration `0059_exchanges.sql` (additive: run `wrangler d1 migrations apply` as usual).
- **Store credit (off until you turn it on, Settings → Store credit).** A balance per customer account with a verified email, in the store currency, kept in an append-only ledger. The owner adds it on the customer's page, up to 500.00 at a time; staff with the new *Store credit and gift cards* permission can remove it. Both need a reason (logged). A refund can go to store credit instead of bitcoin (owner, on the order page). The customer sees the balance in their account and ticks it at checkout: it is held when the order is placed, returned if the order is cancelled or expires, and the Bitcoin invoice is only for the rest (at least 1.00; when credit covers everything the order is paid at once, with no invoice). Refunds of an order never exceed what was paid, and the part paid with credit can't be refunded in bitcoin. An order paid partly with credit can't be edited: cancel it and place it again. Deleting an account gives up its credit. **Migration `0060`** (`0060_store_credit.sql`, additive): a `ledger_entries` table, `orders.tender_cents` and `order_refunds.method`; run `wrangler d1 migrations apply` before `deploy`. The orders CSV has a new last column, `tender_cents`; the `order.*` webhooks carry `tender_cents` and a credit refund carries `method: "store_credit"`.
- **Gift cards (off until you turn them on, Settings → Gift cards).** A product with **Delivery** set to *Gift card* has a fixed value (use variants for several). The code (20 characters, 100 random bits) is made and emailed only once the order is fully paid; the shop keeps a keyed hash and the last 4 characters, so nobody, you included, can read it back. Buyers enter it at checkout: it pays part or all of the order, what is left stays on the card, and wrong, spent and disabled codes get the same answer, rate limited. Staff with the *Store credit and gift cards* permission can disable or void a card, or send the buyer a new code. What a card paid is refunded only to that card. An order that buys a gift card is paid in Bitcoin only, gets no discount and no VAT (VAT applies when the card is spent), and can be refunded only for what was voided off its cards. Gift card sales are left out of the analytics sales figures. There is no expiry. **Migration `0061`** (`0061_gift_cards.sql`, additive): a `gift_cards` table and `gift_card` on `products` and `order_lines`; run `wrangler d1 migrations apply` before `deploy`. Don't change `PII_INDEX_KEY` once cards are sold: their codes would stop working.
- **Nested menus.** A link in the header menu can have up to 8 sub-links (one level). On a computer an arrow beside the link opens them, and the link itself still works; on a phone they are listed, indented, in the menu. Add them in the theme editor under *Header → Menu → Add sub-link*. Footer menus stay one level. Existing menus need no change. No migration.
- **Contact form.** A theme section, *Contact form*, for the home page or a page template: make a custom template in the theme editor, add the section, and give your Contact page that template. A shopper sends their name (optional), email and message; it is emailed to the store's contact address with the shopper as the reply address, and **nothing is stored** in the shop. It has a honeypot, the Turnstile check and an attempt limit, answers only while the live theme shows the section, and works in all seven storefront languages. It needs email sending and Turnstile set up. No migration. If you use the rate-limit rule from the install steps, add `/contact` to it.

### Security
- Supply-chain review (2026-12-11): Dependabot now waits 7 days before proposing a new version; the threat model has a supply-chain section and two new operator assumptions (the deploy computer and Cloudflare token, and keeping BTCPay Server updated); the README security list mentions both.
- *Test connection* now reads the BTCPay Server's version (`GET /api/v1/server/info`) and adds a short note: a server older than 2.4.2, the releases used in the August and November 2026 wallet thefts, is shown first and says to update it now; a newer one says to keep it on the latest release; if the key may not read the version, the note says so. It is a note only: an old server is still saved, nothing is blocked, and only a version number Bitpify parsed itself is shown. Nothing changes for OpenTill. Raise `BTCPAY_MIN_SAFE_VERSION` in `src/lib/btcpayConnect.ts` when a newer security fix ships.

### Docs
- README rewritten for 1.5.0: shorter, with the features grouped by what you do with them and a plain statement that there has been no independent audit. How the selling features behave, and what they refuse, moved to [docs/selling.md](docs/selling.md).
- README screenshots: the 26 that show Bitpify's own logo now carry the current Receipt Coin logo in the admin header and the "Powered by" badge, replacing the old mark. The shop pages and the admin pages that run on the demo data were taken again from the current code (`npm run demo`).
- The demo seed (`scripts/demo.mjs`) now adds two collections with two products each, three open payment issues, a draft "New drop" campaign and a transaction explorer link. The collections, payment issues, campaign editor, collection page and Payments settings screenshots are taken from that data, not patched. The Checkout text screenshot is taken again from the current code; it needs no seed data.
- The demo seed also adds three abandoned checkouts (sent through the checkout page's own request), an active subscription on Silver Bar 1 oz bought through the storefront order request with its first payment settled, and a digital product with a PDF, 30 days to download, 5 downloads and 50 fake license keys. The abandoned checkouts, subscription and digital product screenshots are taken from that data, so no README screenshot is logo-patched any more.

## 1.4.1 — 2026-12-08

Security hardening from the internal 1.4.0 audit: three low findings and one bug, no high or medium. One additive migration, and **one manual step: update your Cloudflare rate-limit rule** (below).

### Fixed
- **Edge rate limit and language prefixes (low).** The README's WAF rule for `POST /account/*` did not match the same pages under a language prefix (`/fr/account/login`), so with a second language on, that per-IP limit no longer applied. The rule now matches any path containing `/account/`. **Update your Cloudflare rule** (README, *After the first deploy*, step 6). The Worker's own sign-in throttles key on IP and email, not on the path, and were never bypassed.
- **Language switcher on 404 pages (low).** On an address like `//evil.example` or `/%5Cevil.example`, the shop's 404 page offered a language link to that other site. The switcher now links only storefront pages to themselves, and every other address to each language's home page.
- **Prefixed `POST`s to a language that is off** now get a plain 404 instead of an error.

### Added
- **Monthly limit for machine translation (low: staff could spend the owner's Google credit without a cap).** Every *Translate with Google* button, staff's included, stops at the owner's monthly character limit (default 500,000, Google's free allowance; 0 = no limit), set under Online store → Preferences → Languages → *Translate missing text*. Translate pages show how much is used this month. Characters are reserved before each request and given back if Google fails.

### Upgrading from 1.4.0
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migration `0057`** (`0057_machine_translation_usage.sql`, additive): a `machine_translation_usage` table. Run `wrangler d1 migrations apply` **before** `deploy`.
3. **Cloudflare rate limit:** if you added the WAF rule from README step 6 (*After the first deploy*), change its `/account/*` match to *path contains `/account/`*, so it also covers `/fr/account/…` and the other languages. The README has the full expression.
4. **Machine translation:** the new monthly limit starts at 500,000 characters (Google's free allowance). If you translate more than that a month, raise it under Online store → Preferences → Languages → *Translate missing text*.

## 1.4.0 — 2026-12-08

A multi-language storefront. Sell in English plus French, German, Spanish, Portuguese (Portugal), Italian and Ukrainian, each language under its own addresses (`/fr/shop`). Translate your own products, pages, blog and policies by hand or with Google Cloud Translation, and shoppers get their emails in their own language. Extra languages stay off until you turn one on in Online store → Preferences → Languages. Read [docs/i18n.md](docs/i18n.md).

**The six languages other than English are beta:** Claude drafted them, and no native speaker has checked them yet. Have a speaker read your checkout, emails and policies before you rely on one.

### Upgrading from 1.3.x
1. `git pull && npm ci`, then `npm run upgrade:check`.
2. **Migration `0056`** (`0056_translations.sql`, additive): a `translations` table and a nullable `orders.lang` column. Run `wrangler d1 migrations apply` **before** `deploy`. Older orders keep `NULL` and read as the default language.
3. **`nodejs_compat`**: Bitpify now needs `compatibility_flags = ["nodejs_compat"]` in `wrangler.toml`. Bitpify's examples and the Deploy template have it, and `upgrade:check` warns when it is missing. Without it the build stops, and the running version stays up.
4. **What changes on a shop that stays English-only:**
   - English emails have small wording tidy-ups (part 5).
   - An address starting `/en/…` moves to the plain address.
   - Addresses under another language's prefix (`/fr/…`) keep working as before, including redirects.
5. An email you reworded in Settings → Email templates keeps your wording in every language. To have it translated, leave it as built.

### Added: languages (part 1 of 1.4.0)
- **Online store → Preferences → Languages**: choose the default language and the other languages to sell in, and whether a language switcher shows at the bottom of every page. Off until the owner turns a second language on. Read [docs/i18n.md](docs/i18n.md).
- **Addresses:** the default language keeps every current address; each other language gets its own under a prefix (`/fr/shop`). The admin, the API, media and webhooks never take one. An address under a language that is off is routed as typed, so redirects from a previous shop (`/de/…`) keep working; `/en/…` on an English shop moves to the plain address.
- **Search engines:** `hreflang` alternates on every storefront page, a sitemap entry per language with `xhtml:link` alternates, canonical links in the page's language, and `<html lang>`.
- **Translated:** the shop text Bitpify writes on the main shopping path (layout, product, collection, search, cart, cart drawer, checkout, order received, *How paying with Bitcoin works*, built-in theme sections) and the cart and checkout script's messages. Prices and dates use the language's formats.
- **Translated (part 2):** the customer account (sign-in, sign-up, two-step sign-in, profile, addresses, orders, subscriptions, newsletter), the order status page, review pages and form, the password page, blog meta text, the not-found page, and order badges. Account, password and review pages now show in the page's language instead of English.
- **French** is the first language, as a draft to be checked by a native speaker.
- Cached pages are kept per language.

No migration in this part: the new settings have defaults. The release's migration, `0056`, came with part 3.

**Upgrade note** (also step 3 of *Upgrading from 1.3.x* above, which lists every step for the release): Bitpify now needs the `nodejs_compat` compatibility flag (`compatibility_flags = ["nodejs_compat"]` in `wrangler.toml`). Bitpify's examples and the Deploy template have had it since 1.0, but nothing used it before: if your own config lacks it, add it before deploying, or the build stops (the running version stays up). `npm run upgrade:check` warns when it is missing.

### Added: translating your own content (part 3 of 1.4.0)
- A **Translate** button on every product, collection, page, blog post and policy, and on each blog, while a second language is on. One form per language, with the default language's text under each field. An empty field shows the default language's text.
- A page in another language shows the translated names, descriptions, titles and text, and search there finds the translated names. Automated collections still match on the default language's names. Order lines, the admin, the API and emails keep the default language.
- Your own pages, blog posts and policies are listed in every language again (hreflang links and sitemap alternates).
- Orders record the language of the checkout page, for translated emails later.
- Translations need the permission of the item's own page and are logged. Deleting an item deletes its translations.
- Not yet: product options and variant names, cart-drawer line names looked up from another page, and theme section text.

**Migration `0056` (`0056_translations.sql`)**, additive: a `translations` table and a nullable `orders.lang` column. Run `wrangler d1 migrations apply` before deploying.

### Added: machine translation (part 4 of 1.4.0)
- **Google Cloud Translation**, off until the owner saves an API key in Settings → Notifications & integrations (new *Translation* card). The key is stored like the other integration keys: encrypted, owner only, password confirmation, never shown again, logged.
- **Translate with Google** on each Translate page fills the empty fields of one item in one language, with the character count and Google's price shown first. A tick box redoes machine translations nobody has approved yet. A translation someone wrote or approved is never replaced.
- **Translate missing text** (owner only, linked from Preferences → Languages): drafts of everything not yet translated, one language at a time, up to 100,000 characters a press.
- Machine translations are marked on the Translate page until someone changes them or ticks *approve*. Saving the form leaves the other machine translations as they are. A new setting, **Show machine translations only after someone approves them**, hides unapproved drafts from the shop (off by default).
- Only the shop's own text is sent to Google: never customer data, orders or emails. Markdown, links, code and line breaks come back as they were sent. The key travels in a header, never in an address or a message.
- No migration.

### Added: more languages and translated emails (part 5 of 1.4.0)
- **German, Spanish, Portuguese (Portugal), Italian and Ukrainian**, next to French. All six are **beta**: drafted by Claude, not yet checked by a native speaker, and marked beta in Preferences → Languages.
- **Emails in the shopper's language.** Order emails use the language of the checkout page the order came from, and orders from before this release use the default language. Account emails use the language of the page the shopper was on. Cart reminders, subscription notices and newsletters use the default language. Numbers and dates follow the email's language.
- An email you reworded in Settings → Email templates keeps your wording in every language. Staff emails stay in English.
- Shoppers' security notices (password, email or two-step sign-in changed) are now translated too.
- Not yet: product options and variant names, cart-drawer line names looked up from another page, and theme section text you wrote. These follow in 1.4.1.
- No migration: the order language column came with part 3.
- English email wording was tidied while it moved into the catalogues: typographic apostrophes, and the paid email now says "1 license key is on the way: we’ll email it shortly." (was "1 license key(s) will follow by email.").

### Fixed
- **Claude review on large pull requests**: the review stopped with `max_tokens` before writing anything usable. The output budget is now 32k tokens (at most about $0.32 of output, plus up to about $0.20 of input, a review). A new file is sent once, as its diff, not again as a whole file, and translation catalogues are sent as diffs only. The model is asked for findings only, in under about 1,500 words. No migration.

## 1.3.1 — 2026-12-08

A security release: a signed-in staff member could reach owner-only actions (refunds, marking paid, erasing an order, deleting a customer) and export without the *Export* permission. Upgrading from 1.3.0 is recommended for every shop with staff accounts. No migration: `wrangler d1 migrations apply` has nothing new to run.

### Security: staff permissions
Found in an internal review. Each issue needed a signed-in staff member; no outside visitor could use it.
- **An escaped admin URL was checked as one path and run as another.** The permission check read the raw address (`/admin/orders/<id>/%72efund`), while the router ran the decoded one (`/refund`). A staff member with *Orders* could therefore refund, mark paid, erase or delete a customer, and export without *Export*. Every admin check now reads the path the router runs, and a path still escaped after decoding is refused.
- **Payment issues:** refunding and *Accept and mark paid* are now owner-only, like refunds and *Mark paid* on the order page. Staff still see the issue and can mark it resolved.
- **Create order → Already paid** is now owner-only, and the option is hidden for staff.
- Hardening:
  - the newsletter form's return address must be this exact origin, not just start with it;
  - links starting `/\` are refused in Markdown, flash messages, redirect targets and store-config links.

### Fixed
- **Draft release**: publishing a draft pushes its tag, which started the workflow again and failed on the existing release, leaving a red run after every release. On a tag push it now sees the release already exists and stops without an error. A manual run for an existing version still fails, as before. No migration.

## 1.3.0 — 2026-12-08

Page caching for the storefront and a read-only catalog for AI shopping agents (UCP), both off by default; `npm run upgrade:check` before an upgrade; release drafts from the CHANGELOG; and an accessibility pass that makes muted text readable on every colour scheme and the theme editor usable from the keyboard. No migration: `wrangler d1 migrations apply` has nothing new to run. Two new dev dependencies for the tests (`ajv`, `ajv-formats`): run `npm ci`.

### Added: page caching for the storefront (off by default)
- **Online store → Preferences → Page caching** keeps a short-lived copy of public pages in the Workers Cache API, so a repeat visit skips the theme, catalog and page reads. Off until the owner turns it on; each copy is kept 60 seconds by default (10 to 600). Read [docs/html-caching.md](docs/html-caching.md) before turning it on.
- **Only anonymous public pages**: home, shop, collections, products, content pages, policies, *How paying with Bitcoin works*, blog index and posts, for a `GET` that returns `200` HTML with no cookie set and only the query parameters those pages read.
- **Never cached**: the admin, customer accounts, cart, checkout, order pages and signed order links, downloads, review links, search, the password page and every page while the store is password protected, `/api`, webhooks, `/health`, a suspended store, the theme editor preview, any request carrying one of Bitpify's cookies (sessions, store password, flash message, sign-in steps) or an `Authorization` header, any method but `GET`, and any response that is not `200`, sets a cookie or is for a signed-in customer. A test fails if the code sets a cookie the check does not cover.
- **Changes show at once**: the cache key holds a version that every admin change, every order placed, cancelled or expired, every restocked return, a shopper rewriting a review and an account deletion replace. Clock-only changes (a scheduled post, a dated discount) show within one cache time. Turning caching off, password protection and suspension take effect on the next request. A deploy that changes the stylesheets or `CORE_VERSION` uses new keys.
- **BTC prices**: a cached page is kept no longer than the BTC rate it shows stays fresh, and is not stored while the rate is being refreshed, so it never shows an older rate than an uncached page would.
- Browsers are still told to keep nothing (`no-store`). Pages that used the cache carry `x-bitpify-cache: hit` or `miss`. The Cache API works on a custom domain or route, not on `workers.dev`.
- No migration: the three settings are rows in `cms_settings`. Nothing changes for a store that leaves it off, apart from one small settings write when stock or admin data changes.

### Added: catalog for AI shopping agents (UCP, off by default)
- **AI shopping agents** can search and read your catalog through the [Universal Commerce Protocol](https://ucp.dev) (version 2026-08-25): the profile at `/.well-known/ucp`, and catalog search, lookup by product or variant id, and full product detail with option selection. Turn it on in Online store → Preferences → *AI shopping agents*. See [docs/ucp.md](docs/ucp.md).
- Read-only: no cart, checkout or payment through UCP; agents send buyers to the product page. Agents see what any visitor sees: active products, prices in the store currency (BTC-priced products at the current rate, left out while there is no rate) and whether each item is in stock. Pay-what-you-want products are left out. Nothing while the store is password protected.
- Requests need the `UCP-Agent` and `Request-Id` headers and are limited per IP. No migration.

### Added: upgrade check
- **`npm run upgrade:check`** shows, before you upgrade, the version running at your shop (from `/health`, when `CORE_VERSION` is set), which migrations `wrangler d1 migrations apply` will run, and the release notes you are crossing. It only reads. It stops (exit 1) when the database is ahead of your checkout or a migration needs a manual step, marked by a `-- upgrade:` line in its header. A test keeps every 1.x migration free of such steps. See README → Upgrading.

### Added: release drafts from the CHANGELOG
- **Draft release** workflow (Actions, or a pushed `v<version>` tag): drafts the GitHub release from that version's CHANGELOG section with the sign-off every release carries. It checks that `package.json` says the same version and refuses to replace an existing release. Publishing stays a person's click, which also starts the deploy-template sync. See CONTRIBUTING → Releasing. No migration.

### Fixed: accessibility pass (contrast, focus, keyboard)
- **Muted text is readable on every colour scheme.** The storefront's secondary and muted text (prices' "from", hints, footer, policy links, notes) was mixed at a fixed strength and fell to about 3.4:1 on the built-in schemes and 2.8:1 on *Bitcoin orange*, under the WCAG AA minimum of 4.5:1. The shades are now computed per scheme and raised until they reach 4.5:1 on the background and on all three panel shades, also for colours you pick yourself. Your colours themselves don't change. No migration.
- **Light scheme: a darker orange (`#b45309`)** for buttons and links in new themes, so white button text and orange links reach 4.5:1 (they were 3.2:1 and 3.0:1). A theme you already have keeps its colours: to adopt it, set the *Light* scheme's accent to `#b45309` in Online store → Customize → Theme settings → Colors → Color schemes.
- **Theme editor**: dialogs move focus inside, keep Tab inside, close on Escape and return focus; menus open on their first item, move with the arrow keys and close on Escape. Its muted text is lighter (4.6:1 or more), and links and buttons show a focus ring.
- Tests: `test/contrast.test.ts` holds every built-in scheme and the admin and editor palettes to 4.5:1 (axe in the end-to-end run has no layout, so it could not), and `test/a11y-static.test.ts` checks focus rings, tab order and modal dialogs. A screen-reader run (NVDA, VoiceOver) still needs a person.

### Fixed
- **Tests**: the sealed-secret test changes a byte of the authentication tag for certain. It wrote `AA` over the end, which left the value unchanged when the last tag byte was already 0, so about 1 CI run in 256 failed for no reason.

## 1.2.0 — 2026-12-08

A privacy shipping kit (pickup with a hidden address, parcel lockers, phone per zone), pay what you want and tips at checkout (both off by default), theme editor gaps, and a fix for the cut-off end-to-end report in CI. Two additive migrations, `0054` (`0054_privacy_shipping.sql`) and `0055` (`0055_pay_what_you_want.sql`): run `wrangler d1 migrations apply` before deploying. The orders CSV gains two last columns, `shipping_kind` then `tip_cents`: update any import that reads it by position.

### Fixed
- **Tests**: the end-to-end runner waits for its report to be written before it exits. In CI the report was cut off at 64 KiB, which hid the summary line and any failed check after that point, so a red run showed no cause.

### Added: privacy shipping kit (pickup, parcel lockers, phone per zone)
- **Pickup rates.** In Settings → Shipping a rate can be *Pickup*, with an area, a pickup address and optional instructions. Before payment the buyer sees only the area you write ("De Pijp, Amsterdam"). Once the order is paid, the address and instructions are on the buyer's order page (the signed order link) and in the payment email. Before that they are in no storefront page, API or checkout response, webhook, order export, abandoned-checkout email or structured data: the zones and quotes the checkout reads never load them, and only the paid order page and the paid email read them.
- **Pickup orders collect no street address** (one sent anyway is dropped) and get a six-character pickup code, unique per order. The buyer sees it once the order is paid; staff see it on the order page and can find the order by typing the code in the Orders search. The code is sealed with the buyer's details; only its keyed hash is stored, to keep codes unique.
- **Pickup status** reuses the fulfilment states: paid is *Preparing for pickup*, **Ready for pickup** (a new button on the order page, optionally emailing the buyer) is the shipped state without tracking, and *Mark as picked up* is delivered. The order page says which, with a Ready for pickup / Picked up step.
- **Locker or parcel shop rates.** The buyer types the locker or parcel shop id instead of a street address. It is sealed like the address, shown to staff and to the signed-in buyer, and not on a forwarded order link.
- **Phone per zone.** A shipping zone can make the phone optional or not ask for it, on top of the store-wide setting in Checkout text. A zone can only ask for less, never more.
- An order with no rate picked always gets the cheapest rate that ships to an address: a pickup or locker rate is used only when the buyer picks it. Pickup and locker rates are not offered when the cart has a subscription (the checkout leaves them out, and an order that names one is refused), and renewals use only address rates.
- The order export (CSV) gains a last column, `shipping_kind`.
- **Erasure.** The pickup code and the locker id are erased with the rest of the buyer's data, on the existing schedule (30 days after pickup or delivery, 60 after "ready" without a pickup, an hour after an unpaid order closes, or by hand).
- **Migration 0054** adds columns with defaults that keep today's behaviour: `shipping_rates.kind`, `pickup_area`, `pickup_address`, `pickup_instructions`; `shipping_zones.phone`; `orders.shipping_kind`, `shipping_rate_id`, `pickup_code_idx` (with a unique index where set). It is additive and applies with `wrangler d1 migrations apply`; run it before deploying this code. Nothing is backfilled: existing rates ship to an address, existing zones follow the store setting.
- Not in this change: staff-created orders (Create order) stay address orders. A pickup order whose rate is later deleted tells the buyer to ask the shop where to collect it.

### Added: theme editor gaps
- **Layered showcase**: a "Picture motion" setting with the same choices as Image with text (none, zoom, grow, drift, float), none by default. The section now clips with `overflow: clip` instead of `hidden`, so scroll-linked animations on the pictures are no longer stopped.
- **Blog posts**: a "Layout" setting, Grid (the default) or Carousel: one row of posts that scrolls sideways, snaps to each post, can be scrolled with the keyboard, and never moves on its own.
- **Panel**: a "Panel" box on the content sections (rich text, featured products, collection list, image with text, blog posts, multicolumn, collapsible content, email signup, feature grid, logo list, stats, pricing, comparison, code). It puts the content in a rounded, bordered panel and keeps the section's own width (a newsletter or FAQ stays narrow). Off by default.
- **Product cards**: a theme setting "Show the second picture on hover", off by default. It uses the product's second picture, only on devices with a pointer, and swaps instantly for visitors who ask for reduced motion. Products with one picture are unchanged.
- **Email signup**: the email field is now full width when the form stacks on narrow screens.
- No migration.

### Added: pay what you want, and tips at checkout (both off by default)
- **Pay what you want.** Products → a product → Pricing → *Pay what you want*. The price becomes the minimum; a suggested price (what the product page starts with) and a maximum are optional. The product page asks "Name your price", prefilled with the suggestion. Works for products priced in the store currency and in BTC: a BTC-priced product takes the amount in BTC, records the sats the buyer chose, and is invoiced at the rate of the moment like any BTC-priced product. Product cards show "From" the minimum.
- **A minimum of 0 is not allowed.** Every line must cost something: a free line would let anyone hold stock for nothing, and an invoice for nothing cannot be paid in Bitcoin. The lowest minimum is 0.01 (or 1 sat), and a BTC amount must still be worth at least 0.01 in the store currency. With no maximum set, the most a buyer can enter for one item is 1,000,000.00 in the store currency, or 1 BTC.
- **Not combined** with options (variants), a compare-at price or subscriptions: the admin refuses each with a message, and a renewal of a product changed by hand pauses instead of guessing a price. Codes and automatic discounts do not lower a chosen amount (the buyer already named the price); free shipping still applies.
- **Tips at checkout.** Settings → Checkout text → *Tips*: up to three suggested percentages, an optional custom amount, and a cap (largest tip, in percent of the items after discounts; 25% by default). Buyers see "No tip" first. A percentage is of the items after discounts, rounded down. The tip is included in the order total and the invoice, never taxed, never counted towards shipping brackets, and kept within its cap when staff edit the order.
- **The server prices it, never the browser.** The browser sends only the amount it chose: a whole number of minor units, checked against the product's minimum and maximum. Text, fractions, negatives, NaN, missing amounts, amounts on fixed-price lines and anything outside the bounds are refused (400), never rounded or clamped. The reservation batch re-checks the product, so terms changed during checkout roll the whole order back (409). Before any invoice is created or re-created, the stored amounts are checked again; an order that no longer adds up is flagged *Needs attention* and not invoiced.
- **Everywhere the amount goes.** The totals preview, abandoned checkouts and their recovery links carry the chosen amount; the admin and buyer order pages, emails and the printable invoice show "the buyer chose …" on the line and the tip as its own line; the orders CSV gains a last column, `tip_cents` (after `shipping_kind`); webhooks and the account data export add `tip_cents` and, on a chosen line, `chosen_amount` and `chosen_unit`.
- **Refunds** now claim their amount in one statement against what the order was invoiced (tip included) before BTCPay is asked, so two refunds sent at once can never add up to more than was paid. A refusal from BTCPay (an HTTP 4xx) leaves no claim behind. A lost or unclear answer (a timeout, a dropped connection, a 5xx) keeps the amount counted, because BTCPay may have made the refund. After 10 minutes the order page marks it *interrupted*, and the owner can release it once BTCPay shows no pull payment for it.
- Local end-to-end tests read the BTC rate from the mock server (`BTC_RATE_URL` in `wrangler.test.toml`, honoured only on a local-dev request), so the suite no longer depends on mempool.space.
- **Migration 0055** (`0055_pay_what_you_want.sql`) adds `products.pwyw`, `pwyw_suggested`, `pwyw_max`; `order_lines.chosen_amount`, `chosen_unit`, `chosen_min`, `chosen_max`; `orders.tip_cents` (default 0) and `tip_max_pct`; and the `pwyw_guard` table with its trigger. It is additive and applies with `wrangler d1 migrations apply`; run it before deploying this code. Nothing is backfilled: existing products stay fixed-price and existing orders keep their totals. The tip settings live in `cms_settings` and need no migration.

## 1.1.0 — 2026-12-07

Payment apps (OpenTill and BTCPay Server), order approval, invoices held for approval and the Deploy to Cloudflare template (its button is not yet tested end to end). One additive migration, `0053` (`cms_order_meta.invoice_hold`): run `wrangler d1 migrations apply` before deploying.

### Added: Deploy to Cloudflare template and key generator
- **One-click deploy**: `scripts/build-deploy-template.mjs` (`npm run build:deploy-template -- <dir>`) builds the tree for a template repository that the Deploy to Cloudflare button can use: a `wrangler.jsonc` without a fixed database id or domain (first deploy on `workers.dev`, admin behind the Bitpify sign-in), ten form fields, a `deploy` script that applies migrations first, a neutral shop (`deploy/store.config.ts`) that reads its address from the form, and none of this repository's CI, agent rules, tests or test keys. Two-step sign-in is required from the first sign-in (`ADMIN_REQUIRE_2FA=1`), and the form links to the key generator at the exact commit the template was built from. `.github/workflows/deploy-template.yml` publishes it on each release once `DEPLOY_TEMPLATE_REPO` is set. See [docs/deploy-button.md](docs/deploy-button.md).
- **Key generator** (`docs/key-generator.html`): makes the customer-data keys, pepper, order-link secret and setup token in the browser. A browser policy on the page stops it loading resources or making background requests; the form links to the exact commit, which is the real protection. The same formats as `scripts/gen-pii-keys.mjs`, checked against the Worker's own code in a test.
- A test fails if production requires a value the template form does not ask for.

Not yet tested with the real button: see the status note in `docs/deploy-button.md`. No migration. Existing deployments are not affected.

### Fixed: held invoices, after review
- Staff "Email invoice again", the reminder job and subscription "pay renewal" can no longer hand out the payment link of an invoice that is still held; the button is hidden and the route says why.
- When the approved amount adds shipping, the VAT stamped on the order is recalculated for it (it used to keep the figure from the original total), and the invoice record and the order's totals change in one step. Two approvals seen at once adopt it once, and only the one that adopted it emails the buyer.
- The missed-webhook check only keeps polling a held invoice that is still waiting (`New`), and goes oldest-checked first, so expired ones cannot crowd out other open invoices; every poll now records its time (it was only recorded when the invoice passed the shop's checks), so an order that stays stuck, for example after a refused approval, is re-checked every few minutes like the rest and cannot take the same slots every minute; a held invoice flagged *Needs attention* is not polled at all. The VAT of the order is changed in the same step as the amount, using the VAT mode the order was priced with. A renewal whose invoice is held opens the order page, which says the shop has not confirmed it yet.
- No migration.

### Added: invoices held for the owner's approval (OpenTill)
- **What it is.** An OpenTill store can hold each new invoice until its owner approves or declines it in the OpenTill dashboard (for shops that cannot quote the final price, shipping included, at checkout). Bitpify now understands that. Nothing changes for BTCPay Server, for an OpenTill store that does not hold invoices, or for any shop that has not connected OpenTill.
- **While an invoice is held** the order is reserved and shows **Awaiting approval** in the admin and "Waiting for the shop to confirm" to the buyer. The buyer is not given a payment link, no payment clock starts, no reminder runs, and the buyer is emailed "we received your order" instead of an invoice. Checkout keeps the buyer on the order page.
- **When you approve** in OpenTill, the clock starts and the buyer is emailed the invoice once, however many times the approval is seen. **When you decline,** the order is cancelled, its stock goes back on sale, and the buyer gets the existing "order declined" email once.
- **Changing the amount.** You may approve a different amount in OpenTill (to add shipping, say). Bitpify takes the new amount only when it is safe to: the invoice is the one this shop created for this order on this connection, the app says the shop asked for the amount the shop recorded, the currency is the same, the amount is a plain number with at most two decimals, it is not below the value of the goods and not above three times what was asked. The shipping line on the order takes the difference and the timeline records both amounts. If any check fails nothing is adopted and the order is flagged *Needs attention* for a person to look at.
- **Trust.** The approval is read back from OpenTill over the authenticated connection, never from a webhook body, and OpenTill lets only its owner decide (an API key gets 403). A forged webhook cannot approve anything.
- **If nobody decides,** the hold ends in OpenTill, the invoice expires, and the order follows the usual expired-invoice rules (stock is released after the grace period). The buyer page says the order was not confirmed in time, not that a payment was missed.
- **Missed webhooks.** A held invoice is re-checked by the every-minute job for as long as it is held, even past the usual three days.
- **OpenTill is pre-alpha** and by default caps each invoice at 0.01 BTC per store; this change does not alter either.
- **Migration 0053** adds one nullable column, `cms_order_meta.invoice_hold`. It is additive and applies with `wrangler d1 migrations apply`; run it before deploying this code. Nothing is backfilled: existing orders were never held.
- Credit: mrcrypthodl (pull request and code), Claude (co-author).

### Added: payment apps (OpenTill and BTCPay Server, side by side)
- **Settings → Payments → Payment app.** Two apps are offered with equal standing, OpenTill first: **OpenTill**, a watch-only Bitcoin checkout you run on your own Cloudflare account, and **BTCPay Server**. Both speak the same invoice API, so the shop talks to either through the same client. Nothing changes for a shop that already uses BTCPay: with no saved choice, the API key says which app it is (`otk_` is OpenTill), and a BTCPay key keeps everything exactly as it was.
- **Per-app checks.** An OpenTill API key (`otk_…`, which may contain `_` and `-`) and store id are checked by their own rules; BTCPay's rules are unchanged. A key made with only "modify invoices" now passes the test, because that permission includes creating and viewing invoices in both apps' permission lists (OpenTill documents it; BTCPay follows its own permission tree). A permission scoped to another store still grants nothing.
- **Connection test for OpenTill** says "OpenTill" in its messages and reports whether this shop's address is on OpenTill's list of return addresses (when the key may read it). A missing address is a note, not a failure.
- **Return addresses.** If OpenTill refuses the shop's return address because the owner has not listed it, the invoice is now created without the return link instead of failing, and the order's timeline says what to add. Any other error still fails as before.
- **Refunds.** OpenTill never holds your funds, so refund buttons are not shown for it and the refund functions say to send the refund from your own wallet. BTCPay refunds are unchanged.
- **OpenTill is pre-alpha.** Its own status notice applies, and by default it caps each invoice at 0.01 BTC per store. Bitpify does not change either.
- **Switching app** needs the new app's server address, store id, API key and webhook secret, the owner's password and the authenticator step-up, like any other change of where buyers pay. The logs and the email to every owner now say "payment app connection".
- The admin order page names the app in use ("OpenTill invoice", "Create OpenTill invoice").
- Not in this change: holding invoices for approval inside OpenTill (see the entry above). Event-log texts that say "BTCPay" are unchanged. No migration.
- Credit: mrcrypthodl (pull request and code), Claude (co-author).

### Added: approve or decline each order by hand (off by default)
- Turning off **Settings → Payments → Create the BTCPay invoice at checkout** (`payment.autoInvoice: false`) now means a complete "approve by hand" flow. Nothing changes while the setting stays on, which is the default.
- **Checkout works before a payment app is connected.** With the setting off, the shop takes order requests even when BTCPay is not set up; the checkout page no longer says the shop isn't taking orders. It still needs the database, `ORDER_LINK_SECRET` and `PUBLIC_URL`.
- **The buyer is emailed at once.** "We received your order" goes out as soon as the order is reserved, instead of after 10 minutes. It is sent once per order: the every-minute job skips an order that already has it. A mail failure never fails the order and shows on its timeline.
- **Approve or decline in Orders.** On a request without an invoice, *Approve: quote shipping & send the invoice* is the existing invoice action under a clearer name, and it says what to do when BTCPay is not connected yet. New **Decline order** cancels the request, puts the stock back on sale and emails the buyer, with an optional note from you. It works only before an invoice exists, so a second click sends nothing.
- **New email template "Order declined"** under Settings → Email templates, reworded like the others. The note you type is added under the text and escaped.
- Requests nobody decides on expire after the existing *Unpaid order requests* setting (48 hours by default).
- Threat model: one new row for order requests taken before a payment app is connected. No migration.
- Credit: mrcrypthodl (pull request and code), Claude (co-author).

### Fixed: code-scanning findings
- `newId` now uses rejection sampling, so every character is equally likely (the old `byte % 62` favoured the first characters slightly).
- The heading-slug helper in the Markdown renderer no longer tries to strip tags first. The id only ever keeps `a-z`, `0-9` and `-`, so nothing needs stripping. A heading that contains literal HTML now gets those letters in its id instead of having them dropped.
- `public/js/shop.js` and `public/js/admin.js` check URLs read from data attributes before using them: http(s) only for the hero video and gallery image, same origin only for admin row links.
- No behaviour change for valid input, no migration.

### Added: CI and CodeQL badges
- The README header shows the status of the CI and CodeQL workflows on `main`.
- No code change, no migration.

## 1.0.0 — 2026-12-02

The first public release, one commit on a fresh repository. The release branch was cut on 2026-11-27; the entries above *Upgrading from 0.4.0* were merged after that and are part of 1.0.0.

### Changed: shorter CLA allowlist
- One account that is no longer used was removed from the CLA allowlist in `.github/workflows/cla.yml` and from the list in CONTRIBUTING. The check stays off until the CLA is in force.
- Changes under `.github/workflows/` run from `main`, so this does not change that PR's own check run.
- No code change, no migration.

### Fixed: README and CONTRIBUTING requirements
- Both said the tests need the `openssl` CLI. They do not: the Access tests sign their tokens with `jose`, and no test or script calls `openssl`. `npm test` and `npm run demo` need a POSIX shell and `curl`.
- README no longer says `npm test` takes about a minute; it takes a few minutes.
- Every other checkable claim in the README was compared with the code (fonts, carriers, migrations, scripts, payment defaults, retry schedule, retention, encryption, webhook headers) and matches.
- No code change, no migration.

### Changed: one logo, Receipt Coin
- Bitpify now has a single logo: a torn paper slip in Bitcoin orange with a coin and the Bitcoin B. It replaces "Coin b" and "Price Tag". New files are in `.github/assets/` (logo for dark and light grounds, the slip alone, one-colour versions, a small-size variant for 48 px and below, app tiles and a favicon). The wordmark is outlined, so no font is needed.
- `.github/assets/BRAND.md` is rewritten as a short brand sheet: colours, the Bitcoin B rule, clear space, minimum sizes, do and don't.
- The admin header, the sign-in page, the browser-tab icon, the "Powered by Bitpify" badge, the README header and the social preview use the new logo. `public/brand/` (the example shop's own logo) is unchanged.
- No migration.

### Removed: the release checklist; roadmap trimmed
- `docs/GO_PUBLIC_CHECKLIST.md` is gone. It was the maintainer's list of GitHub settings for publishing, not documentation for people who run or contribute to Bitpify. The personal-data search it held is now in `CLAUDE.md`.
- README: the contributing section no longer says a signature is asked for today; the CLA is a draft and its check is off.
- README roadmap: the "Shipped since 1.0" list is removed (those features are in Features and below), and trademark registration is no longer listed as a project item.
- No code change, no migration.

### Changed: README rewritten for the open-source release
- **Features** are ten cards of the same size (storefront, theme editor, catalog, payments, orders, shipping and taxes, customers, marketing, security, team and operations) instead of one long cell. Digital products, product reviews, Payment issues, customer segments, the cart drawer, returns, pre-orders and the managed-hosting switches are now listed.
- **Screenshots** are grouped (storefront, catalog and orders, marketing and settings, more of the admin), with twelve new ones: analytics, the theme library, collections, discounts, Payment issues, abandoned checkouts, customers, inventory, shipping, webhooks, digital delivery and a collection page. New pictures are WebP.
- The routes table lists `/collections`, `/pages/<page>`, `/download/<order>/<file>` and `/health`; the migration range runs to 0051; *Shipped since 1.0* is up to date.

No code change, no migration.

### Added: a deployment can bring its own store config (off by default)
- Bitpify now reads `store.config.ts` as the module **`bitpify-store-config`**, the same way it reads extra themes as `bitpify-themes`. A deployment that pins Bitpify can point that name at its own file with a module alias in its `wrangler.toml` (`"bitpify-store-config" = "./my.store.config.ts"`), for example a host that starts each new shop with no sample products and a neutral name.
- Nothing changes for anyone else: the alias in `wrangler.example.toml` points at `store.config.ts`. The unit-test loader and both tsconfigs know the name.
- A deployment's file must have the same shape (`defineConfig`). Details: [docs/managed-hosting.md](docs/managed-hosting.md).

No migration.

### Fixed: the Email card said "Not set" with a Resend key saved
- **Settings → Notifications & integrations**: a group showed "Connected" only when every field was filled, so the optional Resend signing secret kept the Email card on "Not set" even with a working key. Optional fields (that one and the ntfy access token) no longer count.

No migration.

### Added: suspend a store and a health check, for managed hosting (off by default)
- **`STORE_SUSPENDED=1`** closes the shop, checkout, customer accounts and public API with a plain `503` page, and keeps the admin, `/health`, the payment and email webhooks, product images and paid downloads open. Marketing email, automations, review requests and new subscription orders stop; payments and mail for existing orders go on. Nothing is deleted. Details: [docs/managed-hosting.md](docs/managed-hosting.md).
- **`GET /health`** reports `{ok, suspended, version}` (`version` is the optional `CORE_VERSION` variable): `200` when the database answers, `503` when it does not.
- Without these variables nothing changes.

No migration.

### Added: owner claim link and forced two-step sign-in for managed hosting (off by default)
- **`/admin/claim`**: a host that runs stores for merchants invites the first owner with a signed, expiring link bound to the buyer's email, in place of a typed setup token. The link works only while the store has no admin, and is turned on by the secret `ADMIN_CLAIM_SECRET` (32+ characters). Token format and a Node example: [docs/managed-hosting.md](docs/managed-hosting.md).
- **`ADMIN_REQUIRE_2FA=1`**: every staff member needs a passkey or an authenticator app, and the owner cannot switch it off in Settings → Staff. Without it nothing changes: the owner's setting works as before.
- `/admin/setup` behaves as before; both routes now share the code that creates the owner.

No migration.

### Added: webhooks can include the buyer's email (off, per endpoint)
- **Settings → Webhooks → Add a webhook** has a new tick, *Include the buyer's email in order events*. It is off by default and can only be chosen when the webhook is added (remove it and add it again to change it). Existing webhooks are unchanged.
- An opted-in endpoint gets `data.buyer.email` on order events. The email is read from the sealed order when the event is sent and is signed with the rest of the body. It is never written to the stored delivery, so the delivery log still holds no buyer data.
- If the buyer's details have been erased by then, the event still goes out with `"buyer": { "email": null }`.
- Names, phone numbers, addresses and notes are never sent. Test pings never carry a buyer.
- Meant for a system you run, such as a managed-hosting provisioner that must know who to invite. Access log and the endpoint list say which webhooks send the email.

Migration: `0051_webhook_buyer_email` adds `webhook_endpoints.include_buyer` (default 0). Plain `wrangler d1 migrations apply`.

### Added: Product reviews with verified buyers (off by default)
- **Settings → Product reviews** turns them on. While off, the storefront shows no review section, stars, structured data, review form or review links, and the review routes answer 404. Saved reviews are kept.
- **Product reviews section** for the product template: average, stars, the newest reviews (10 at a time, with older pages), and the form. Existing themes get it once, under the product, and it draws nothing until reviews are on. Removing it in the editor sticks.
- **Stars** under the product name and on product cards. **`aggregateRating` and up to 5 `review` entries** go in the product's structured data. All of it counts approved reviews only.
- **Moderation**: Products → Reviews, with tabs *To review / Approved / Rejected / All*. Staff can approve, reject (hide), delete, or add a public reply that shows under the review. Nothing appears before approval, and editing a review puts it back in the queue.
- **Verified buyer** needs proof of the email: a review link signed (with `ORDER_LINK_SECRET`) for a delivered order with the product, or a signed-in account whose email has such an order. An email typed into the public form never earns the badge, and can't overwrite someone's review.
- **Review request email**, an adjustable number of days after delivery (default 7, 0 = off, at most 25 because buyer details are erased 30 days after delivery):
  - one email per order, with a link per product;
  - never sent to unsubscribed emails or for products already reviewed;
  - only for orders delivered within the week before that day, so turning reviews on doesn't email old orders.
- **Delivered orders link to the review form** on the order page (emailed link and account).
- **Privacy**: a review stores the name as shown ("Mara L.") and the email's blind index, never the email or the full name. A customer's reviews are deleted when they delete their account, or when staff delete it.
- **Abuse**: public reviews need Turnstile, a honeypot, and the sign-in attempt limit (per IP and per email). One review per product per email.

Migration: `0050_product_reviews` adds the tables `product_reviews` and `review_requests`. The new settings `reviews_enabled` (0) and `review_request_days` (7) are key/value settings and need no migration.

### Fixed: pictures cut off by their frame
- **Image with text** showed only part of a screenshot. *Zoom* and *Drift* enlarged the picture inside a frame that hid the overflow, and the frame cropped the picture to fill its height. Now every motion moves or scales the whole frame: the picture is always shown whole, at its own proportions. *Zoom* eases the frame in and out between 90% and 100%; *Drift* moves it up and down.
- **Timeline** pictures zoom the same way (the frame, between 94% and 100%), no longer the picture inside it.
- **Feature grid** cards fit the whole picture in their panel, with a margin, instead of filling the panel and cutting off the edges.
- Settings, markup and reduced-motion behaviour are unchanged. No migration.

### Added: Digital products (downloads and license keys)
- **A product can be physical or digital** (Products → *Delivery*). A digital product has no weight and no shipping.
- **A cart of only digital products asks for no address or phone**, and quotes no shipping: name, email and country (for VAT) are enough. A mixed cart works as before, and only its physical items go in parcels.
- **Files**: up to 10 per product, any type, up to 90 MB each. The admin streams the file straight to R2 (without JavaScript the form uploads up to 32 MB). Files are stored under `digital/`, which `/media` never serves.
- **Downloads after payment**: when the order is paid, the buyer gets download links in the payment email, on the order page and in their account.
  - Each link is signed with `ORDER_LINK_SECRET` for that order and file.
  - Each product sets a **download period** (default 30 days from payment, 0 = no end) and **downloads per order** (default 5, 0 = no limit). A paid order keeps the terms it was sold with.
  - The limit is enforced in one statement, so two requests can't both take the last download. HEAD requests are not counted. Files are sent as attachments, never cached, with a sandboxing CSP.
  - Unpaid orders get no links. Downloads stay open while the store is password protected.
- **Delivered when paid**: an order with nothing to ship goes straight to *Fulfilled / Delivered*. It isn't counted as "shipped without tracking", and doesn't offer a return request.
- **License keys (optional, per product)**:
  - Paste keys one per line. Keys already in the pool are skipped, matched by a keyed hash; keys are stored sealed like customer data.
  - One key per unit sold, claimed in one statement, so a key never goes to two orders.
  - The buyer sees keys in the payment email and in their account. The emailed order link shows each key once, then only its last characters, so a forwarded link doesn't keep handing keys out. Staff see only the last characters.
  - When the pool runs out, the order waits for its keys and the owner gets an alert. Adding keys serves waiting orders first and emails their keys. A low-pool alert goes out at the *Low-stock alert at* number.
- **A refund or a cancel closes the order's downloads.** Keys stay with the order. On the order page staff can **Reset access** (restarts the count and an ended period), **Close downloads**, or **Email downloads again**.
- **Product CSV**: a new `kind` column (`physical` or `digital`, empty = physical). Files and keys are added on the product page.
- Stock still limits how many can be sold: set it on the Stock page (for example to the number of keys).

Migration: `0049_digital_products`. It adds `kind`, `download_days`, `download_limit` and `license_keys` to `products`, `delivery` to `cms_order_meta`, and the tables `product_files`, `order_downloads` and `license_keys`. Every existing product stays physical. Apply it before deploying: `npx wrangler d1 migrations apply <db> --remote && npx wrangler deploy`.

### Added: choose whether checkout asks for a phone number
- **Settings → Checkout text → Phone number**: *Required for orders that ship* (the default, so nothing changes), *Optional*, or *Don't ask*. A shop that does not need to call anyone can collect one detail less.
- It covers the checkout page, the order API (`POST /api/cms/orders`) and the addresses a shopper saves in their account. With *Don't ask*, a phone sent anyway is dropped, never kept.
- Carts of only downloads never asked for a phone and still don't. Staff can still type a phone on an order they create or edit. Some carriers want one to deliver, so the Settings page says to check first.

No migration. The setting is a key/value row (`phone_policy`), absent until the owner saves it.

### Added: Orders → Payment issues
- **One list for every payment that needs a person**, each with its reason in plain words:
  - *Underpaid*: the invoice expired after a partial payment.
  - *Overpaid*: paid in full and more. The order goes ahead as paid; before this, only a note on the timeline said so.
  - *Paid twice*: an earlier invoice was also paid.
  - *Paid after the order closed*.
  - *Payment on an unknown invoice*.
  - *Invoice became Invalid after payment*.
  - *Invoice from a previous BTCPay connection*.
  - Open and Resolved tabs. A **Home** task chip ("payment issues to resolve"). *Payment issues* appears under Orders in the menu.
- **What you can do, per issue:**
  - **Underpaid**: *Accept and mark paid* keeps the partial payment, and the buyer gets the usual confirmation. Or *Refund the partial payment*, which also cancels the order and gives its stock back.
  - **Overpaid**: *Refund the overpaid amount*. BTCPay works out the exact extra (refund variant *OverpaidAmount*), so nobody types an amount.
  - **Paid twice / paid late**: *Refund that payment* (variant *RateThen*, on the invoice that received it).
  - **Every issue**: *Mark as resolved*, with a required note on what you did.
- **Safety:**
  - Each action resolves the issue once, even if two people press it at the same moment.
  - A refusal from BTCPay leaves the issue open, so you can fix the cause and retry.
  - A repeated webhook never reopens a resolved issue.
  - Every action is on the order's timeline and in the activity log.
  - The refund claim link is kept on the issue and can be emailed to the buyer.
- The list shows no buyer details; the order page opens them, as before.
- The existing *Needs attention* flags and banners are unchanged.

Migration: `0048_payment_issues`. It adds `issue`, `issue_invoice`, `issue_at`, `issue_resolved_at`, `issue_resolution` and `issue_payout_link` to `cms_order_meta`, plus an index; nothing else changes. Apply it before deploying: `npx wrangler d1 migrations apply <db> --remote && npx wrangler deploy`. Issues are recorded from this version on; earlier *Needs attention* orders keep their banner on the order page.

### Added: Feature grid and Timeline sections; image motion and chips; replace a theme's pages
- **Feature grid** (`feature-grid`, up to 9 cards): a heading and cards with a picture panel, a title, a line of text and a link. Layout *Two large, then three across* (like a pricing page's "always included"), *Three across* or *Two across*. The picture panel can be light (screenshots stand out on a dark page) or follow the color scheme. Cards rise one after another the first time the grid is on screen, and their pictures zoom slightly on hover.
- **Timeline** (`timeline`, up to 8 steps): numbered steps along a line that fills as visitors scroll. Each step lights up when reached, and can carry text, **commands with a Copy button**, a picture (which zooms in and out as it scrolls) and a link. Built for setup guides.
- **Image with text → Image motion**: *Zoom in and out as it scrolls*, *Grow into place*, *Drift against the text* or *Float gently*, plus an optional **status chip** over the image (label, small text, dot color), like the Layered showcase's chips.
- All of these are still in the theme editor, without script, and for visitors who ask for reduced motion.
- **Online store → Themes → Load into draft** has a new option, *Replace the text of those pages if they already exist*. Before, a theme's pages were only created when missing, so a page made by an earlier load kept its old text. Pages have no draft, so the replaced text is live at once. It is off by default, only touches the theme's own pages, and is written to the activity log.
- No migration.

### Added: Layered showcase section; stats that count up; scrolling logo list
- **Layered showcase** (Online store → Customize → Add section): a heading, text and a button beside a back picture, an optional front picture laid over it, and up to six **status chips** (a label, small text and a green, blue, yellow, red or gray dot, like the badges in the admin). As visitors scroll, the three layers move at different speeds; on a desktop they also lean toward the pointer. *Depth on scroll* is Off, Subtle or Strong, and the pictures can sit right or left of the text. Chips arrive one by one when the pictures come into view and then float gently. Visitors who ask for reduced motion, the theme editor and visitors without script see everything still.
- **Stats → Count up when shown**: a figure that starts with a number (for example "30 days" or "100%") counts up from zero the first time it is on screen. The full figure is always in the page; only the number on screen moves. Off by default.
- **Logo list → Scroll the logos sideways**: a slow, endless row that pauses on hover and focus. The repeated copy that fills the loop is hidden from screen readers and out of the tab order. Off by default; still for reduced motion.
- README: prices are BTC first, migrations run to 0047, the home-page section list and *Shipped since 1.0* are up to date, and the Home and Orders screenshots show BTC amounts and every order badge.
- No migration.

### Changed: one spelling of the maintainer's name, and the maintainer's accounts
- The maintainer's name is written `MrCryptHODL` everywhere (it was `MrCryptHodl` in the licence documents, README and the 261 SPDX headers), matching the GitHub account named in CLA section 2.
- The CLA bot allowlist now also holds the maintainer's two accounts, `MrCryptHODL` and `1hodlclub`. The CLA check is still off. No code change, no migration.

### Security: development dependency `ws` updated (GHSA-37g9-w4hg-h9qr)
- `ws` 8.21.0 (pulled in by `miniflare`, the local dev and test server) could be made to use unbounded memory through automatic pong replies. `ws` is now forced to 8.23.1 in `package.json` `overrides`, next to the existing `undici` and `sharp` overrides. `npm audit` reports 0 vulnerabilities.
- Development and test tooling only: `ws` is not part of the deployed Worker, so running shops are not affected. No migration.

### Changed: README redesigned for the public release; webhook page wording
- README: links to the changelog and contributing guide in the header, a "Start here" table that sends each kind of reader to the right place, a funding note, a Community and support section, and a refreshed roadmap. The new features (phone setting, transaction id, more webhook events, `sourceUrl`) are in the feature cards and the shipped list.
- Screenshots: Webhooks now shows the new events (same size as the others in its group); two new ones show the transaction-link and phone-number settings. The CI and CodeQL badges are held back until the repository is public.
- Settings → Webhooks: the intro no longer says "order events" only.
- No migration.

### Changed: licence documents, and a source link you can point elsewhere
- **`store.sourceUrl`** in `store.config.ts` sets where the storefront's "Powered by Bitpify" link points. It defaults to the official repository, so nothing changes unless you set it. Whoever runs a modified version for users over a network sets it to where that version's source is published, which is what the AGPL asks for. https only; an invalid value stops the Worker at load with a clear message.
- `CLA.md` and `TRADEMARKS.md` replaced with the revised drafts. Both still say DRAFT, pending legal review, and the CLA check stays off. Section 12 of the CLA now says the GitHub username, the date and the pull request are recorded.
- README: the License section has the copyright line and the SPDX identifier, a new Trademarks section, and the CLA note under Contributing.
- Every `.ts`, `.tsx`, `.js`, `.mjs` and `.sql` file starts with the SPDX identifier (`AGPL-3.0-only`) and the copyright line. No code changed in those files.
- No migration.

### Added: the on-chain transaction of a payment (off for buyers by default)
- When BTCPay confirms a payment, Bitpify reads the Bitcoin transaction id(s) from the invoice and keeps them with the order. Best effort: if BTCPay does not answer, the order is still marked paid. Lightning payments and invalid payments are never taken for a transaction id; orders marked paid by hand have none.
- The admin order page always shows the transaction id. Buyers see it (order page, account order page and the payment email) only after the owner sets **Settings → Payments → Transaction link for buyers** to a block-explorer link (https, with `{txid}`, for example `https://explorer.example.com/tx/{txid}`). Empty means nothing is shown. The page says that opening the link tells the explorer someone looked it up.
- Erasing an order's buyer data clears the transaction id too.
- Migration: `0052_payment_txids` adds `cms_order_meta.payment_txids` (default empty). Plain `wrangler d1 migrations apply`.
- Tests: the mock BTCPay answers the payment-methods call; new unit tests for the parser and the link template, and an end-to-end block (1,316 pass).

### Changed: prices show in BTC first; products can be priced in BTC
- **BTC first, everywhere prices show**: the shop (product cards, product page, cart, drawer, checkout) and the admin (Home, Orders, order pages, Products, Abandoned checkouts, Customers, Analytics) show amounts in BTC, with the store-currency value below in small type. Without a fresh BTC rate, amounts show in the store currency as before. In the admin, BTC amounts of past orders are at today's rate (hover for the rate); the invoice in BTCPay is still the record of what was paid.
- **Price a product in BTC** (Products → a product → Pricing → *Price set in*): the BTC price stays fixed whatever the rate does, and the store-currency value below it follows the rate. Prices set in the store currency work as before: their BTC price follows the rate. Switching converts the price, compare-at and variant prices at today's rate. Cost per item stays in the store currency.
  - Carts, discounts, VAT, shipping and invoices use the store-currency value at the current rate. BTCPay prices the invoice at its own rate, so the amount paid for a BTC-priced item can differ slightly from its BTC price.
  - While there is no BTC rate, a BTC-priced product shows its BTC price but can't be bought.
  - Product CSV import refuses rows for BTC-priced products: CSV prices are in the store currency.
- **Theme setting renamed**: *Show the BTC estimate* on product cards is now *Show the price in the store currency under the BTC price*. Custom CSS aimed at `.price-fiat` / `.price-btc` should use `.price-main` / `.price-sub`.
- **Admin menu**: sub-items show only inside their section: Drafts and Abandoned checkouts under Orders when Orders is open; Blog posts, Pages, Redirects and Preferences under Online store when it is open.

Migration: `0047_btc_prices` (adds `products.price_unit`, default `'fiat'`; nothing else changes). Apply it before deploying: `npx wrangler d1 migrations apply <db> --remote && npx wrangler deploy`.

### Added: four more webhook events
- **`payment_issue.opened`**: an order's payment needs a person (paid twice, paid late, unknown invoice, …). The body is the usual order body plus `data.issue.kind`. Recorded once per issue, like the Payment issues list.
- **`subscription.started`** (first payment confirmed) and **`subscription.cancelled`** (by the shopper, by staff, or when the account is deleted): `data.subscription` has the subscription id, item key, quantity, schedule, status and first order id. No customer, email or address.
- **`review.submitted`**: `data.review` has the review id, product, stars, whether the buyer is verified and whether it replaces an earlier review. Never the title, text, name or email. It is not published until you approve it.
- Same signing, retries and delivery log as the order events; tick them in Settings → Webhooks (or leave all ticked). An endpoint that includes the buyer's email still gets it on order events only.
- `emitWebhook` now shares its queue with the new `emitEvent`, which is for events that are not about one order. No migration.
- Not added: a low-stock event (stock changes in several places; it needs a design of its own).

### Added: Slogan tabs section
- **Slogan tabs**: a large sentence made of up to six phrases. The chosen phrase is lit and the others are dimmed; choosing one slides in its row of up to three pictures (landscape, tall portrait or square), each with a caption shown on hover or focus. The phrases are real tabs: arrow keys, Home and End work, and hidden rows are inert.
- Optional automatic change (on by default, 4 to 12 seconds per phrase). It pauses on hover and focus, waits until the section is on screen, and is off for visitors who ask for reduced motion, who also get no sliding. Without script every row shows, stacked.
- Works in the theme editor. No migration.

### Added: landing-page sections (rotating hero, image strip, expanding panels, world network)
- **Hero**: a **Rotating last line** (up to six phrases that take turns under the heading; the first one is read aloud, and visitors who ask for reduced motion see it still), and a **Full-screen background** layout with an optional **Background video** (an https .mp4 or .webm link, muted and looped). The picture is the video's poster and is what small screens, slow connections, data-saver and reduced-motion visitors see; the video is only loaded for the others.
- **Image strip**: a horizontal, swipeable row of pictures with captions and three shapes. No autoplay.
- **Expanding panels**: up to four panels, one open at a time (hover, focus or press; on narrow screens all are open). The title and a short description are always visible; the open panel adds more text, a feature list and a link.
- **World network**: a heading, text and numbered points beside a drawn globe that follows an order from your store to your payment server to your wallet, keeping the payment server visibly apart. Replace the drawing with your own picture, and add an optional status card. No live figures.
- All four work in the theme editor and need no migration.

### Documentation: PayJoin is a BTCPay setting
- README, *After the first deploy*, has an optional step 7 on PayJoin. It points to BTCPay's own guide, lists what BTCPay needs (a hot wallet, one UTXO, the setting turned on) and warns that a hot wallet keeps keys on the server. No code change: Bitpify's invoices are BTCPay invoices. The test suite does not cover PayJoin payments yet, and the note says so.

No migration.

### Added: abandoned checkouts and drafts; Subscriptions in the menu
- **Orders → Abandoned checkouts**: once a shopper types a valid email at checkout, the cart is saved. If no order follows within an hour, it shows here with the shopper, the items at today's prices, whether a recovery email was sent, and whether it was recovered. The checkout page says so under the email field.
- **Send a cart recovery email**: staff email the shopper a link that puts the items back in their cart, on any device, and opens checkout. Sending again makes a new link. A checkout whose order is sent after the email counts as **Recovered**. The wording is a new template in Settings → Email templates (*Cart recovery*).
- **Privacy**:
  - the browser keeps a random token, and only its hash is stored;
  - email and name are sealed like order data;
  - prices come from the catalog;
  - sending the order erases the email and name;
  - open checkouts are deleted 30 days after their last change;
  - erasing a customer account deletes theirs;
  - it can be turned off in Settings → Checkout text.
- **Automatic recovery email** (Email → Automations → *Abandoned checkout*, off by default):
  - one email per checkout, 1 to 72 hours after the shopper leaves (10 by default);
  - your designed content first, then their cart and the link back to it;
  - sent to everyone who left an email at checkout, or only to email subscribers;
  - never sent for checkouts left before it was turned on, to someone who ordered since, got one in the last 7 days or was already emailed by hand, or to unsubscribed or bounced addresses;
  - subscribers get the unsubscribe footer, and anyone else is told it is a one-time reminder;
  - while it's on, the checkout page says one reminder may be sent, and Orders → Abandoned checkouts shows whether it's on.
- **Orders → Drafts**: orders you created for a customer that are still waiting to be invoiced, with *Create order*.
- **Menu**: Orders now has *Drafts* and *Abandoned checkouts* under it. *Subscriptions* is its own item, after Products, Collections and Inventory.
- Migration: `0046_abandoned_checkouts` (a new `checkouts` table; `cms_email_automations` is rebuilt to allow the new automation, with `hours` and `audience` columns, and its rows are kept). Apply it before deploying.

### Added: password protection for the online store
- **Online store → Preferences → Password protection**: hide the store while you build it. Visitors see only a password page with your message and an email sign-up. Sign-ups are tagged `password-page` in Email → Subscribers. Anyone who enters the password can browse for 30 days in that browser.
- **What stays open**:
  - the admin;
  - the BTCPay and Resend webhooks;
  - email click links;
  - product images.
- **What is locked**:
  - every storefront page, including customer accounts (they redirect to `/password` and come back after the password);
  - the storefront API (`401 storefront_locked`);
  - `robots.txt`, which asks crawlers to stay out.
- **The password page is a theme template**: in Online store → Customize, pick *Password page* to edit it like any other page. The *Password page* section sets the logo, heading, signup button and link labels. You can add an image banner, hero, rich text, image with text, multicolumn, FAQ, video, logo list or email signup around it. It has no header or footer. The message itself stays in Preferences. Every theme gets the template, including themes saved before this version and themes from a deployment.
- **Staff** open the store from the admin with *View store*, without typing the password. Changing the password asks every visitor to enter the new one. Password tries are limited to 10 per 15 minutes per IP.
- The admin home and Online store → Themes say when the store is password protected. Turning protection on, off or changing the password is in the activity log, without the password.
- Upgrading: nothing to change. Protection is off until you turn it on.

### Changed: a shop starts before BTCPay is connected
- **BTCPay is no longer needed to start.** A new shop, self-hosted or managed, starts with only its keys and Access settings, so the owner can sign in and connect BTCPay in Settings → Payments. The `BTCPAY_*` variables still work as before; a published example value is still refused.
- **Checkout is closed until payments are connected**: the checkout page says the shop isn't taking orders yet and the button is off, and an order sent anyway is refused (`503 payments_not_connected`) before any stock is reserved. This also covers a saved connection that can no longer be opened. Before, such an order was reserved without an invoice.
- **The admin home says "Payments are not connected"**, with a link to connect BTCPay.
- Upgrading: nothing to change.

### Added: theme library and site sections
- **Theme library** in Online store → Themes: load a complete theme into your draft, then edit and publish it as usual. Built in: *Shop* (the default storefront) and *Launch* (a hero, reasons to wait, a waitlist and an About page, for a brand that isn't selling yet). Loading a theme can also create the pages it links to; a page that already exists at the same address is left alone.
- **Themes from a deployment**: a deployment that pins Bitpify can add its own themes, with their own pages and pictures, through a module alias in its `wrangler.toml` (`"bitpify-themes" = "./themes/index.ts"`), without changing Bitpify. See `src/theme/extraThemes.ts`.
- **Six new sections**, for any shop: **Hero** (a large heading with highlighted words, buttons and a screenshot in a browser frame), **Logo list**, **Stats**, **Pricing** (plan cards, one highlighted, with a badge), **Comparison table** (✓ and ✗, read aloud as Yes and No) and **Code block** (with a Copy button).
- **Header**: the account and cart icons can be hidden, for a site that sells nothing, and a highlighted button can be added.
- **Email signup** sections can tag their sign-ups (for example `waitlist`); the tag shows as the source in Email → Subscribers.
- Upgrading: nothing to change. Without the alias, the library has only the built-in themes.

### Changed: settings layout and forms
- **Annotated layout everywhere in Settings**: Payments, Notifications & integrations, Email templates, Staff (and each staff member's access), Privacy & data, Taxes and duties and Policies now show what each part is for on the left and its form on the right, stacked on small screens. Lists such as staff, sessions and the access log stay full width.
- **Forms keep what you typed after an error**: when a save is refused (a bad email, an out-of-range number), the form comes back with your input and the message under the field. Passwords, codes, keys and hidden fields are never kept; the copy lives in that browser tab only until the next page loads.
- A subscription's orders show the same payment badges as the Orders list; buttons in table rows line up.

Migration: `0045_bitpify_email` (new columns on `cms_campaigns` and `cms_subscribers`, three new tables). Apply it before deploying.

### Added: Bitpify Email (the newsletter, rebuilt; Shopify Email is the reference)
- **Designed campaigns**: start from a template (Blank, New drop, Back in stock, Discount offer) and build the email from blocks: heading, text, image, button, product (photo, price and link from your catalog), discount code and divider. Add, move and remove blocks; the preview shows the email as an inbox would.
- **Preview text**, **test sends**, **scheduling** (a date and time in the shop's time zone; cancel any time before) and **Duplicate** for a sent campaign.
- **Automations**: a *welcome* email after someone confirms their subscription, and a *win-back* email to subscribed customers whose last order is 14–730 days old. Both start off, never send twice to the same person, and only reach people who qualify after they are switched on.
- **Click counts per link** through the shop's own redirect, with UTM tags on links to the shop (can be turned off per campaign). As chosen for privacy: no open pixel and no record of who clicked.
- **Bounce protection**: with Resend's webhook signing secret saved in Settings → Notifications, hard bounces and spam complaints unsubscribe the address. Subscribers show why they were removed, and a banner explains how to switch it on.
- In the admin, *Newsletter* is now *Email* (same address, `/admin/newsletter`). Plain-text campaigns from earlier versions still show, send and can be duplicated into the new editor.
- Date and time fields in the admin now match the other inputs.

Migration: `0044_subscriptions` (three new tables, nothing changed in existing ones). Apply it before deploying: `npx wrangler d1 migrations apply <db> --remote && npx wrangler deploy`.

### Added: subscriptions ("Subscribe and save")
- **Plans per product**: on a product page in the admin, *Purchase options* adds up to 6 plans, each a schedule (every 1–12 weeks or months) and an optional discount (up to 50%). One-time purchase stays the default.
- **Storefront**: the product page offers *One-time purchase* or a plan; the cart and drawer show the plan and a *Subscribe and save* line, priced by the server. Subscribing needs a confirmed account, because each renewal invoice is emailed to it.
- **Bitcoin can't be charged automatically, so each renewal is invoiced**: when a delivery is due, the shop makes a new order at the subscribed terms and emails its BTCPay invoice. One reminder after 3 days; after 7 days unpaid the order expires (stock goes back) and the subscription pauses, and the shopper is emailed.
- **Shoppers manage it from their account** (*Subscriptions*): pay the open renewal (a fresh invoice if the old one expired), skip the next delivery, pause, resume or cancel. Resuming after an unpaid renewal makes the missed delivery straight away.
- **Staff**: *Orders → Subscriptions* lists them by status; each has its plan, delivery address, every order it made, and Pause, Resume and Cancel. Viewing a delivery address is logged.
- **Terms are kept**: a subscription keeps the schedule and discount it was sold with, even if the plan is changed or removed later. Renewals use the product's current price and shipping rates.
- **Privacy**: the delivery address is sealed like other customer data and erased when the subscription is cancelled or the account deleted. The data export includes subscriptions.

### Changed (admin messages and layout, following Shopify's alert and layout guidance)
- **Toasts for quick successes**: "Saved." and other short confirmations with nothing more to do now show as a toast at the top that disappears after 5 seconds, instead of a banner you had to close.
- **Banners in four tones** (success, critical, warning, info), each with an icon, and with the next step as a link when there is one. Messages can now point at one field: the error also shows right under that field, which is outlined and gets focus.
- **Page notices**: "Email is not set up", "No shipping zones yet" and similar are warnings (not errors), with a way forward; a missing-secret notice now explains what to do instead of naming only a variable.
- **Settings layout**: Store details, Order limits and Checkout text use the annotated layout: what the setting is for on the left, the form on the right (one column on narrow screens).
- **Empty lists offer their action**: no orders → *Create order*, no customers → *Import customers*, no campaigns → *Create campaign*.
- Return requests on an order show as an info banner, and "Needs attention" as a critical banner.

### Fixed
- The "confirm with your password" notice now sits in the top bar in place of the search field, like the save bar, with a red dot and a *Go to password* button.
- The save bar no longer jumps out of place when it shakes (clicking a link with unsaved changes): it shakes sideways where it stands.

### Everything since 0.4.0

As cut on the release branch on 2026-11-27: everything below, since 0.4.0, in one version.

### Upgrading from 0.4.0
1. Back up the database (`npx wrangler d1 export <db> --remote --output backup.sql`).
2. Apply the pending migrations, then deploy: `npx wrangler d1 migrations apply <db> --remote && npx wrangler deploy`. From 0.4.0 these are `0015_order_invoices` to `0043_return_requests`; each entry below names the ones it brought.
3. Optional: add `[images] binding = "IMAGES"` to `wrangler.toml` for resized photos, and `ADMIN_WITHOUT_ACCESS = "1"` only if you run the admin without Cloudflare Access.
4. Settings now live in the admin (see `docs/settings.md`); `store.config.ts` values stay as defaults, so nothing changes until you save something.

### Documentation
- **README rewritten for 1.0**: a clear one-line pitch, *Why Bitpify*, a three-command quick start, an 18-box feature grid with boxes of even length, self-hosting versus the coming managed hosting, and long reference sections folded away. All eleven screenshots retaken from this version (two new: products list, payment settings).
- `npm run demo` now also adds 30 days of cookie-free visits, so Home and Analytics show visitors and conversion.

### Fixed
- Admin text meant only for screen readers (`.sr-only`) showed on screen after the stylesheet split; the Home card showed "compared with the previous period" under each number.
- Number fields in settings are no longer full width.

### Added (customer accounts and checkout, like Shopify)
- **Sign in with an emailed code**: *Email me a sign-in code instead* on the shopper sign-in page. A 6-digit code, valid once for 10 minutes and only in the browser that asked for it (stored hashed with a random cookie), 6 wrong tries per code, 6 codes per 15 minutes per address, Turnstile on the request, and the same reply for unknown addresses. Two-step sign-in still applies: with an authenticator app, its code is asked next. Using a code also confirms the email address.
- **Return requests**: on a shipped order, shoppers can *Request a return* with a reason and a note. Staff see it on the order (Returns card) and as a task on Home, record the return and refund as before, then *Mark as handled*. One open request per order; the note is erased with the order's personal data. Migration `0043_return_requests`.
- **Checkout styling** (theme editor → Theme settings → Checkout, like Shopify's checkout branding): turn on *Style the cart and checkout separately* to give those two pages their own color scheme, page width, section, button and field corner radius, button and heading letter case, thumbnail shape and order-summary style. Off by default, so nothing changes until a merchant uses it.

### Migration notes
- `0043_return_requests` adds the `return_requests` table.

### Changed (admin shell, like the Shopify admin)
- **Save bar in the top bar**: unsaved changes now show *Discard* and *Save* in place of the search field (named, e.g. "Unsaved product"), instead of a bar across the whole page.
- **Banners under the page title**: messages after an action are a green (success) or red (error) banner with an icon, right under the page header, and stay until dismissed (they used to float and fade).
- **Product status tabs**: All, Active, Draft and Archived above the product table, each with a count.
- **New Home**: a date-range selector (today to 12 months), one card with Visitors, Total sales, Paid orders and Conversion rate (each with the change against the previous period) and a chart of the chosen one, then task chips for what needs doing now: orders to fulfill, order requests to invoice, invoices awaiting payment, payments confirming on-chain, orders needing attention, shipped without tracking, and low stock. Staff see only what their permissions allow.
- **Visual design** (Shopify's admin visual-design rules): hint and placeholder text raised to 5.4:1 contrast, field borders to 3:1, buttons and fields the same height.

### Performance and best practices (storefront, against Shopify's theme guidelines)
- **Stylesheets are cached files**: the storefront and admin styles were inlined in every page (about 80 KB of HTML no cache could keep). They are now `/css/<name>.<fingerprint>.css` with a one-year immutable cache; only the shop's theme variables stay inline.
- **Responsive theme images**: banner, slideshow, video cover, blog, collection and featured cards, image with text, columns and the logo now send a `srcset` and `sizes`, so phones get a small file. `sizes` match the layout (860px mobile cutoff, page width capped).
- **Image resizing on by default**: the `IMAGES` binding is now enabled in `wrangler.example.toml` (free for 5,000 transformations a month). Existing deployments: add `[images] binding = "IMAGES"` to your `wrangler.toml` to get resized WebP/AVIF; without it, originals are served as before.
- **Faster first view**: the first four cards of a product or collection grid load at once (the rest lazily), the theme font is preloaded, and storefront links are prefetched on hover through Speculation Rules (never the cart, checkout, account or admin).
- **Accessibility**: visible keyboard focus on every link and button, 44px touch targets on touch screens, the skip link moves focus to the page, the main menu marks the current section, the search page no longer steals focus, and links that open a new tab say so.

### Changed (admin design pass, Shopify wording)
- **One way to confirm with your password**: every admin form that needs it (integration keys, email sender, BTCPay connection, webhooks, recovery codes, authenticator app on and off, removing a passkey) ends with the same red-bordered *Confirm with your password* box. As soon as such a form changes, a notice at the top says the password is asked at the bottom, with a button to go there.
- **Confirmed once, not again for 10 minutes** (migration `0042_session_confirmed`): after a password confirmation in this admin session, those forms accept an empty password for 10 minutes, like GitHub's sudo mode. A typed password is always checked, and changing the password always asks for the current one.
- **Authenticator app setup**: the code field was unstyled (inputs without a `type` had no style; fixed for every such input) and now sits in step 3 with the confirmation box.
- **Removing a passkey** opens its own confirmation page instead of a password field squeezed into the table.
- **Taxes and duties** redesigned like the other settings: a *Tax calculations* card with a choice list, a *VAT rates* table, and an *Add a country* row.
- **Shopify's words**: Stock is now *Inventory*, Reserved is *Committed*, the edition size moved under the product name (*Limited edition of 500*), "In stock" columns are *Available*, the order tabs *To ship* / *Shipped* are *Unfulfilled* / *Fulfilled*, and the settings are named *Shipping and delivery*, *Taxes and duties*, *Checkout*, *Notifications* and *Users and permissions*. Bitcoin-specific terms (invoice window, confirmations, order requests) stay.

### Migration notes
- `0042_session_confirmed` adds a nullable `confirmed_at` column to `cms_sessions`.

### Security (BTCPay connection, second audit)
- **Invoices are bound to the BTCPay connection that created them** (migration `0041_invoice_connection`). A payment status from any other server or store never marks an order paid: the order is flagged *Needs attention* instead, and the new server is never asked about the old invoice. This closes "point the shop at a server I run and confirm open orders as paid".
- **The saved API key never goes to a new server address**: a new address needs the API key typed again (even for *Test only*) and, to save, the webhook secret too. Before, a stolen session plus the password could send the live key to any server with *Test only*.
- **Changing the server or store id needs an authenticator app** on the owner's account once a connection exists (the first connection does not), so the step-up code always applies.
- An unreadable saved BTCPay value no longer takes the whole shop offline: the start-up check reads the Worker's own configuration again, and the saved values are laid over it afterwards (checkout reports "not connected", the admin stays reachable to fix it).

### Migration notes
- `0041_invoice_connection` adds a nullable `connection` column to `order_invoices`. Existing invoices keep NULL and the previous rule. Apply it before deploying this version.

### Added (settings in the admin, part 3: the BTCPay connection)
- **BTCPay connection editable by the owner** (Settings → Payments): server, store id, API key and webhook secret, for merchants without Cloudflare access. Safeguards, because this decides who gets paid:
  - owner only, current password required, **and a fresh authenticator code when the owner has an authenticator app** (saving and resetting), 6 tests per 15 minutes;
  - the server address must be an https public host name (no IP addresses, private names, ports, paths, credentials or redirects);
  - **tested before it is saved**: the server must accept the key, the key must be allowed to create, view and modify invoices for that store, and the store id must match. Nothing the server answers is shown;
  - a key with more power than Bitpify needs is flagged; the webhook is checked when the key may list webhooks;
  - changing the server or store id with unpaid invoices open asks for a confirmation;
  - keys are stored encrypted (same as the other integration keys) and never shown back; every owner is emailed and alerted, and the change is in both logs without the values;
  - *Use the Worker configuration* deletes the saved values.
- **Managed hosting starts without BTCPay and Cloudflare Access** when `ADMIN_WITHOUT_ACCESS=1`: the owner connects BTCPay after the first sign-in. Fixes a gap in the previous release, where that mode still refused to start without the Access variables. Self-hosted behaviour is unchanged.
- Saved values now count as configured, so the start-up check sees what the shop will actually use.
- **Fails closed**: a saved BTCPay value that cannot be opened (pepper rotated, damaged row) or a database error while reading them reads as "not connected" instead of silently using the Worker configuration, which may be another store.
- BTCPay API calls no longer follow redirects.
- Security notice emails escape their text.

### Added (settings in the admin, part 2)
- **Payment terms** (Settings → Payments, owner only): confirmations before shipping, invoice window, overpayment threshold, automatic invoice, what happens to stock when an invoice expires, grace period, reminder, and the "reviewed" sign-off. Each has an allowed range; a change applies to the next invoice and is logged. `store.config.ts` `payment` stays the default.
- **Email sender** (Settings → Notifications & integrations, owner only, asks for the password): the "from" of every email, checked so it cannot carry a second recipient or extra headers. Empty uses `MAIL_FROM`.
- **Checkout text** (new): the optional checkout checkbox and the "Why shop with us" points beside the cart (up to four; links must be on-site or https).
- Navigation links stay in the theme editor (menus), where they already are.

### Added (settings in the admin, part 1: for merchants without file access)
- **Store details** now also has the **search engine description** and the **time zone**. Both used to need `store.config.ts` and a deploy.
- **Order limits** (new, Settings → Order limits): most of one item per order, unpaid order requests per email, new order requests per IP per hour. Each has an allowed range, so a limit cannot be switched off.
- Saved values override `store.config.ts`, which stays the default (delete the saved value and the file default returns). Each change is in the activity log.
- `docs/settings.md` lists every setting, where it is changed, and what stays in files on purpose.

### Added (managed hosting: recovery without Cloudflare)
- **Forgot your password?** on the admin login. An emailed one-time link (1 hour) lets staff and the owner choose a new password with no Cloudflare or file access. A reset signs the account out everywhere and removes its passkeys, but keeps the authenticator app and recovery codes, so reaching an inbox is never a second factor. The account gets a security email, and the reply is the same for unknown addresses.
- **Owner tools for locked-out staff** (Settings → Staff): *Send reset link* (24 hours) and *Reset two-step* (removes their passkeys, authenticator app and recovery codes, and signs them out). Both are logged.
- **`ADMIN_WITHOUT_ACCESS=1`**: for hosting where merchants have no Cloudflare account, the Bitpify sign-in becomes the only gate. Off by default: without Access and without this setting the admin stays locked. Access, when configured, is still enforced.
- No migration.

### Documentation
- README updated for the 1.0 release candidate: the new shopper and staff features, the security rows, the status wording, and the suite count. Threat model rows added for sessions, sign-in alerts, breached passwords and email change.

### Added (security: shoppers and hardening, from the Shopify comparison)
- **Breached-password check** when a password is chosen (shoppers: sign-up, reset, change; staff: setup and change). Uses the Have I Been Pwned range API: only the first five characters of the password's SHA-1 leave the Worker. If the service is down the password is accepted.
- **Bot check on shopper sign-in after two wrong passwords**, when Turnstile is configured.
- **Download my data** (Profile & security): a JSON file with the account, addresses, orders, shipping details and newsletter status, behind the password.
- **`/.well-known/security.txt`** (RFC 9116). Its `Expires` date needs renewing each year (a unit test fails 30 days before).

### Changed
- **Deleting a shopper account now erases the buyer details of finished orders** (delivered, cancelled, expired) at once; orders still on their way keep the address until delivery, then follow the normal erasure.
- **A password reset request looks and takes the same** for an unknown address as for a registered one (the mail is sent after the response; a no-op token row is written either way).
- Pre-config 503 replies carry `X-Content-Type-Options`.

### Added (security: admin sign-in, from the Shopify comparison)
- **Sign-in alerts:** a staff sign-in from a browser not seen before for that person emails them (browser, country). A long-lived cookie holds a random id; only its hash is stored. Their very first sign-in is not announced.
- **Sign-ins in the data access log:** successful sign-ins, failed passwords for real accounts, failed authenticator/recovery codes and failed passkeys.
- **Where you're signed in** (Settings → Staff): each session with browser, country and last use; sign one out, or sign out everywhere else.
- **Idle timeout:** a staff session ends after 2 hours without a request (still 12 hours at most).
- **Require two-step sign-in** (owner, Settings → Staff): staff without a passkey or authenticator app can only open the page to set one up.
- Migration `0040_admin_sessions`.

### Added
- **Theme editor: pick the example to preview.** Product, collection, page and blog templates preview the first item; a second dropdown now lets you choose any other (up to 100), to check long titles, missing images or sold-out states.
- **Alt text for Image banner and Image with text.** A new *Image description* setting is read by screen readers; empty keeps the image decorative.

### Fixed
- **Ctrl+Z / Ctrl+Y inside a text box in the theme editor** now undo the typing instead of the last whole-editor change.

### Added
- **Shoppers can change their email.** From Profile & security, with the current password: a confirmation link goes to the *new* address and only works for the signed-in account; the old address gets a notice. Nothing changes until the confirm button is pressed (mail scanners are harmless), other sessions are signed out, and orders placed under the old address are linked to the account so the history stays. A taken address gets the same reply as a free one (no account enumeration). Migration `0039_email_change`.
- **Buy again** on an account order: puts its lines in the cart. Items no longer sold or out of stock are left out and the buyer is told; the cart and checkout re-check stock and re-price.
- **Account orders are paged** (20 a page) instead of capped at 100, with *All / In progress / Delivered & closed* filters.

### Added
- **Admin search finds collections and discounts** (by title, handle or code), next to orders, customers and products. Collections follow the Products permission, discounts their own.
- **Saved order views:** save the current tab and tag filter under a name (up to 12) and open it as a ★ tab; delete it from the same page. The search text is not saved, since it can be a buyer's email. Migration `0038_order_views`.

### Added
- **Cost per item is its own permission.** Staff see and export the cost and margin of a product only with *Cost per item*; without it the field is hidden, the CSV column is blank, an import ignores the column (with a warning), and saving keeps the stored cost. It is off by default, so existing staff lose cost visibility until the owner ticks it.
- **View-only access per area.** Orders, customers, products, discounts, content, shipping, newsletter and settings can be set to *No access*, *View only* or *Can edit*. View-only opens the pages (GET) and refuses every change (POST).
- **Activity log** (Settings → Activity log, owner only): who changed a product, discount, collection, page, shipping rate or the theme, and when. Kept as long as the data access log.
- **Filters and paging on both logs:** by staff member and text, 50 a page, instead of a fixed last 200.
- Migration `0037_activity_log` (adds `cms_activity`).

### Fixed
- **"Change your password" on the Staff page returned a 404.** The route for a staff member's own password was registered after `/staff/:id`, which took "password" for an id. It is now registered first, with a test.

### Changed
- **Money and irreversible actions are the owner's.** Marking an order paid by hand (no BTCPay payment), erasing an order's personal data and deleting a customer account join refunds as owner-only, whatever areas a staff member has. Viewing and editing orders and customers stays with their areas. If a staff member used these, the owner now does.
- **New staff must choose their own password.** A staff member added by the owner starts with a temporary password; until they change it, only the password page opens. Migration `0036_staff_must_change_password.sql` adds `cms_admins.must_change_password` (existing staff are not affected). Run `npx wrangler d1 migrations apply bitpify --remote` before deploying.
- **Shoppers get a security notice by email** at their own address when their password changes, or two-step sign-in is turned on or off, or new recovery codes are made. It carries no link and no code. A mail outage never blocks the change.

### Added
- **Two-step sign-in for shoppers too.** Profile & security in the customer account has the same *Two-step sign-in* card: QR code, 6-digit code, ten recovery codes, new codes and turning it off with the password. With it on, the password-reset email and the email-confirmation link no longer sign the shopper in by themselves; they sign in again with their new password and a code. Separate tables for shoppers; the code is shared with the staff side.
- **Two-step sign-in with an authenticator app (staff).** Settings → Staff → *Authenticator app*: scan a QR code (drawn by the Worker itself, so the secret never goes to a third-party service) or type the key, confirm with a 6-digit code and your password, and the app's code is asked for after the password. Works with Google Authenticator, 1Password, Authy, Duo and any TOTP app. Ten **recovery codes** are shown once (stored hashed, each works once) for a lost phone; the owner can make new ones or turn the app off with the password. A code works only once, wrong codes are throttled like sign-in, and the secret is sealed with `PASSWORD_PEPPER`. It sits next to passkeys: with both, the sign-in step links to the other. Every staff member manages their own.
- Migration `0035_admin_totp.sql` adds `cms_admin_totp`, `cms_admin_recovery`, `cms_customer_totp` and `cms_customer_recovery`. Run `npx wrangler d1 migrations apply bitpify --remote` before deploying. If an owner is ever locked out of both factors and has no recovery code, remove the row with `npx wrangler d1 execute bitpify --remote --command "DELETE FROM cms_admin_totp WHERE owner_id = (SELECT id FROM cms_admins WHERE email = 'you@example.com')"`; Cloudflare Access still guards the page.

### Changed
- **Integration keys are grouped by purpose, with one password box.** Settings → Notifications & integrations shows three cards (Email, Order alerts, Parcel tracking) instead of one card per vendor, and a single highlighted "Confirm with your password" box with a short explanation replaces the six password fields. One Save writes every key you filled in or ticked "Remove" on; a bad key saves nothing. Each change is still written to the access log and announced on your other alert channels. The per-vendor endpoint `POST /admin/settings/integrations/<group>` still works. No migration.

### Added
- **Compare-at price, cost per item and barcode.** A product (and each variant) can carry a *compare-at price*: the storefront then shows it struck through, a "Save N%" pill and a Sale badge on cards, and the variant picker updates them. *Cost per item* is for the admin only: the pricing card shows the profit and margin live, and the cost never reaches the storefront. A *barcode* (GTIN, ISBN, UPC…) is stored per product and variant and published as `gtin` in the product's structured data when it is a valid length. CSV import/export gains `compare_at_price`, `cost_per_item` and `barcode`. A compare-at price must be higher than the price.
- Migration `0034_pricing_identifiers.sql` adds `compare_at_cents`, `cost_cents` and `barcode` to `products` and `compare_at_cents` and `barcode` to `product_variants`. Run `npx wrangler d1 migrations apply bitpify --remote` before deploying.

### Changed
- **The product page in the admin follows Shopify's layout.** Add and edit use the same cards: title and description in the main column, then media, pricing, inventory and shipping, options and variants, and the search engine listing; the sidebar holds status and product organization. The description has a formatting toolbar (bold, italic, heading, list, link; Markdown, rendered safely on the product page; plain descriptions look the same). Photos can be dropped on the page, with thumbnails, and upload when you save, also when you add a product. A new **Vendor** field (shown above the title, in search, in structured data and in the CSV as `vendor`) and a **collections** picker (manual collections) join type and tags. The search listing shows a live preview, and the URL handle fills from the title. The unsaved-changes bar now tracks every field. Not included yet: compare-at price, cost per item, barcode and media from a URL.
- Migration `0033_product_vendor.sql` adds `products.vendor`. Run `npx wrangler d1 migrations apply bitpify --remote` before deploying.

### Fixed
- **"You may also like" is now a theme section, "Product recommendations"**, like Shopify's. It sits in the product template inside the page-width container (it used to touch the window edge), with a heading, a product count (2 to 10), columns on desktop and mobile and a colour scheme. Move, hide or remove it in the theme editor; only one per template. Existing shops get it once, right after the product, so nothing disappears; removing it afterwards sticks. No migration.

### Changed
- **The end-to-end suite runs in about a minute instead of seven.** Its database helper started a `wrangler` process for each of about 260 lookups; it now reads the local D1 file directly with `node:sqlite` and falls back to wrangler on older Node. Same 705 checks. No product change.

### Fixed
- **Webhook events go out at once.** A payment notice or an admin action now delivers queued webhooks right after the response instead of waiting up to a minute for the cron (the cron still retries failures).
- **The buyer's order page shows the pre-order note and every parcel.** A part-shipped order lists each parcel with its carrier and tracking link, not only the last one. No migration.

### Changed
- **README brought up to date** with everything since 0.4.0: SEO and redirects, refunds, partial shipments, tags, editable emails, webhooks, pre-orders, customer import, responsive images, the test count, migration range and the known limits that changed. No code, no migration.

### Added
- **Responsive product photos.** Storefront photos now carry `srcset`/`sizes`, lazy loading and async decoding, so phones download a small copy instead of the original. With the optional `IMAGES` binding (see `wrangler.example.toml`; free for 5,000 unique transformations a month) `/media/<key>?w=320|640|960|1280` is resized and served as AVIF or WebP where the browser accepts it, cached at the edge; without the binding, or if a transform fails, the original is served, so nothing breaks. Widths snap to four sizes, GIFs are never converted. Gallery thumbnails get descriptive labels ("photo 2 of 4") and the main photo's alt text follows the selection. No migration.

### Fixed
- **CI is sequential again.** Running the unit tests beside the end-to-end suite did not make CI faster and made some timing-sensitive unit tests fail on the shared runner. Typecheck, unit and end-to-end tests run one after another again, in the same job and check name. No migration.

### Added
- **Customer import.** Customers → Import creates customer accounts from a CSV (`email`, `first_name`, `last_name`, `phone`; only email is required), up to 1,000 people per file. You see a preview first (counts, bad lines, no full email addresses printed); people who already have an account are skipped. Imported accounts have no usable password and an unconfirmed email: the person chooses a password with "Forgot password", which also confirms the email. Nobody is subscribed to the newsletter and no email is sent. Names and phones are stored sealed like other customer data, and the import is written to the access log. No migration.
- **Pre-orders.** A product with a Pre-order note ("Ships in March 2027", on the product form or the `preorder_note` CSV column) is sold ahead of shipping: the buy button says Pre-order, the shop grid shows a Pre-order badge, the note appears on the product page and in the cart and checkout lines, and search engines see `PreOrder` availability. The order keeps the note it was placed with, shows a Pre-order badge in the order list and on the order page, and the invoice and payment emails say when it ships. Stock still limits how many can be ordered (set it to the edition size); ship in parts with partial fulfilment. **Migration `0032_preorders.sql`** adds `products.preorder_note` and `cms_order_meta.preorder_note`.
### Added
- **Outbound webhooks.** Settings → Webhooks (owner only, password required) registers up to five https endpoints that receive order events: `order.created`, `order.paid`, `order.shipped`, `order.cancelled`, `order.expired`, `order.refunded`. Each request is signed (`Bitpify-Signature: t=…,v1=HMAC-SHA256(secret, "t.body")`, secret shown once and stored sealed), never follows redirects, and is retried with backoff (1 min, 5 min, 30 min, 2 h, 12 h) before it is marked failed. Payloads hold order id, status, amounts, country and items, never a buyer's name, email, phone or address. Addresses must be public https host names. A "Send test" button and a list of recent deliveries help set it up; delivery rows are kept for 30 days. **Migration `0031_webhooks.sql`** adds `webhook_endpoints` and `webhook_deliveries`. Needs `PASSWORD_PEPPER` (already required elsewhere).
- **Order tags.** Staff can tag orders ("gift", "wholesale", "call back"): add or remove them on the order page, see them as chips in the order list, filter the list by tag, and add or remove a tag on all selected orders from the bulk bar. Tags are lowercase, up to 30 characters, 20 per order; buyers never see them. **Migration `0030_order_tags.sql`** adds the `order_tags` table.
### Fixed
- **"Partly shipped" in the order list.** An order with some parcels already shipped used to show "Unfulfilled". It now shows "Partly shipped" until the last parcel goes out.
- **SEO fields in the product CSV.** `seo_title` and `seo_description` are now exported and imported with the other product columns (absent columns leave existing values alone; an empty cell clears them). No migration.

### Added
- **Discount code in the cart.** Buyers can enter a discount code on the cart page and see the new total before checkout; the code is carried to checkout. It is priced by the server like before (same preview, same limits on guessing). No migration.
### Added
- **Related products.** A product page now ends with "You may also like": up to four active products picked automatically by shared tags, the same product type and a similar price, with sold-out ones last. Nothing to set up. No migration.
### Added
- **Editable order emails.** Settings → Email templates lets the owner reword the subject and opening text of the six order emails: order received, invoice, payment reminder, payment confirmed, shipped (also used for part shipments) and refund. Values like `{order}`, `{store}`, `{amount}` and `{tracking}` are filled in when the email is sent and always escaped; an unknown placeholder is refused when saving. The order table, pay and tracking buttons and links are fixed, so a template cannot remove the payment link. An empty box means the built-in wording, so nothing changes until the owner edits. No migration (stored in `cms_settings`).
### Added
- **Refunds from the admin.** A paid or shipped order paid through BTCPay now has a Refunds card: the owner enters an amount (up to what is left), and Bitpify creates the refund in BTCPay (a pull payment). The buyer opens the claim link, enters their own Bitcoin address and you approve the payout in BTCPay. Each refund is kept on the order with who made it, the link and the amount left; the buyer can be emailed the link. Nothing is recorded if BTCPay refuses. Owner only. The BTCPay call follows the documented Greenfield refund fields and is tested against a fake server; try one small refund on a test invoice first. **Migration `0029_order_refunds.sql`** adds the `order_refunds` table.
### Fixed
- **Footer always at the bottom.** On short pages (a product that is sold out, a policy, an empty cart) the footer used to float with empty space under it. The storefront page is now a full-height column whose content area grows, so the footer sits at the bottom of the window whatever the content height, on every screen size. The header was already at the top. No migration.

### Added
- **Pagination on the shop and collection pages.** Lists show 24 products per page with numbered, server-rendered *Previous / 1 2 … Next* links (they work without JavaScript, keep the chosen sort and *In stock only*, and the current page is marked for screen readers). Every page after the first has its own canonical URL (`?page=2`) and a *Page 2* title; sorted and filtered lists stay `noindex`. A page past the end shows the last page. No migration.
- **Order-received and payment-reminder emails.** If checkout could not open the Bitcoin invoice right away, the buyer now gets a "We received your order" email after 10 minutes (items are reserved, the invoice follows). An invoice that is still unpaid gets **one** reminder `payment.invoiceReminderHours` after it was sent (default **3**; `0` turns it off; a value at or past `invoiceExpiryHours` is ignored), with the pay link and how long is left. Orders that are processing a payment, expired, or already paid are skipped, each email is sent once, and each shows on the order's timeline. They go out from the every-minute job (checked every 5 minutes), so they need the Resend key like every other email. **Migration `0028_order_emails.sql`** adds two nullable columns to `cms_order_meta` (no manual step).
- **Redirects manager.** Online store → **Redirects** sends an old URL to a new one (a path on the shop or an https:// address; permanent 301 or temporary 302), so links and search results survive a rename or a move from another shop. Redirects are looked up only when a page would be a 404, so they can never hide a real page; a trailing slash is ignored, `/admin`, `/api` and other reserved paths are refused, and a pair that would loop is rejected. Staff need the *Pages, blog and policies* permission. **Migration `0026_redirects.sql`** adds the `redirects` table (no manual step).
- **Partial fulfilment.** An order with more than one item can ship in several parcels: on the order page, *Items in this parcel* lets you lower the quantity per line, add the carrier and tracking number, and save. The order stays *Paid / Unfulfilled* until everything has shipped, the page lists every parcel with its own tracking link, and *Ship the rest* offers only what is left. The buyer's email says *Part of order … has shipped* for a partial parcel. *Remove shipments* undoes them all. Orders that ship in one go work as before. The order's own tracking fields, live carrier tracking and *Mark delivered* follow the **last** parcel; earlier parcels show their number and link only. **Migration `0027_shipments.sql`** adds `order_shipments` and `order_shipment_items` (no manual step).
- **Search-engine basics on the storefront.** Every indexable page now has a `rel=canonical` link and `og:url` (sorted or filtered lists stay `noindex` with none), product pages carry schema.org **Product** (price or price range, availability) and **BreadcrumbList** data, and the home page carries **Organization** and **WebSite** (with a site-search action). Products have a new *Search engine listing* card (page title up to 70 characters, meta description up to 320); blank uses the name and the first line of the description. The data is JSON-LD in `application/ld+json` blocks, so the strict CSP is unchanged. **Migration `0025_product_seo.sql`** adds two columns to `products`; it runs with the other migrations and needs no manual step. (CSV import and export do not carry the two new fields yet.)
- **Admin consistency pass** (Shopify's rules, written down in `docs/admin-design-rules.md`). Badge colours follow state: Active is green, Draft blue, Archived neutral; *Unfulfilled* and *Order request* are amber instead of the brand colour; *Default* and *Main* are blue. Product status looks the same on every page. Only one primary button per page (Themes, Taxes and Notifications had two or more). Empty states now say what to do next, and weight and edition size have an upper limit in the form. 130 repeated inline styles became spacing classes on a 4px grid.
- **Searchable pickers for products and collections.** In discounts, *Specific collections* and *Specific products* no longer show a cramped multi-select list: a **Browse** button opens a dialog with a search box and a checkbox per item, the choice shows as removable chips, and picking something also selects the matching *Specific…* option. The save bar notices the change. Without JavaScript the plain list still works.
- **Toasts in the admin.** Messages after an action (*Saved.*, *Order created.*, *Enter a tracking number.*) no longer push the page down as a banner: they float at the top of the screen like Shopify's toasts. A success leaves by itself after 5 seconds (it waits while you hover or focus it), an error stays until you dismiss it with × or Escape, and screen readers hear them (errors as alerts, successes politely). The storefront keeps its inline messages.
- **Confirmation dialogs and a loading bar in the admin.** Anything that used to open the browser's `confirm()` box (forms and buttons with `data-confirm`, *Discard* in the save bar, replacing text with a template) now opens a proper modal: the question is the heading, the rest explains the consequence, *Cancel* sits next to a button named after the action (*Delete page*, *Publish draft*), and destructive actions are styled as such. It is a native `<dialog>`, so focus stays inside and Escape cancels. A thin progress bar at the top of the screen shows while a form is submitted or a page is loading.
- **Save bar, closer to Shopify's.** The bar now disappears again when you type the old value back, *Discard* resets the form (a form can ask first with `data-discard-confirmation`), *Save* shows a spinner and locks the bar while it saves, and while changes are unsaved a link to another page does not open: the bar shakes and a screen reader is told to save or discard first (the shake is replaced by an outline for visitors who ask for reduced motion). Leaving by other means still asks the browser to confirm. No migration.
- **Admin polish.** The *Publish draft* and *Discard draft* buttons on Themes now line up with the others. Forms with a Save button get a **contextual save bar** at the top of the screen, like Shopify's: it appears as soon as you change something ("Unsaved changes", *Discard*, and the form's own Save button), stays in view while you scroll, is announced to screen readers, and the browser warns before you leave with unsaved changes. Without JavaScript the normal Save button stays at the bottom. The CSV import steps opt out. **Wording is now general e-commerce:** "piece/pieces" became "item/items" across the admin, the shop, the default policies and emails, and **Mintage** became **Edition size** (product form, Stock, collection rules; shown on the shop as "Limited to N"). The CSV column is now `edition_size`; files that still use `mintage` import as before. No migration.
- **First-run setup needs no token.** Open `/admin/setup` through Cloudflare Access and the email Access already verified becomes the owner (shown fixed, taken from the verified Access token and never from the form); you only choose a password. `ADMIN_SETUP_TOKEN` is now optional and used only when a request has no Access email (local development, service tokens). Before the first visit, make sure your Access policy allows only you, because the first person it admits can create the owner. No migration.
- **Customer segments.** Customers → *Segments* saves a named group of people, defined by filters that are all combined: paid orders (at least / at most), amount spent, last order within or more than N days ago, country of the last order, newsletter subscribed or not, and account (any, verified, guest only). The Segments page shows each group with its size; opening one lists its people and *Export* downloads just them (needs the export permission, and both are written to the data access log, by segment id). A newsletter campaign can now be aimed at a segment: choose *Audience* in the draft, and on send it goes only to the confirmed subscribers who match at that moment; the audience is still snapshotted, and the campaign keeps the segment's name. A segment used by a draft campaign can't be deleted, and a campaign whose segment is gone refuses to send instead of falling back to everyone. Filters use only columns that are not sealed (names and emails stay encrypted), are validated on the server and bound as parameters. At most 50 segments. Migration `0024_customer_segments.sql`.
- **CSV product import and export.** Products → **Export** downloads every product (drafts and archived included) as `products.csv`: one row per variant, with title, status, description, type, tags, specs, price, SKU, quantity, weight, mintage, position, photos and up to three options. Products → **Import** takes the same format (or the downloadable template), checks the whole file and shows a review — what will be added, updated and which variants removed, with every problem listed by line — before anything is saved; applying re-checks the file, so a stale or edited one writes nothing. A product is matched by its handle (URL name). Only the columns in the file are applied; empty `title`, `price` and `status` cells keep their values. `quantity` uses the Stock page's guard, so a count changed by a checkout in the meantime is reported instead of overwritten. Photos are never fetched from links: `images` takes `/images/…` paths and photos already uploaded. Export cells that a spreadsheet would run as a formula are prefixed with an apostrophe, and the import removes it again. Limits: 1 MB, 2,000 rows, 300 products per file. The URL names `import` and `export` are now reserved. No migration.
- **Live parcel tracking for DHL, InPost and Ukrposhta**, next to Nova Poshta. Ship an order with the carrier id `dhl`, `inpost`, `ukrposhta` or `nova_poshta` (they are listed in `store.config.ts`; add the ones you use) and the status refreshes on its own: every 30 minutes by cron, from the admin's *Refresh tracking*, and when the buyer opens their order (never more often than once an hour, and every 3 hours for DHL). Delivery is recorded automatically, and every change of status is a line in the order's history. **DHL** needs a free key from developer.dhl.com (Settings → Notifications & integrations → *Parcel tracking: DHL*); its quota is 250 lookups a day and one call every 5 seconds, so Bitpify asks about at most three parcels per run, the least recently checked first. **InPost** needs no key; a parcel locker counts as delivered when the buyer picks it up, a courier parcel when it is delivered. **Ukrposhta** needs the status-tracking bearer from your contract. Nova Poshta is unchanged. A carrier that isn't configured is skipped silently; any other carrier still keeps its number and link. No migration.
- **Slideshow and video sections.** Both can be added to the home page and to every product, collection and page template. The **Slideshow** (up to 8 slides, each with an image, description for screen readers, heading, text and a button) scrolls and snaps natively, so it works by swipe, trackpad and keyboard (arrow keys on the focused track) even without JavaScript; arrows and dots are optional, and *Change slides automatically* is off by default, pauses on hover and focus, has a pause button, and is switched off for visitors who ask for reduced motion. The **Video** section takes a YouTube or Vimeo link or a direct https link to an `.mp4`/`.webm`. YouTube and Vimeo show a cover and a play button, and contact the video host only after the visitor presses play (privacy-enhanced `youtube-nocookie.com`, Vimeo with do-not-track); a direct file is a native player that does not preload. The Content-Security-Policy gains `frame-src` for those two hosts and `media-src 'self' https:`; scripts still come only from this site. No migration.
- **API keys in Settings, like Shopify.** Settings → Notifications & integrations now has a card each for **Resend** (email), **ntfy**, **Telegram** and **Nova Poshta**: paste the key, confirm with your password, done — no wrangler, no redeploy. Keys are stored encrypted (AES-256-GCM, key derived from `PASSWORD_PEPPER`, so a copy of the database alone reveals nothing), are never shown back (the card says *Saved here*; type to replace, or tick *Remove*), beat a Worker variable of the same name and fall back to it when removed. Each key is checked for its format (a Resend key starts with `re_`, the ntfy address must be a public https URL, the docs' example values are refused). Only the owner sees the forms; every change is in the data access log and sent as an alert on the channels that were set up *before* the change. Payment, customer-data and sign-in secrets (BTCPay, the encryption keys, the pepper, Turnstile, Access) stay in the Worker config on purpose: the Worker can't start without them. Rotating `PASSWORD_PEPPER` makes saved keys unreadable, so they are ignored until entered again. Migration `0023_integration_secrets.sql`.
- **Cart drawer.** Theme → Cart → *Cart type* can be set to **Drawer**: the header cart icon and a successful *Add to cart* slide a cart in from the right instead of leaving the page. It lists the lines with quantity steppers and remove, shows the live total and any automatic discount, and links to checkout. It traps focus, closes with Escape, the backdrop or the close button, returns focus to what opened it, and respects *reduce motion*. Cart contents come from the same local cart as the cart page; products the current page doesn't know are fetched from the new `GET /api/cms/cart-lines` (public data only, drafts and archived left out, 60 requests per IP per minute). The default stays **Page**, so nothing changes for an existing shop, and the cart and checkout pages never show the drawer. No migration.
- **Section-editable product, product grid and page templates, and custom page templates.** The theme editor's page switcher now has **Product page**, **Collection page** (it also styles *All products*) and **Page** next to the home page. Each template is a list of sections around one fixed main section — *Product*, *Product grid* or *Page content* — that you can drag above or below other sections but never remove or hide: image banner, rich text, featured products, collection list, image with text, blog posts, multicolumn, collapsible content and email signup all work there. The main sections have their own settings: gallery on the left or right, breadcrumb, description and specifications on the product; 2–5 columns, the title and image, and the stock filter and sorting on the grid; narrow or wide text, alignment and the visible title on pages. **Custom page templates** (up to six, named in the editor with *New page template*) are separate layouts for pages like a landing page; Admin → Pages → *Template* picks one per page, and a page whose template is deleted falls back to the default page template. Nothing changes for an existing shop: its themes get the three main sections alone, which draw the pages exactly as before. A template that holds only its main section costs no extra queries. Migration `0022_page_template.sql`.
- **Product weights and weight-based shipping rates.** A product carries its weight in grams (Products → *Weight (g)*, whole grams, optional), and a shipping rate can be limited to a weight range like “Standard up to 500 g” or “Heavy from 500 g”. Checkout and the live preview count the cart's weight — a product without one counts as 0 g — and offer the rates that fit both the order value and the weight; the staff order-page quote does the same. Variants inherit their product's weight. Migration `0021_weights.sql`.
- **Per-country VAT, with a Shopify-style mode switch.** Settings → Taxes first picks how the shop handles VAT: **Don't charge VAT** (not registered — nothing is calculated, charged or shown, saved rates are kept), **Prices include VAT** (EU-style: the listed cents are the gross, and checkout, receipts and invoices show the tax inside the total), or **Add VAT at checkout** (Shopify's default display: prices are pre-tax and the buyer's country's rate is added to the invoice). One rate per country underneath. Every order keeps the rate, the VAT and the mode it was priced with — its invoice restamps them with the shipping actually charged — so later changes never rewrite a past receipt. The taxable base is each line after the order-wide discount is allocated across lines, plus shipping, rounded per line. Migration `0020_vat.sql`.
- **Accessibility checks in the end-to-end suite.** Every storefront, account and admin page is scanned with axe-core (WCAG 2.0, 2.1 and 2.2, levels A and AA) on each `npm test` run, so a page that ships a violation fails the suite. Fifty-six labels across the account and admin forms are now wired to their inputs with `for`/`id`, the way the checkout form already was: a screen reader announces every field. The scan runs the DOM rules; contrast and focus visuals are the manual half of the pass, still to come.
- **A real BTCPay Server in regtest for the e2e suite.** `npm run regtest` stands up Bitcoin Core, NBXplorer and BTCPay Server (the image trio and environment a generated btcpayserver-docker deployment uses) and onboards a store headlessly: the admin over BTCPay's documented new-account Basic-auth window, an EUR store, a generated on-chain wallet, an API key with only the permissions checkout needs, a signed store webhook and 101 mined blocks. `REGTEST=1 node test/run.mjs` then runs the same suite against it: a buyer wallet pays over bitcoind's RPC, mined confirmations settle invoices, and BTCPay itself delivers every webhook — creation, 0-conf Processing, Settled, invoices the shop did not issue, voids, late payments and the missed-webhook cron path all run for real. A `Regtest e2e` workflow (`workflow_dispatch`, an ubuntu runner with Docker) runs the whole thing in one press. Only the steps that simulate what a real server would never do — forged deliveries, concurrent Settled races, rewritten invoice amounts — stay on the mock in the default run; see `test/regtest/README.md`.
- **Automatic BTCPay invoice at checkout.** `payment.autoInvoice` defaults to on: reserving stock creates the invoice and the buyer is sent to the BTCPay checkout. If BTCPay is down, the order stays reserved, staff are notified, the buyer sees the manual-invoice page, and the every-minute job retries up to five times (after 1, 5, 15 and 60 minutes). The staff “send invoice” action is unchanged, and it is the whole flow when the flag is off. A retry never creates a second invoice for the same order.
- **Store search.** A search icon in the header (Theme → Header → *Show search icon*) opens `/search`, which finds products by name, SKU, variant, type, tags, specs and description, plus collections, pages and blog posts. Every word must match; name matches rank first. Only what visitors can already see is searched: drafts, archived products, hidden pages and scheduled posts never show. Results stay out of search engines. The same search is available as JSON at `/api/cms/search` for a storefront hosted elsewhere, and the admin search box now finds products too (drafts and archived included, for staff with *Products*).
- **Staff permissions.** The owner picks what each staff member can open: orders, customers, exporting customer data, products and stock, discounts, pages and blog, theme, shipping, analytics, newsletter and store settings (Settings → Staff → *Edit access*). The menu, Home and search show only those areas; anything else answers "You don't have access". One check runs before every admin route, and unknown admin paths are owner-only. Access changes are in the data access log. Closes review finding R8.
- **Two official logos.** *Coin b* is the product logo: it now sits at the top left of the admin, on the sign-in page, in the "Powered by Bitpify" badges and as the favicon, the way Shopify's bag sits in its admin. *Price Tag* stays as the secondary logo for the README, banner and social preview. Both ship as full SVG sets in `.github/assets` (`bitpify-b-*`, `bitpify-tag-*`), described in `BRAND.md`.
- CI on GitHub Actions: typecheck, unit and end-to-end tests on every push to `main` and `dev` and on every pull request, plus an audit of the runtime dependencies.
- `CHANGELOG.md`, and an *Upgrading* section in the README: restore point, migrations, deploy, rollback and backups.

### Security
- **The access log now covers every staff view of customer data**, as SECURITY.md and the threat model promise. The dashboard's recent orders, admin search results, the customers and subscribers lists, the shipping-address form, and the customer page's staff actions (note edit, staff-sent password reset, forced sign-out, account erasure) now write `cms_pii_access` entries. Previously only order, customer and export pages logged.
- **Local dev is opt-in.** Skipping Cloudflare Access or Turnstile requires `DEV=1` and a request host of localhost, 127.0.0.1 or ::1. `PUBLIC_URL` pointing at localhost no longer does it, and any other host keeps both checks even when `DEV=1`. `DEV_INSECURE_COOKIES` uses that same gate, so cookies stay `Secure` on any other host. Outside that local-dev request the Worker refuses to serve (503) if a configured value is still a published placeholder from `.dev.vars.example` (including the customer-data private key, the password pepper, the order-link secret and the setup token), or a required production value is missing. The error names the variable and does not include the value.
- **Threat model** in `docs/threat-model.md`: assets, actors, trust boundaries, every mitigation with the file and test behind it, and the findings of an internal review. It is the starting pack for the external review.
- **Payments only count on invoices the shop issued** (review finding R1, high). A BTCPay invoice created some other way on the same store (a pay button, another plugin) whose metadata named a shop order could mark that order paid, whatever its amount. Every invoice the shop creates is now recorded with its amount, and only those, at exactly that amount, can mark an order paid. Money on any other invoice that names an order flags it for attention. Migration `0015_order_invoices.sql`.
- **Confirming an account email needs its password** (R2). Someone who registered your email with a password they know can no longer read your orders after you click "confirm". If you didn't sign up, "Forgot password" still works and replaces their password.
- **At most 10 new orders per IP per hour** (R3), on top of 2 unpaid orders per email, so one person can't reserve a whole limited drop. Set it with `limits.maxOrdersPerIpPerHour` in `store.config.ts`.
- Removing a passkey and changing a password need the current password, throttled like sign-in (R4, R5).
- Throttle tables store keyed hashes of IP addresses, never the addresses (R6).
- Account forms check the hostname Turnstile reports, like checkout already did (R7).
- **No inline scripts anywhere.** Every page Bitpify renders now sends `script-src 'self' https://challenges.cloudflare.com` and `script-src-attr 'none'`, without `'unsafe-inline'`. Admin scripts moved to `public/js/admin.js` and `public/js/passkey.js`, and inline `onclick` and `onsubmit` handlers were replaced by data attributes. An injected `<script>` or `onclick=` no longer runs. Account pages inside an external storefront's HTML (`SITE_SHELL_URL`) keep `'unsafe-inline'`, since that HTML is outside Bitpify's control.
- **Confirming a newsletter subscription needs a click.** The confirm link now opens a page with a Confirm button, and only sending the form subscribes, the way the email-verification and unsubscribe links already worked (mail scanners prefetch links). A prefetching scanner can no longer subscribe an address that someone else typed into the signup form.
- **The per-email cap on unpaid orders is enforced inside the reservation batch.** The count ran before the batch, so concurrent checkouts from many IPs could all pass it and all reserve. A new guard (migration `0019_order_email_guard.sql`) aborts the reservation with `too_many_open_orders` before any row is written. Emails are Unicode-normalized before indexing, so compatibility spellings of one mailbox count as one.
- **Per-IP budgets on the public API.** The analytics beacon, store search and a code-less discount preview did unthrottled D1 work per request, so a script could spend the day's D1 rows — and with them, checkout — at line rate. Each now claims a keyed throttle row per call (60 a minute per IP, never storing the address), and oversized bodies are refused on `Content-Length` before they are buffered. Checkout POSTs get the same early size refusal. The wrong-code throttle on previews is unchanged.
- **The configured currency is checked at load.** Prices are minor units, and BTCPay invoices are created and verified as cents ÷ 100 — so a zero- or three-decimal code (JPY, KWD) would have produced mispriced invoices that still counted as paid, and a typo like `euro` only failed at the first order. `store.config.ts` now fails fast unless the code is three letters with exactly two decimals.

### Changed
- **Local dev also accepts the docker-host alias.** With `DEV=1`, a request whose host is `host.docker.internal` — how a containerized dependency (BTCPay in regtest, any docker-compose service) calls the dev Worker running on its host — counts as local dev, like `localhost`, `127.0.0.1` and `::1`. Nothing changes without `DEV=1`, and the alias carries no more trust than the spoofable `Host: localhost` a dev server already accepts: production never sees either.
- **Voiding a replaced invoice now also speaks BTCPay 2.x.** `markInvoiceInvalid` had a single, store-scoped route — `/api/v1/stores/{store}/invoices/{id}/status` — which current BTCPay has removed (only `/api/v1/invoices/{id}/status` remains), so on a 2.x server a staff "send a new invoice" could never void the old invoice and retried forever. It now falls back to the plain route the way `getInvoice` already did. The Greenfield permission for marking invoices invalid or settled is `btcpay.store.canmanageinvoicestatus`; `canmodifyinvoices` — which the README used to ask for — allows neither. The regtest setup script and the docs now ask for the right one.
- **The development toolchain no longer trips Dependabot.** miniflare 4 pins exact nested `undici` and `sharp` versions that carry the 25 open Dependabot alerts (23 undici, 2 sharp — development-only; the Worker ships none of them). `package.json` overrides now hold miniflare's `undici` at `^7.30.2` and `sharp` at `^0.35.5`, the same versions wrangler's own bundled miniflare already uses, and the lockfile is clean (`npm audit`: 0). Remove the overrides when miniflare 5 is stable and the dev dependency moves to it.
- **Unpaid order requests expire after 48 hours** unless Admin → Settings → Privacy sets another window (`0` keeps them). Stock returns and the buyer’s details are erased.
- **Replacing a BTCPay invoice voids the previous one first.** If BTCPay rejects the void, the new invoice is not created, staff are notified, and the void is retried. Invoices and webhooks with no store id, or a different one, are ignored.
- **Expired and invalid invoices can release their stock.** `payment.expiryStock` defaults to `release`. After `payment.expiryGraceMinutes` (default 60) the order expires and the reserved stock goes back. A payment during the grace still completes the order. A payment after the release is flagged, not accepted as paid. A partial payment is not released. Set `expiryStock` to `hold` to keep the old behaviour (flag only). `Processing` still waits for confirmations; the order is paid when BTCPay reports `Settled`.
- Shop defaults are generic. `store.timeZone` sets the IANA zone for admin dates and analytics (default `UTC`). `payment.signedOff` defaults to false. `checkout.optionalAck` is an optional checkout checkbox, off unless you set a label, stored as `ack_optional`.
- Owner alerts (new orders, paid orders, payment problems) go through one notifier. It reads `NTFY_TOPIC_URL`, and still sends the optional Telegram message.
- The email confirmation link opens a page that asks for the account password (unless you are already signed in), and the email says so.
- Admin header: the Bitpify logo top left, and the store's name in a chip top right, next to your avatar. The sign-in page shows "Admin for <store>".
- The theme editor and print pages have the Bitpify favicon; browsers no longer ask for a missing `/favicon.ico` there.
- README screenshots of the admin re-taken with the new header.
- `test/reset.sh` fails with the server log when `wrangler dev` doesn't start, instead of continuing.
- `package.json` declares Node 22.6 or later.
- **The test suites are typechecked too.** A second tsconfig (`tsconfig.test.json`) includes `test/` with Node's types alongside the Workers types, wired as `npm run typecheck:test` and a CI step. Twenty-one pre-existing errors in four suites surfaced and were fixed: Node-vs-Workers `CryptoKey` clashes, `ArrayBuffer` types through the webhook helper, a duplicated `DB` binding and a duplicated `buyer` key.
- **A default Windows clone works.** `.gitattributes` keeps every text file LF, so `core.autocrlf=true` checkouts no longer break the migration parser behind `npm run test:unit` (the parser in `test/sql.ts` tolerates CRLF anyway). The Access JWT tests skip with a message instead of erroring the suite when the `openssl` CLI is missing, and the README and CONTRIBUTING now say which scripts need a POSIX shell.

### Migrations
- `0023_integration_secrets.sql`: the `integration_secrets` table (name, encrypted value, who and when).
- `0022_page_template.sql`: `pages.template`, the id of a custom page template (`''` = the default page template).
- `0021_weights.sql`: `products.weight_g` (grams, nullable) and `shipping_rates.min_weight_g`/`max_weight_g` brackets.
- `0020_vat.sql`: the `tax_rates` table (ISO country → VAT in basis points) and `orders.vat_rate_bps`/`orders.vat_cents`/`orders.vat_mode` — the rate, the VAT and the pricing mode an order carries.
- `0019_order_email_guard.sql`: the `order_email_guard` abort table that enforces `limits.maxOpenOrdersPerEmail` inside the reservation batch.
- `0018_auto_invoice.sql`: retry bookkeeping and the stock-release clock on `cms_order_meta`.
- `0017_optional_ack.sql`: renames `orders.ack_maker_funding` to `ack_optional`. Existing 0/1 values are kept.
- `0016_staff_permissions.sql`: adds `cms_admins.permissions`. Existing staff keep every area they had; narrow them in Settings → Staff.
- `0015_order_invoices.sql`: records the BTCPay invoices the shop creates, and copies in each order's current invoice. An invoice an order replaced *before* this migration isn't known, so a late payment on one is flagged for attention instead of marking the order paid; check it in BTCPay and use *Mark as paid* if it is right.

## 0.4.0 — 2026-11-22

### Added
- **Product variants**: up to 3 options per product; each variant has its own price, stock, SKU and photo. (#8)
- **Collections**: manual, or automated by tag, type, price, stock or mintage; storefront pages with sorting and filters; collection settings in the theme editor. (#9)
- **Discounts**: codes and automatic discounts; amount off products or the order, buy X get Y, free shipping; minimums, usage limits, one use per customer, dates. Limits are enforced in the same database batch as the order. (#10)
- **Pages, blog and policies**: pages, blogs with scheduled posts, tags and an Atom feed, and refund, privacy, terms, shipping and contact policies. Markdown with a live preview; raw HTML is never rendered. (#11)
- **Shipping zones and rates**: zones of countries with rates limited by order value; the buyer picks a rate at checkout and it pre-fills the invoice. (#12)
- **Analytics without cookies**: visitors, sales, funnel, pages, referrers, countries, devices and products. No IP address is stored; a visitor is a hash that changes every day. (#13)
- **Order tools**: edit an order request before invoicing it, record returns with restock and refund, print packing slips and invoices, bulk actions on the order list. (#15)

### Changed
- README: features grid, even screenshot gallery, roadmap by stage. (#14, #15)

### Migrations
`0008_variants` · `0009_collections` · `0010_discounts` · `0011_content` · `0012_shipping` · `0013_analytics` · `0014_order_tools`

## 0.3.0 — 2026-11-22

### Added
- **Theme editor**: a Shopify-style live customizer for colors, fonts (26 self-hosted, or your own), logo, favicon, buttons, cards, layout, and drag-and-drop sections for the header, home page and footer. Drafts, desktop and mobile preview, publish, and version history. (#7)

### Migrations
`0007_theme`

## 0.2.0 — 2026-11-22

### Added
- **Storefront**: home page, product grid, product pages with galleries and specs, cart with live stock, and the checkout, with live BTC estimates. (#5)
- Products, prices and photos (R2) managed in the admin. (#5)

### Migrations
`0006_products`

## 0.1.0 — 2026-11-21

### Added
- Generic Bitcoin-only store back office, extracted from a production shop: admin, customer accounts, BTCPay invoices, order flow, parcel tracking, newsletter. (#1)
- Customer data sealed with X25519 + AES-256-GCM, a blind index for emails, retention rules and an access log. (#1)
- Admin protected by Cloudflare Access, a peppered password and passkeys. (#1)

### Migrations
`0001_shop` … `0005_admin_passkeys`

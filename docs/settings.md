# Where each setting lives

Bitpify can run on a Worker you deploy yourself or as a managed service where the merchant has no Cloudflare account. So a setting a merchant should change lives in **Admin → Settings** (saved in the database, in the activity log). `store.config.ts` stays as the **default** for self-hosters and tests: a value saved in the admin wins, and deleting it brings the file value back.

The rule: the owner edits business settings in the admin; platform and security configuration is not exposed there.

| Setting | Where to change it | Status |
|---|---|---|
| Store name, contact email, low-stock alert | Settings → Store details | In the admin |
| Scheduled report email (off, weekly or monthly, to the owner accounts; needs email set up; not sent while the store is suspended) | Analytics → Reports (owner) | In the admin |
| [Reports you build yourself](reports.md), up to 100; each can be emailed weekly or monthly (owner) | Analytics → Reports → Your reports | In the admin |
| Search engine description | Settings → Store details | In the admin (part 1) |
| Time zone | Settings → Store details | In the admin (part 1) |
| Backorders: the ship date of a product or variant (none by default) | Inventory, or the product CSV | In the admin |
| Order limits (per item, per email, per IP) | Settings → Order limits | In the admin (part 1) |
| Logo, favicon, menus, announcement, colors, fonts, tagline and footer text | Online store → Themes | In the admin |
| Password protection (on/off, the store password, the message on the password page) | Online store → Preferences | In the admin |
| Page caching (on/off, how long a copy is kept; off by default, see [html-caching.md](html-caching.md)) | Online store → Preferences | In the admin |
| AI shopping agents: reading the catalog, and preparing orders the buyer finishes (both off by default, see [ucp.md](ucp.md)) | Online store → Preferences | In the admin |
| Product feed for shopping services (off by default, see [product-feed.md](product-feed.md)) | Online store → Preferences | In the admin |
| Storefront API for a shop front of your own: on/off, and the websites that may use it (off by default, see [storefront-api.md](storefront-api.md)) | Online store → Preferences | In the admin |
| Admin API: on/off and tokens (owner only; off by default, see [api.md](api.md)) | Settings → API access | In the admin |
| Languages: default language, other languages, language switcher (one language by default, see [i18n.md](i18n.md)) | Online store → Preferences | In the admin |
| Machine translation monthly limit (characters a month, default 500,000; 0 = no limit; see [i18n.md](i18n.md)) | Online store → Preferences → Languages → Translate missing text (owner only) | In the admin |
| Custom fields for products and collections (which exist; their values are on each product and collection) | Settings → Custom fields (owner) | In the admin |
| [Content types](content-types.md) and their entries | Content → Content types | In the admin |
| Abandoned checkouts (save carts that get an email but no order) | Settings → Checkout text | In the admin |
| [Checkout questions and rules](checkout-blocks.md): your own texts, questions and tick boxes at checkout, when an order can’t be sent or a delivery option isn’t offered (none by default) | Settings → Checkout questions and rules (owner) | In the admin |
| [Directory of apps and themes](directory.md): bitpify.com's, another one's address, or `off` | `DIRECTORY_URL` in `wrangler.toml` | Deployment |
| Shipping zones and rates | Settings → Shipping | In the admin |
| Carriers you ship with: tick and order them from a built-in international list, or add your own with its https tracking address (`{n}` = the number). Until saved, the `carriers` list in `store.config.ts` is offered | Settings → Shipping → Choose carriers | In the admin |
| Carriers for labels and live prices: sender details, usual parcel, default product weight, test mode for FedEx, UPS, DHL Express and DHL Parcel Germany (all off by default, see [carriers.md](carriers.md)) | Settings → Shipping → Carriers | In the admin |
| HS code and country of origin for customs papers (shown once a worldwide carrier is set up, see [carriers.md](carriers.md)) | Products → a product → Customs | In the admin |
| A rate's price from a carrier, with an extra percentage or amount and a price for when the carrier gives none (see [carriers.md](carriers.md)) | Settings → Shipping → a zone's rates | In the admin |
| A rate's delivery: to an address, pickup (area shown before payment; address and instructions shown once paid) or locker / parcel shop | Settings → Shipping → a zone's rates | In the admin |
| Local delivery on a rate: postal codes, delivery times with a limit, hours of notice, days ahead, closed days (none by default; see [local-delivery.md](local-delivery.md)) | Settings → Shipping → a zone's rates | In the admin |
| Phone number at checkout per zone (follow the store, optional, not asked; never more than the store) | Settings → Shipping → a zone | In the admin |
| Markets: countries, the currency buyers see, exchange rate, price change, rounding, prices per item, an address of its own and its language (none by default; see [markets.md](markets.md)) | Settings → Markets (owner) | In the admin |
| Suppliers and purchase orders (see [purchasing.md](purchasing.md)) | Products → Purchase orders | In the admin |
| Stock locations: name, country, active, sells online, countries it ships to, order they are used in (none by default: one count per item) | Settings → Locations; counts and moves in Inventory | In the admin |
| VAT mode and rates | Settings → Taxes | In the admin |
| Tax classes: reduced or zero rates per country, and the class of a product (none by default; see [Taxes](#taxes)) | Settings → Taxes (owner), and the product's page | In the admin |
| Business buyers: company and VAT number at checkout, the shop's own VAT number, reverse charge (off by default; see [Taxes](#taxes)) | Settings → Taxes (owner) | In the admin |
| Payment terms of a company: days to pay, the most it may owe, pause while overdue (none by default; see [business buyers](business.md#payment-terms)) | Customers → Companies → a company (owner) | In the admin |
| Import duties and taxes per delivery country: collected at checkout or paid on delivery, rates, thresholds and rates per HS code (none by default; see [duties.md](duties.md)) | Settings → Taxes (owner) | In the admin |
| Tax report and its CSV | Settings → Taxes → Report (staff: Store settings and Orders; the CSV also needs Export) | In the admin |
| Policies, pages, blog | Settings → Policies, Pages, Blog | In the admin |
| Email wording, and the email look (logo in the top bar, light or dark) | Settings → Email templates | In the admin |
| Rules: email staff or tag orders and customers when something happens (none by default; see [rules.md](rules.md)) | Settings → Rules (owner) | In the admin |
| Webhooks | Settings → Webhooks | In the admin |
| Retention periods (after delivery, after shipping, contact after an unpaid order closes, expired invoices, logs) and order-request expiry | Settings → Privacy & data | In the admin |
| Email, alerts and tracking keys (Resend API key and webhook signing secret, email alert recipients, ntfy, Telegram, carriers) | Settings → Notifications & integrations | In the admin, sealed |
| Staff, permissions, two-step policy, sessions | Settings → Staff | In the admin |
| Payment terms (confirmations: 0, 1, 2 or 6 with BTCPay Server, 1 to 6 once Bitpify Payments is saved as the payment app; invoice window, auto-invoice or approve by hand, expiry and grace, reminder, overpayment threshold, sign-off) | Settings → Payments (owner) | In the admin (part 2) |
| Transaction link for buyers (block-explorer link with `{txid}`; empty = buyers see no transaction) | Settings → Payments (owner) | In the admin |
| Payment app: Bitpify Payments or BTCPay Server, and its connection (server, store id, API key, webhook secret) | Settings → Payments (owner, password, tested before saving) | In the admin (part 3) |
| Email sender (`MAIL_FROM`) | Settings → Notifications & integrations (owner, password) | In the admin (part 2); the domain must be verified with the mail provider |
| Optional checkout checkbox, "Why shop with us" points | Settings → Checkout text | In the admin (part 2) |
| Phone number at checkout (required, optional, not asked) | Settings → Checkout text | In the admin |
| Store credit (on/off, off by default; outstanding total) | Settings → Store credit (owner) | In the admin |
| Point of sale (on/off, off by default; the counter's country, for VAT; for how many days items can be exchanged there, 0 by default; see [point-of-sale.md](point-of-sale.md)) | Settings → Point of sale (owner) | In the admin |
| Gift cards (on/off, off by default; outstanding total) | Settings → Gift cards (owner) | In the admin |
| Tips at checkout (on/off, up to three percentages, custom amount, largest tip) | Settings → Checkout text | In the admin |
| Pay what you want (minimum, suggested price, maximum) | Products → the product → Pricing | In the admin |
| Header navigation links | Online store → Themes → menus | In the admin (theme editor) |
| Custom domain, `PUBLIC_URL`, Turnstile keys | `wrangler.toml` / secrets | Operator action on managed hosting: a domain needs Cloudflare routing and DNS, and Turnstile keys belong to the platform account |
| Currency | `store.config.ts` | Stays in the file: it cannot change once there are orders |
| Order ID prefix, `sealDomain` | `store.config.ts` | Stays in the file: identity of existing orders and encrypted data |
| Customer-data keys, password pepper, order-link secret | Worker secrets | Stays outside the admin on purpose: losing or changing them breaks existing data |

## Taxes

**This is not tax advice.** Bitpify calculates with the rates and rules below. Whether they are right for your business, your products and the countries you sell to is a question for an accountant.

### Rates and tax classes

The delivery country decides the rate. A country without a standard rate in *Settings → Taxes* is not taxed.

A tax class is a different rate for some products, such as *Reduced*. It has a rate per country and, optionally, one rate for all other countries. Where a class has no rate for a country, the standard rate applies, never none. A zero-rated class is one with 0 in *Rate in all other countries*. A product gets its class on its own page; its variants share it. Gift cards carry no VAT when they are sold.

An order can then have several rates:

- VAT is rounded per line, after the line's share of the discount.
- What a price rule took off a line stays on that line. Discount codes, automatic discounts and subscription savings are spread over all lines by value, also a discount that was only for some products.
- **Shipping follows the goods:** it is split over the rates in proportion to what the goods at each rate cost. If the goods cost nothing, it has the highest rate. Some countries see this differently (for example, one rate for the whole parcel), so check it with your accountant.
- A bundle has the class of the bundle product, not of its items. Sell items with different rates separately if your country asks for that.

The order keeps the rates it was sold at. Changing a rate, a class or the VAT mode never changes an order that was already placed, also when its invoice is made later.

### Business buyers and reverse charge

Turn on *Offer "Buying for a business" at checkout* and enter your own VAT number. Buyers can then give a company name (required for a business) and a VAT number.

An order is sold **without VAT** only when all of this is true at the moment it is placed:

1. VAT is on, and the shop has its own EU VAT number.
2. The order is delivered to an EU member state other than the shop's.
3. The buyer's VAT number is from that same country (Greece writes EL).
4. The buyer does not collect the order in person.
5. VIES, the European Commission's service, says the number is valid.

In every other case VAT is charged as usual. If VIES is down, slow or says no, the sale goes on with VAT and the buyer is told why. If a page showed a total without VAT and VAT is due after all, the buyer sees the new total before anything is ordered. An answer from VIES is reused for up to an hour. Northern Ireland (XI) numbers are not supported.

With *Prices include VAT* the buyer pays the listed price less the VAT in it, for shipping too. With *Add VAT at checkout* nothing is added. The order page, emails, invoice and packing slip say *Reverse charge* and show the company and VAT number; the invoice also shows your VAT number. For goods your accountant may want other words, such as a note on intra-Community supply.

The order keeps the result, the date and the VIES consultation number, and stays without VAT when it is edited, exchanged, reopened or invoiced again. If staff change the delivery country before the invoice is made, VAT is charged again; after that the country can't be changed. A subscription is checked again for every renewal.

Things the shop can't know: whether the goods really left the country (keep proof of transport), and special areas such as the Canary Islands, which are in Spain but outside the EU VAT area.

### Privacy

The company name and VAT number are stored encrypted with the buyer's other details and **erased with them** (*Settings → Privacy & data*). Many countries want invoices, and the VAT numbers for a recapitulative statement, kept for years. Export the tax report for each period and save the invoices before the details are erased, or set a longer retention period.

### The tax report

*Settings → Taxes → Report* adds up paid and shipped orders by the day they were paid, per delivery country and rate: net, VAT and gross. Orders under reverse charge are also listed one by one.

- Shipping is included. Tips and gift cards sold are left out.
- **Refunds and returns are not deducted.** Refunds sent in the period are listed per country, because a refund does not record which items or rates it is for.
- An order on [payment terms](business.md#payment-terms) counts when it is paid. Those accepted in the period and not paid in it are listed apart, with their VAT, and so are [deposits](selling.md#pre-order-deposits) received.
- An order cancelled after it was paid is not in the report.
- After an erase, the order's country, amounts and consultation number stay in the report; the company and VAT number read *Erased*.
- The CSV has one row per country and rate, one per reverse-charge order, and one per country with refunds. It contains buyers' VAT numbers, so it needs the Export permission and is written to the access log.

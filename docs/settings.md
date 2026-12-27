# Where each setting lives

Bitpify can run on a Worker you deploy yourself or as a managed service where the merchant has no Cloudflare account. So a setting a merchant should change lives in **Admin → Settings** (saved in the database, in the activity log). `store.config.ts` stays as the **default** for self-hosters and tests: a value saved in the admin wins, and deleting it brings the file value back.

The rule: the owner edits business settings in the admin; platform and security configuration is not exposed there.

| Setting | Where to change it | Status |
|---|---|---|
| Store name, contact email, low-stock alert | Settings → Store details | In the admin |
| Search engine description | Settings → Store details | In the admin (part 1) |
| Time zone | Settings → Store details | In the admin (part 1) |
| Backorders: the ship date of a product or variant (none by default) | Inventory, or the product CSV | In the admin |
| Order limits (per item, per email, per IP) | Settings → Order limits | In the admin (part 1) |
| Logo, favicon, menus, announcement, colors, fonts, tagline and footer text | Online store → Themes | In the admin |
| Password protection (on/off, the store password, the message on the password page) | Online store → Preferences | In the admin |
| Page caching (on/off, how long a copy is kept; off by default, see [html-caching.md](html-caching.md)) | Online store → Preferences | In the admin |
| AI shopping agents (UCP read-only catalog; off by default, see [ucp.md](ucp.md)) | Online store → Preferences | In the admin |
| Product feed for shopping services (off by default, see [product-feed.md](product-feed.md)) | Online store → Preferences | In the admin |
| Admin API: on/off and tokens (owner only; off by default, see [api.md](api.md)) | Settings → API access | In the admin |
| Languages: default language, other languages, language switcher (one language by default, see [i18n.md](i18n.md)) | Online store → Preferences | In the admin |
| Machine translation monthly limit (characters a month, default 500,000; 0 = no limit; see [i18n.md](i18n.md)) | Online store → Preferences → Languages → Translate missing text (owner only) | In the admin |
| Custom fields for products and collections (which exist; their values are on each product and collection) | Settings → Custom fields (owner) | In the admin |
| Abandoned checkouts (save carts that get an email but no order) | Settings → Checkout text | In the admin |
| Shipping zones, rates, carriers | Settings → Shipping | In the admin |
| Carriers for labels and live prices: sender details, usual parcel, default product weight (all off by default, see [carriers.md](carriers.md)) | Settings → Shipping → Carriers | In the admin |
| A rate's price from a carrier, with an extra percentage or amount and a price for when the carrier gives none (see [carriers.md](carriers.md)) | Settings → Shipping → a zone's rates | In the admin |
| A rate's delivery: to an address, pickup (area shown before payment; address and instructions shown once paid) or locker / parcel shop | Settings → Shipping → a zone's rates | In the admin |
| Phone number at checkout per zone (follow the store, optional, not asked; never more than the store) | Settings → Shipping → a zone | In the admin |
| VAT mode and rates | Settings → Taxes | In the admin |
| Policies, pages, blog | Settings → Policies, Pages, Blog | In the admin |
| Email wording, and the email look (logo in the top bar, light or dark) | Settings → Email templates | In the admin |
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
| Gift cards (on/off, off by default; outstanding total) | Settings → Gift cards (owner) | In the admin |
| Tips at checkout (on/off, up to three percentages, custom amount, largest tip) | Settings → Checkout text | In the admin |
| Pay what you want (minimum, suggested price, maximum) | Products → the product → Pricing | In the admin |
| Header navigation links | Online store → Themes → menus | In the admin (theme editor) |
| Custom domain, `PUBLIC_URL`, Turnstile keys | `wrangler.toml` / secrets | Operator action on managed hosting: a domain needs Cloudflare routing and DNS, and Turnstile keys belong to the platform account |
| Currency | `store.config.ts` | Stays in the file: it cannot change once there are orders |
| Order ID prefix, `sealDomain` | `store.config.ts` | Stays in the file: identity of existing orders and encrypted data |
| Customer-data keys, password pepper, order-link secret | Worker secrets | Stays outside the admin on purpose: losing or changing them breaks existing data |

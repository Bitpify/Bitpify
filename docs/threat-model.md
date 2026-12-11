# Bitpify threat model

This is the starting pack for Bitpify's external security review, and the map the maintainers use to decide what a change must not break. It covers the code in this repository as of version 1.0.0 (the changes since 0.4.0 are listed under "Internal review" below).

How to use it:
- **Reviewers:** read the overview, then "Threats and mitigations". Every mitigation names the file that implements it and, where there is one, the test that proves it. "Where to look hardest" lists what we are least sure about.
- **Contributors:** if a change touches a trust boundary below, say which row of the table it affects in the pull request.

Severity in this document: **High** = customer data exposed, or goods leave without payment; **Medium** = needs a precondition the attacker doesn't fully control; **Low** = defence in depth, or nuisance.

## What Bitpify is

One Cloudflare Worker serves a whole shop: the storefront, customer accounts, the staff admin and a small JSON API. Payments are on-chain Bitcoin through the merchant's own BTCPay Server. Data lives in Cloudflare D1 (SQLite) and R2 (uploaded images and fonts).

The first deployment sells limited-edition physical Bitcoin collectibles (silver, gold, poker chips). That shapes the model: **a buyer list is a list of people who own Bitcoin and precious metal, with their home addresses.** Leaking it puts people at physical risk, so customer data is the asset everything else is weighed against.

```mermaid
flowchart LR
  subgraph Internet
    V[Visitor / buyer browser]
    S[Staff browser]
    B[(BTCPay Server<br/>merchant-run)]
    X[Other services:<br/>Resend, Turnstile,<br/>parcel tracking, ntfy, Telegram,<br/>mempool.space, Google Translation]
  end
  subgraph Cloudflare
    A{{Cloudflare Access}}
    W[Bitpify Worker]
    D[(D1: orders, accounts,<br/>sealed PII, settings)]
    R[(R2: images, fonts)]
  end
  V -- "HTTPS: shop, /account, /api/cms" --> W
  S -- "HTTPS" --> A -- "/admin + Access JWT" --> W
  W -- "Greenfield API (API key)" --> B
  B -- "webhook (HMAC)" --> W
  V -- "pays invoice" --> B
  W --> D
  W --> R
  W -- "API calls" --> X
  V -- "rate widget" --> X
```

Trust boundaries, numbered for the table below:

| # | Boundary | Who is on the far side |
|---|---|---|
| TB1 | Browser → Worker (shop, account, API) | anyone on the internet, including bots |
| TB2 | Staff browser → Access → Worker (`/admin`) | staff, or whoever holds a staff device or session |
| TB3 | Worker → BTCPay (Greenfield API) | the merchant's BTCPay instance |
| TB4 | BTCPay → Worker (webhook) | anything that can reach the webhook URL |
| TB5 | Worker → D1 / R2 | Cloudflare; whoever obtains a database copy or export |
| TB6 | Worker → mail, Turnstile, tracking, notifications, machine translation | third-party APIs |
| TB7 | External storefront shell (`SITE_SHELL_URL`, optional) | the operator's other site |
| TB8 | Release → template repository (`DEPLOY_TEMPLATE_TOKEN`) → every deployer's copy | whoever holds that token, or can change this repository's workflows; code pushed there is built and run by deployers. The token is limited to that one repository, is not given to the pull-request build, and the workflow does nothing until the repository variable is set |
| TB9 | Key generator page (`docs/key-generator.html`) → the owner's browser | the root of all customer-data encryption is made in this page. The form links to it at the exact commit the template was built from; the page has a deny-all resource policy (it does not stop navigation) and no network code (`test/deploy-template.test.ts`); the pinned commit is the real protection. Whoever can change the file on `main` can change future templates, so changes to it need review like code in `src/` |

## Assets

In order of how bad a loss is:

1. **Buyer and customer personal data:** names, emails, street addresses, phone numbers, order notes, saved addresses, staff notes about buyers. Sealed at rest (see SECURITY.md).
2. **Payment correctness:** an order must only become "paid" when the buyer paid what the shop asked, on an invoice the shop created.
3. **Stock of limited drops:** reservations hold stock before payment; a drop of 21 pieces can be emptied without paying anything.
4. **Staff accounts and sessions:** they can read customer data and change everything else.
5. **Secrets:** `PII_SEAL_PRIVATE_KEY`, `PII_INDEX_KEY`, `PASSWORD_PEPPER`, `ORDER_LINK_SECRET`, `BTCPAY_API_KEY`, `BTCPAY_WEBHOOK_SECRET`, `ADMIN_SETUP_TOKEN`, `ADMIN_CLAIM_SECRET`, `RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`. Keys for Resend, ntfy, Telegram and Nova Poshta may instead be saved in Settings: AES-256-GCM in `integration_secrets`, key derived from `PASSWORD_PEPPER`, name as authenticated data, owner-only, password re-entry, write-only, access-logged and announced on the owner's alert channels (`src/lib/secrets.ts`, `test/secrets.test.ts`). Payment, customer-data and sign-in secrets are deliberately not settable there.
6. **Store integrity:** products, prices, pages, theme. Defacement or a malicious script on the store.
7. **Availability:** the shop taking orders during a drop.

## Actors

| Actor | Can | Wants |
|---|---|---|
| Anonymous visitor or bot | send any HTTP request to TB1 | free goods, buyer data, stock hoarding, spam |
| Signed-in customer | everything above, with a customer session | other customers' orders and addresses |
| Account pre-registrant | register an email they don't own | to read the real owner's orders later |
| Staff (role `staff`) | the admin areas the owner ticked for them | normally nothing bad; a rogue or phished staff member is in scope |
| Owner (role `owner`) | everything | trusted |
| Third party on the same BTCPay store | create invoices there (pay button, another plugin, BTCPay UI) | to mark a shop order paid cheaply |
| Network attacker | observe or tamper with traffic | defeated by HTTPS + HSTS; not modelled further |
| Holder of a database copy | read D1 rows (backup, export, Time Travel) | buyer data |
| Compromised Cloudflare account or Worker code | read secrets and memory | everything: out of scope (below) |

## Threats and mitigations

### TB1: Browser → Worker

| Threat | Mitigation | Code | Test |
|---|---|---|---|
| Change the price of an order | The server re-prices every line from the products table; the client sends only slugs and quantities. Discounts are computed server-side. | `src/core/placeOrder.ts` | `test/orders.test.ts` "ignores the client price" |
| Pay less than a pay-what-you-want minimum, or tip a negative or huge amount | The browser sends only the amount it chose, never a price. It must be a whole number of minor units inside the product's minimum and maximum (a minimum of 0 is not allowed), and any amount on a fixed-price line is refused, not ignored. The reservation batch re-checks the product's terms (pwyw_guard), so terms changed during checkout roll the order back. A tip is one of the offered percentages, computed by the server, or a custom amount up to the cap; it is stored with its cap. Before any invoice is created or re-created the stored amounts are checked again, and an order that no longer adds up is flagged instead of invoiced. Refunds claim their amount in one statement against what was invoiced, so two at once can't exceed it. | `src/core/pwyw.ts`, `src/core/catalog.ts` (`chosenPrice`), `src/core/stock.ts` (`reserveOrder`), `src/lib/autoInvoice.ts`, `src/lib/refunds.ts` | `test/pwyw.test.ts`, `test/run.mjs` "Pay what you want and tips" |
| Read someone else's order | Signed-in view requires a verified email that matches the order. Guest links carry a 128-bit HMAC (`ORDER_LINK_SECRET`) and show the address and email masked. The thank-you summary needs a 256-bit one-time receipt token (24 h) and shows no buyer data. | `src/routes/account.tsx` (`ownsOrder`), `src/lib/orders.ts` (`orderToken`), `src/core/orderSummary.ts` | `test/run.mjs` "someone else's order → 404", `test/orders.test.ts` order summary |
| A pickup address leaks before payment, or a pickup is collected by someone else | A pickup rate's address and instructions are never loaded with the zones, so no storefront page, API or checkout response, webhook, export or pre-payment email can carry them; the only buyer-facing reader returns them for a paid order only. The order keeps the rate id, not the address. The pickup code (6 characters from 29, about 594 million codes) is the handover credential: shown to the buyer only once paid (order link and paid email, like the address), to staff on the order page, sealed in the order, with only its keyed hash stored to keep codes unique and let staff search by it. A forwarded order link of a paid pickup order shows the shop's pickup address and the code, as the paid email does; after erasure it still shows the shop's address (the shop's own, not the buyer's) but no code. | `src/core/shipping.ts` (`loadZones`, `pickupDetails`), `src/lib/pickup.ts`, `src/lib/orders.ts` (`markPaid`) | `test/privacy-shipping.test.ts`, `test/run.mjs` "Privacy shipping kit" |
| Buyer email leaves the shop through an outbound webhook | Off by default. Only an https endpoint the owner added with the password re-entered and the *Include the buyer's email* tick gets it, and the tick cannot be changed later. Only the email is sent (never name, phone, address or note). It is read from the sealed order when the event is sent and signed with the body; the stored delivery holds no buyer data, so the 30-day deletion and erasure still cover it. Erased orders send a null email. The residual risk is the receiver: an owner who ticks it for an untrusted address gives that address customers' emails, so the form says to use it only for a system they run. | `src/lib/webhooks.ts` (`bodyFor`), `src/routes/admin/webhooks.tsx` | `test/webhooks.test.ts` |
| Account pre-hijacking: register a victim's email, wait for them to confirm it, then sign in and read their orders | The confirmation link only confirms the email for someone who knows the account password (already signed in, or types it). The real owner can use "Forgot password" instead, which proves the inbox and replaces the password. **Fixed in this review.** | `src/routes/account.tsx` (`/account/verify`) | `test/run.mjs` "pre-hijacking" |
| Account enumeration | Registration and reset give the same answer and do the same work whether or not the email exists; the inbox gets the difference. | `src/routes/account.tsx` | `test/run.mjs` "identical reply" |
| Password guessing | PBKDF2-SHA256 (100k, the Workers maximum) over an HMAC pepper. Throttled per IP (18 / 15 min) and per email (6 / 15 min); the current-password checks for password change, account deletion and passkey removal are throttled the same way (**added in this review**). | `src/lib/crypto.ts`, `src/lib/auth.ts` | `test/run.mjs` "login throttled" |
| Weak or breached password | New passwords must be 10+ (shoppers) or 12+ (staff) characters and are checked against the Have I Been Pwned range API: only 5 hex characters of the SHA-1 leave the Worker, and an outage lets the password through. After two wrong shopper passwords the form asks for the Turnstile bot check when it is configured. | `src/lib/pwned.ts`, `src/lib/auth.ts` (`botCheckNeeded`) | `test/pwned.test.ts` |
| Shopper email taken over, or an old address left in charge | Changing the email needs the current password; the link goes to the new address and works only for the signed-in account, a button press (not the GET) makes the change, the old address gets a notice, and other sessions end. A taken address gets the same reply as a free one. | `src/routes/account.tsx` (`/account/email*`) | `test/run.mjs` "Shopper: email change" |
| CSRF | `SameSite=Lax` customer cookie, `SameSite=Strict` admin cookie, and every non-GET must be same-origin (Origin, or Sec-Fetch-Site). | `src/lib/auth.ts` (`sameOrigin`) | `test/run.mjs` cross-origin checks |
| XSS | All templates escape by default (Hono JSX). Markdown is a safe subset that escapes everything and allowlists links and images. Strict CSP: scripts only from the shop and Turnstile, no inline scripts or `on*=` handlers anywhere. JSON embedded in pages escapes `<`. | `src/core/markdown.ts`, `src/lib/csp.ts` | `test/markdown.test.ts`, `test/run.mjs` `cspCheck` |
| Malicious upload served from the shop's origin | Images and fonts are checked by their first bytes (no SVG or HTML), stored under random names and served with their real type and `default-src 'none'; sandbox`. | `src/lib/media.ts` | `test/run.mjs` upload checks |
| Stock hoarding during a drop | Turnstile on every order; at most 2 unpaid orders per email, enforced inside the reservation batch so concurrent checkouts cannot all pass the count; **at most 10 new orders per IP per hour (added in this review)**; unpaid requests expire and return stock. | `src/core/placeOrder.ts`, `src/core/stock.ts`, `store.config.ts` `limits` | `test/orders.test.ts` "one IP can place a limited number", `test/races.test.ts` "concurrent checkouts for one email" |
| Guessing discount codes | Wrong codes count against the IP (20 / 15 min); a scheduled code answers "isn't valid" like an unknown one. | `src/routes/api.ts` | `test/run.mjs` discount checks |
| Tracking visitors | Analytics has no cookies; the visitor id is a daily-salted hash cut to 64 bits and the salt is deleted after a day. Throttle tables hold keyed hashes of IPs, never the IPs (**changed in this review**). | `src/core/analytics.ts`, `src/lib/auth.ts` (`ipKey`) | `test/analytics.test.ts`, `test/run.mjs` "or IP address" |
| Search reveals drafts, archived products, hidden pages or scheduled posts | Search runs in memory over exactly what the storefront already loads for visitors (active products and collections, published pages, live posts); it has no index and no status filter of its own to get wrong. The admin search, which does include drafts, is behind the *Products* permission. | `src/core/search.ts`, `src/routes/shop.tsx` (`storeSearch`) | `test/search.test.ts`, `test/run.mjs` "Store search" |
| One visitor's page served to another from the page cache (off by default) | Only anonymous `GET`s of an allowlist of public pages, with only the query parameters those pages read, are looked up; any Bitpify cookie or `Authorization` header, a locked or suspended store and the editor preview skip the cache. Before storing, the response is checked again: only `200` HTML with no `Set-Cookie`, no `Vary` on request headers and no signed-in customer. A cached page holds no buyer data and is kept no longer than the BTC rate it shows stays fresh. The key holds a version that admin changes, stock moves, review edits and account erasure replace in the same batch. Browsers still get `no-store`. | `src/lib/htmlCache.ts`, `src/core/htmlCacheVersion.ts`, `docs/html-caching.md` | `test/html-cache.test.ts` (paths, cookies, store check, a test that every Bitpify cookie is covered, every stock or review write bumps), `test/run.mjs` "Page caching" |
| A language prefix used to reach or mislabel something it should not: `/fr/admin` or `/fr/api`, an open redirect through the `/en/…` move (`/en//evil.example.com`), injected markup in the switcher or hreflang links, a prefix in a script-driven redirect | The prefix is taken off only when the first segment is a known code; the admin, API, media, webhooks, `/health` and UCP never take one, and anything not a store page in a language that is on is routed as typed (the redirects manager, then 404). `localizable()` refuses `//` and `/\` paths, so the move stays on this site. Links are rewritten only for same-site store paths, absolute URLs only on this shop's origin; the switcher and hreflang links are escaped, and the switcher links a non-store address (a 404 for `//host` or `/\host`) to each language's home page, never to the address itself; a non-`GET` under a language that is off is a plain 404. Edge rate-limit rules for `/account/*` must also match `/<code>/account/*` (README, *After the first deploy*, step 6, uses *path contains*); the Worker's own sign-in throttles key on IP and email, not on the path, so they hold under every prefix; the browser script takes its prefix from a fixed list of codes, never the page's text. Cached pages are keyed by language. | `src/i18n/routing.ts`, `src/i18n/rewrite.ts`, `src/index.tsx` (language middleware, `fetchWithLang`), `docs/i18n.md` | `test/i18n.test.ts`, `test/run.mjs` "Languages" |
| Content translations used to inject markup, reach another area, or rewrite what a buyer pays for: staff-written text on the storefront, a buyer-sent `lang` stored on the order, a translated name ending up on an order or invoice | Translations are written only from the admin, under the permission of the item's own page (products, content), and logged. They are rendered through the same escaping and Markdown renderer as the original text. Translations apply only to GET and HEAD storefront requests in a language other than the default, so checkout (`/api`), account and subscription POSTs, the admin and emails always read the stored text, and automated collections match on the default name. `orders.lang` is kept only when it names a language with a catalogue, and its shape (two lowercase letters) is checked again by a table CHECK. Since 1.4.0 it also picks the language of the order's emails: `orderLang()` accepts it only when it is an own key of `LANGUAGES` and the default or a language that is on, otherwise the default. Email text comes from the catalogues (code, not buyer input); buyer values are filled in once and escaped. | `src/core/translations.ts`, `src/routes/admin/translations.tsx`, `src/index.tsx` (language middleware), `src/core/placeOrder.ts`, `src/lib/mail.ts`, `migrations/0056_translations.sql` | `test/translations.test.ts`, `test/email-templates.test.ts`, `test/run.mjs` "Languages" |
| Machine translation (TB6) used to leak data or the key, or to slip markup onto the storefront: shop text sent to Google, the Google Cloud Translation key, text coming back | Off until the owner saves a key. The key is stored like the other integration keys: encrypted, owner only, password confirmation, never shown again, logged. It travels in the `x-goog-api-key` header, never in an address or a log line. Only the shop's own text is sent (products, collections, pages, blog, policies): never customer data, orders or emails. What comes back is saved as a `machine` translation and rendered through the same escaping and Markdown renderer as text the owner typed. A manual or approved translation is never replaced, and a setting can hide unapproved machine text from the shop. Owner only for the bulk run, at most 100,000 characters a press. A monthly character limit set by the owner (default 500,000) caps every button, staff's included, so a teammate cannot run up the owner's Google bill: each press reserves its characters with one conditional `UPDATE` before the request leaves (`machine_translation_usage`, migration 0057). | `src/lib/machineTranslate.ts`, `src/routes/admin/translations.tsx`, `src/core/translations.ts` (budget), `src/routes/admin/settings.tsx` (key), `migrations/0057_machine_translation_usage.sql` | `test/machine-translate.test.ts` (incl. billed characters on a failed request), `test/translations.test.ts` "machine translation budget" (limit, release, race), `test/run.mjs` "Languages" (owner-only limit, refused press) |
| An AI agent reads more than a visitor could, or uses the catalog API to hammer the shop (UCP, off by default) | The UCP routes return only active, fixed-price products, prices and an available/sold-out flag, the same data as the public shop pages; drafts, SKUs, stock counts, costs and buyer data are never put in a response. They are off until the owner turns them on, answer 404 while the store is password protected and 503 while suspended. They read no cookie and change nothing, which is why they sit before the same-origin check. Each request needs the UCP headers, a JSON body of at most 32 KB (reading stops there) and a slot in a per-IP budget (60 a minute); lookups take at most 50 ids. The loaded catalog is reused for up to 10 s while the shop's change version is unchanged, so a burst from many IPs costs one catalog load per isolate. | `src/routes/ucp.ts`, `src/core/ucp.ts`, `docs/ucp.md` | `test/ucp.test.ts` (shapes validated against the spec's schemas, drafts and unpriced BTC products left out), `test/run.mjs` "UCP catalog" |
| Open redirect | `next=` accepts only same-site paths without `//` or backslashes. | `src/routes/account.tsx` (`safeNext`) | |
| Use the email click counter as an open redirect, or learn who clicked | `/email/…` only redirects to an address stored when the email was rendered (https or the shop's own pages); unknown ids go to `/`. Only a per-link counter is stored. | `src/lib/email.ts` (`click`), `src/core/emailBlocks.ts` (`safeHref`) | `test/run.mjs` "an unknown link goes to the home page", `test/email.test.ts` |
| Forge or replay Resend bounce events to unsubscribe people | Svix signature with the saved secret, 5-minute timestamp window, constant-time compare; no secret = endpoint off (404). | `src/core/svix.ts`, `src/lib/email.ts` (`resendWebhook`) | `test/email.test.ts` signatures, `test/run.mjs` "a forged event is refused" |
| Read or take over another shopper's saved checkout, or fill the table | The browser holds a random 32-byte token and only its SHA-256 is stored. Email and name are sealed like order data, with a blind index. Prices come from the catalog. Saving needs a same-origin JSON request, is capped at 120 per hour per IP, and always answers 204. A recovery link is a separate random token, stored hashed and replaced on every send, that stops working once the order is sent. The browser that opens it gets a new checkout token. Sending the order erases the email and name. Open checkouts are deleted 30 days after their last change, and erasing a customer account deletes theirs. The automatic reminder goes once per checkout, claimed in `cms_automation_sends` before sending, never to suppressed or unsubscribed addresses or to someone who ordered since. | `src/lib/checkouts.ts`, `src/routes/api.ts` (`/checkouts`), `src/routes/admin/checkouts.tsx`, `src/routes/shop.tsx` (`/shop/recover`), `src/lib/email.ts` (`runAbandoned`) | `test/run.mjs` "Orders menu, drafts and abandoned checkouts", `test/checkouts.test.ts` |
| Subscribe at a price or plan the shop doesn't offer, or to another shopper's subscription | Plan ids are checked server-side: the plan must be live and belong to that line's product, and the saving is computed from the products table. Subscribing needs a verified account. Every account action looks the subscription up by id *and* the signed-in account; staff actions need the Orders permission. The cron claims each due renewal with a compare-and-set on its date, and `subscription_orders` has one row per cycle, so overlapping runs can't make two orders. *Pay renewal* reuses a live invoice and only opens a new one when it has expired. | `src/core/placeOrder.ts` (`subscriptionSavings`), `src/lib/subscriptions.ts`, `src/routes/account.tsx` (`mySub`) | `test/run.mjs` "Subscriptions", `test/subscriptions.test.ts` |

### TB2: Staff → Access → admin

| Threat | Mitigation | Code | Test |
|---|---|---|---|
| Reach the admin without being staff | Cloudflare Access in front, and the Worker verifies the Access JWT itself (issuer, audience, signature). Missing Access settings lock the admin (fails closed). | `src/lib/access.ts`, `src/routes/admin/index.tsx` | `test/run.mjs` |
| `PUBLIC_URL=http://localhost` skips Access or Turnstile on a public host | Local dev is `DEV=1` and the request URL's host is localhost, 127.0.0.1 or ::1. A Host header, when present, must agree. Any other host keeps both checks. Example secrets and missing production settings refuse the Worker (503) outside that request. | `src/lib/devmode.ts` | `test/devmode.test.ts` |
| Payments redirected through the BTCPay settings | Owner only, password re-check, throttled; https public host only (no IPs, private names, ports, redirects); tested before saving (key must belong to the store and hold the invoice permissions); nothing the server says is shown; encrypted at rest; every owner emailed and alerted; logged without values; unpaid invoices on the old store need a confirmation; each invoice is bound to the connection that created it, so another server can never confirm it (`order_invoices.connection`, 0041); the saved key is never sent to a new address; moving to another server or store needs an authenticator app; saving or resetting also needs a fresh authenticator code when the owner has the app; an unreadable saved value disconnects payments instead of falling back to the Worker config. Residual: an owner who has only passkeys (no authenticator app) is asked for the password alone, and a restored old database backup can bring back an old (still valid) sealed value. | `src/lib/btcpayConnect.ts`, `src/routes/admin/settings.tsx` | `test/btcpay-connect.test.ts`, `test/run.mjs` |
| Admin reachable without Cloudflare (managed hosting) | Off unless `ADMIN_WITHOUT_ACCESS=1`; Access, when configured, still wins. The Bitpify sign-in then carries the weight: throttles, pepper, optional required two-step (`ADMIN_REQUIRE_2FA=1` makes it mandatory and the owner cannot lower it). | `src/routes/admin/index.tsx` | `test/run.mjs` |
| Suspended store (managed hosting) | `STORE_SUSPENDED=1` closes the shop, checkout, accounts and public API (plain 503, no store data in the page except the shop's name, escaped). The admin, webhooks, images and paid downloads stay open on purpose, so an owner can export data and an already-paid order is still recorded. Only the exact value `1` suspends. | `src/lib/managed.ts`, `src/index.tsx` | `test/managed.test.ts` |
| Shopper account takeover through the emailed sign-in code | 6 digits, single use, 10 minutes, bound to a random cookie of the requesting browser (so a guessed code is useless elsewhere), 6 tries then burnt, request throttled and behind Turnstile, equal replies; an authenticator app is still asked for after it. | `src/routes/account.tsx` | `test/run.mjs` |
| Account takeover through the forgot-password link | One-time link (1 h), single use, same reply and work for unknown addresses, throttled; a reset removes passkeys and keeps the authenticator app so the inbox alone is not enough; sessions are ended and the person is emailed. | `src/routes/admin/index.tsx` | `test/run.mjs` |
| Stolen staff password | Optional passkeys (WebAuthn, user verification required) and/or an authenticator app (TOTP, sealed secret, one use per 30 s step, throttled) with hashed one-time recovery codes; with either set up, the password alone doesn't sign in. | `src/lib/passkeys.ts`, `src/lib/totp.ts` | `test/run.mjs` "Admin passkeys", "Admin authenticator app" |
| Stolen staff session, or a sign-in the owner does not know about | A sign-in from a browser not seen before for that person emails them (a long-lived cookie holds a random id; only its hash is stored). Sign-ins, failed passwords for real accounts and failed codes or passkeys go to the access log. Admin sessions end after 2 hours idle (12 at most); each person can list and end their own sessions, and the owner can require a passkey or authenticator app for every staff member. | `src/routes/admin/index.tsx` (`finishSignIn`), `src/lib/auth.ts` (`lookup`, `listSessions`) | `test/run.mjs` "Admin sessions and sign-in security" |
| Stolen or unattended session turns the second factor off | Removing a passkey and changing the password need the current password (**added in this review**). | `src/routes/admin/settings.tsx` (`reauth`) | `test/run.mjs` "removing a passkey needs the password" |
| Staff reads more customer data than their job needs | Per-area permissions set by the owner, checked by one middleware before any admin route; unknown paths are owner-only. The check reads the decoded path the router runs, and refuses one still escaped after decoding, so `%72efund` is checked as `refund`. Money actions are the owner's on every screen they appear on (order page, payment issues, Create order → Already paid). Bulk exports need *Export* on top of the area. Home and search show only what the person can open, and buyer details aren't even decrypted for someone without *Orders*. Every view, export or erasure of customer data, and every access change, is logged to `cms_pii_access` (kept 12 months). | `src/lib/permissions.ts`, `src/routes/admin/index.tsx`, `src/routes/admin/common.tsx` (`logAccess`) | `test/permissions.test.ts`, `test/run.mjs` "Staff permissions" View-only levels per area refuse every change; *Cost per item* is a separate permission; edits to products, discounts, content, shipping and the theme go to an owner-only activity log (`cms_activity`). |
| Staff injects script through the theme | Only the owner can change custom CSS; `<` and `@import` are stripped; CSP limits what CSS can load. Theme JSON passes `normalizeTheme`, which keeps only known keys and types. | `src/theme/schema.ts`, `src/routes/admin/theme.tsx` | `test/theme.test.ts` |
| First-run takeover | `/admin/setup` works only while no admin exists. It needs a request that passed Cloudflare Access: the owner is the email in the verified Access JWT (not a form field). Without an Access email it needs `ADMIN_SETUP_TOKEN` (16+ chars). The insert is conditional so two requests can't both win. The residual risk is an Access policy that admits more people than the owner, so the first of them to open `/admin/setup` would become the owner: the README says to allow only yourself before the first visit. Managed hosting adds `/admin/claim`: an HMAC-signed link (`ADMIN_CLAIM_SECRET`, 32+ chars, per store) bound to the buyer's email and an expiry, accepted only while no admin exists. Whoever holds the link can create the owner, so it travels like a password reset link; the host's own systems hold the secret that signs it. | `src/routes/admin/index.tsx`, `src/lib/managed.ts` | `test/managed.test.ts`, `test/run.mjs` |

### TB3 and TB4: BTCPay

| Threat | Mitigation | Code | Test |
|---|---|---|---|
| Forged or replayed webhook marks an order paid | The webhook is HMAC-checked, but it only says *which* invoice changed: the Worker always fetches the invoice from BTCPay with its API key. A delivery or invoice with no store id, or a different store id, is ignored. The store id is URL-encoded in every Greenfield path. | `src/lib/btcpayWebhook.ts`, `src/lib/btcpay.ts` | `test/run.mjs` forged/bad-signature checks; `test/btcpay-auto.test.ts` store id |
| **A third party on the same BTCPay store creates its own invoice naming a shop order and pays a tiny amount** | Every invoice the shop creates is recorded with its amount and currency (`order_invoices`). Only a recorded invoice for that order, at that exact amount, can mark it paid; money on anything else only flags the order for staff. **High, fixed in this review**: before, a settled invoice whose metadata named the order was accepted whatever its amount, which a BTCPay pay button allows anyone to create. | `migrations/0015_order_invoices.sql`, `src/lib/orders.ts` (`applyInvoice`) | `test/run.mjs` "Invoices the shop did not issue" |
| Double payment, late payment, underpayment | State machine in one place, paid transition is a conditional update (exactly once); late or extra payments are flagged, not silently accepted. Replacing an invoice marks the previous one Invalid first; if that call fails, no second invoice is created and the void is retried. | `src/lib/orders.ts`, `src/lib/autoInvoice.ts` | `test/run.mjs` expiry, underpayment, cancel; `test/btcpay-auto.test.ts` void |
| Unpaid reservations held indefinitely | Order requests that never get an invoice expire after 48 hours by default (Settings → Privacy, `0` turns it off). Stock is restored and the buyer is erased. | `src/lib/settings.ts`, `src/lib/retention.ts` | `test/btcpay-auto.test.ts` reservation expiry; `test/run.mjs` |
| Owner (or a stolen session) points payments at another payment app or server | The app choice is saved in the same form as the four connection values: owner only, password re-check, authenticator step-up once a connection exists, tested against the real server first, throttled, logged without values, and every owner is emailed. Switching app needs all of the new app's values typed again, and counts as moving payments (the unpaid-invoice confirmation applies). | `src/routes/admin/settings.tsx`, `src/lib/btcpayConnect.ts` | `test/run.mjs` "Settings: BTCPay connection"; `test/payment-apps.test.ts` |
| The app is guessed from a look-alike key | A saved choice always wins. Only a connection with no saved choice is inferred, from the `otk_` prefix, which only changes labels and whether refunds are offered; it never changes who is paid or what counts as paid. | `src/core/paymentApps.ts` | `test/payment-apps.test.ts` |
| A watch-only app is asked for a refund | Refund actions are not offered for OpenTill and the server-side functions refuse before any request is made, with the message to refund from the owner's own wallet. | `src/lib/refunds.ts`, `src/lib/issues.ts`, `src/lib/paymentApp.ts` | `test/payment-apps.test.ts` |
| Buyer is sent to a page the shop never meant | Core only ever sends the shop's own order-status address as the return address. OpenTill accepts it only if the owner listed the shop's address; if it refuses, the invoice is created without a return link (never with another address) and the order timeline says what to add. | `src/lib/btcpay.ts` (`createInvoice`) | `test/payment-apps.test.ts` |
| A forged webhook or a look-alike app claims an invoice was approved, to start the clock or change the amount | The approval is read from the app over the authenticated connection (the webhook body is only a nudge, as for every status). It is believed only for the order's current invoice, recorded by this shop, on this connection. OpenTill lets only its owner decide: an API key gets 403. Tested: a forged `InvoiceApproved` body changes nothing. | `src/lib/orders.ts` (`applyInvoice`, `onInvoiceApproved`) | `test/held-invoices.test.ts` |
| The owner (or a compromised app) approves a very different amount | The new amount is adopted only if the app confirms what the shop asked, the currency matches, it is a plain number of at most two decimals, and it lies between the value of the goods and three times what was asked. Otherwise nothing is adopted and the order is flagged for a person. The update is conditional on the recorded amount, so two deliveries cannot both apply. Anything paid on an amount the shop did not record is still never counted as payment. | `src/lib/orders.ts` (`onInvoiceApproved`) | `test/held-invoices.test.ts` |
| An invoice is held and the buyer pays or is chased anyway | A held invoice has no address and cannot be paid. The buyer is given no link, no reminder runs (no payment clock), and no invoice email goes out until approval. | `src/lib/autoInvoice.ts` (`attachInvoice`), `src/lib/orders.ts` (`emailInvoice`), `src/lib/orderEmails.ts`, `src/lib/subscriptions.ts` | `test/held-invoices.test.ts` |
| Order requests taken before any payment app is connected (`payment.autoInvoice` off) hold stock for strangers | The same checks as every order apply: Turnstile, the per-IP hourly limit, the cap on open orders per email address. An undecided request expires like any other (48 hours by default) and is erased. Staff can decline it at once; that cancels it, returns the stock and emails the buyer. The "received" email goes only to the address typed at checkout and carries no payment link. | `src/core/placeOrder.ts`, `src/lib/orders.ts` (`declineOrder`), `src/lib/orderEmails.ts` | `test/order-approval.test.ts` |
| Missed webhooks | A cron re-checks every open invoice at most every 4 minutes. The same job retries a checkout invoice BTCPay did not create (at most five times) and releases stock whose expiry grace has elapsed. | `src/index.tsx`, `src/lib/autoInvoice.ts` | `test/run.mjs` "Missed webhook → cron"; `test/btcpay-auto.test.ts` |
| A retry creates a second invoice, or adopts someone else's | The invoice id is stored on the order. A claim row allows one creator. Before creating, the shop lists BTCPay invoices for that order id and adopts one only when it carries a token only this shop can compute, at the same amount. | `src/lib/autoInvoice.ts`, `src/lib/btcpay.ts` | `test/btcpay-auto.test.ts` idempotency and adopt |
| Late payment after reserved stock was released | Expired or Invalid waits `expiryGraceMinutes` (default 60), then the stock returns. A later settlement flags the order and does not mark it paid. A partial payment is not released. | `src/lib/orders.ts` (`applyInvoice`), `src/lib/autoInvoice.ts` | `test/btcpay-auto.test.ts` expiry |
| BTCPay learns buyer data | Only the order id and an item summary go to BTCPay; no names, emails or addresses. | `src/lib/btcpay.ts` | |
| Over-privileged API key | The README asks for `btcpay.store.cancreateinvoice`, `btcpay.store.canviewinvoices` and `btcpay.store.canmanageinvoicestatus` (the last one is what voiding an invoice that is being replaced, and marking one settled by hand, actually need on current BTCPay). | `README.md` | |

### TB5: Data at rest

| Threat | Mitigation | Code | Test |
|---|---|---|---|
| Database copy reveals buyers | Personal fields are sealed (X25519 + HKDF + AES-256-GCM, row-bound, length-padded) with a public key; the Worker needs the private key only to open. Emails are found by a keyed blind index. | `src/core/seal.ts`, `src/lib/pii.ts` | `test/seal.test.ts` |
| Data kept longer than needed | Hourly retention erases buyer details 30 days after delivery (60 after shipping without a scan), soon after cancel or expiry, and unconfirmed sign-ups after 7 days. | `src/lib/retention.ts` | `test/run.mjs` retention checks |
| Session or token theft from the database | Session tokens, one-time tokens and passkey challenges are stored as SHA-256 hashes. | `src/lib/auth.ts` | |
| Missing keys leave data readable | No seal or index key: every request gets 503 and no order is stored. | `src/index.tsx`, `src/core/placeOrder.ts` | `test/orders.test.ts` "fails closed" |

### TB6 and TB7: other services

| Threat | Mitigation | Code |
|---|---|---|
| Turnstile token from another site's widget | Checkout and account forms both check the hostname Turnstile reports against `turnstileHosts` (**account forms added in this review**). | `src/core/turnstile.ts`, `src/lib/auth.ts` |
| Bearer links in logs | Verify, reset and order-status links are never logged. | `src/lib/mail.ts` |
| Notifications leak buyer data | ntfy and Telegram pings carry the order id, amount and items, never buyer details. | `src/core/notify.ts` |
| External shell injects script into account pages | Documented, not prevented: pages framed by `SITE_SHELL_URL` keep `'unsafe-inline'` because Bitpify can't vet that HTML. The built-in storefront doesn't use it. | `src/views/shell.tsx`, `src/lib/csp.ts` |
| Pull request content is sent to a third-party API for the automated review, and the review job holds a CI secret | Automatically only for pull requests from a branch of this repository (`pull_request`, never `pull_request_target`; forks get no secret and are skipped); a maintainer's manual run on a fork's pull request also sends that content. The model has no tools, its output only becomes a comment with `@` neutralised, files that are secrets by name are not sent (a secret inside another file is not caught, so none may be in a pull request), and the secret is a key made for this repository. Anyone who can push a branch here could read any Actions secret by editing a workflow, so the key should have a spend limit and be revoked if a write token leaks. | `.github/workflows/claude-review.yml`, `scripts/claude-review.mjs` |

### Supply chain (dependencies, CI, deploy machine)

Added 2026-12-11 after the 2026 npm worm campaigns (stolen maintainer and CI tokens, install-time credential theft) and the Ledger Connect Kit precedent (a poisoned script loaded from a CDN).

| Threat | Mitigation | Code |
|---|---|---|
| A poisoned dependency release reaches the storefront | Three runtime dependencies (`hono`, `jose`, `@simplewebauthn/server`). `package-lock.json` pins every package with an integrity hash, all from the npm registry; CI and the README install with `npm ci`. Dependabot waits 7 days before proposing a new version. | `package.json`, `.github/dependabot.yml` |
| A poisoned script is served from a third-party CDN | The CSP allows scripts only from the shop's own origin and Cloudflare Turnstile, with no inline scripts and no inline handlers. | `src/lib/csp.ts` |
| A workflow or action is hijacked | Every action is pinned to a full commit hash; workflows default to `contents: read`; no workflow runs pull-request code with secrets; releases are only drafted and a person publishes them. | `.github/workflows/` |
| Install-time theft on the machine that deploys | **Not prevented by the code.** `wrangler deploy` runs on the operator's computer with a Cloudflare token, which is what install-time worms look for. See Operator assumptions. | n/a |
| Merchant's BTCPay Server is outdated | **Reported, not prevented.** Bitpify never holds funds, but a BTCPay Server with a hot wallet that is not updated can be drained (BTCPay incidents of August and November 2026). *Test connection* reads the server's version and tells the owner when it is older than 2.4.2 (a note, not a block; it runs when the connection is tested or saved, not continuously). | `src/lib/btcpayConnect.ts` |

## Internal review (November 2026)

A line-by-line pass over authentication, the admin gate, checkout, the payment state machine, the webhook, uploads, templates that output raw HTML, and the account flows.

| # | Finding | Severity | Status |
|---|---|---|---|
| R1 | A settled BTCPay invoice that the shop did not create, but whose metadata named a shop order, could mark that order paid regardless of amount (webhook fell back to `metadata.orderId`; `applyInvoice` accepted it as an "older invoice"). With BTCPay's pay button or "anyone can create invoice" enabled, anyone could pay a few cents for any order of their own. | High | Fixed: `order_invoices` + exact amount check |
| R2 | Account pre-hijacking: registering someone else's email with a known password, then waiting for the owner to click "confirm", gave the registrant access to the owner's order history (names, addresses). | Medium | Fixed: confirming needs the account password |
| R3 | Reservations were capped per email only, so one person with many addresses (and solved Turnstiles) could hold a whole limited drop. | Medium | Fixed: per-IP cap, configurable |
| R4 | A hijacked admin session could remove passkeys without the password, downgrading future sign-ins to password only. | Low | Fixed: password required |
| R5 | Current-password checks (customer password change and deletion, staff password change) weren't throttled, so a hijacked session could guess the password. | Low | Fixed: throttled |
| R6 | Throttle tables stored raw IP addresses for up to a day. | Low | Fixed: keyed hashes |
| R7 | Account-form Turnstile didn't check the solving hostname (checkout did). | Low | Fixed |
| R8 | Staff can see and export all customer data and change every setting except staff and custom CSS. | Medium | Fixed: per-area staff permissions (`src/lib/permissions.ts`, migration 0016) |
| R9 | SECURITY.md still said the admin CSP allowed inline scripts (fixed in 0.4.x). | Doc | Fixed |

Checked and found sound: Access JWT verification; session and cookie handling; same-origin enforcement; the setup race; the passkey ceremony (challenge binding, origin, RP id, user verification, counters); webhook signature and re-fetch; receipt and guest tokens (length, constant-time compare, uniform failures); upload sniffing and serving; every `raw()` in the templates (each source is escaped, a constant, or `normalizeTheme` output); SQL (all bound parameters; the one dynamic column list in `updateMeta` takes code-defined keys only); retention and erasure.

## Accepted risks

- **Guest order links don't expire.** They are in the buyer's own emails; the page masks the address and email. Rotating `ORDER_LINK_SECRET` invalidates all of them.
- **Admin sessions last 12 hours with no idle timeout.** Access sessions sit in front and have their own lifetime.
- **Newsletter unsubscribe tokens are stored in the clear.** A database copy lets someone unsubscribe people, nothing else.
- **PBKDF2 at 100k iterations** (the Workers cap) is below OWASP's 600k; the pepper means a database copy alone can't be brute-forced.
- **D1 Time Travel** keeps prior states for up to 30 days, so erased data stays recoverable there until the window passes.
- **IP-based limits** are coarse: shared IPs (CGNAT, offices) share the cap, and a botnet spreads across it. Turnstile and the per-email cap remain the main controls.

## Operator assumptions

The model holds only if the person deploying Bitpify:
- puts `/admin*` behind a Cloudflare Access application and sets `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`;
- keeps `PII_SEAL_PRIVATE_KEY` out of chats, issues and CI, with two offline backups;
- gives the BTCPay API key only the two permissions above, and uses a strong webhook secret;
- registers a passkey for every staff member, at least for the owner;
- gives each staff member only the areas their work needs (Settings → Staff);
- applies migrations before deploying new code (README → Upgrading);
- deploys from a computer they trust, with a Cloudflare API token limited to the one account and the Worker, D1 and R2 permissions Bitpify needs (not a Global API Key), installs with `npm ci` from the committed lockfile, and does not run `npm install` on a machine that also holds other secrets;
- keeps their BTCPay Server on the current release and, where possible, uses a watch-only wallet with the keys on a hardware signer, because Bitpify can only protect the funds it never holds.

## Out of scope

- A compromised Cloudflare account, Worker code or deploy pipeline (it holds the secrets).
- BTCPay Server's own security, and the wallet behind it.
- The security of a storefront hosted elsewhere that uses Bitpify's API.
- Physical security of shipments.

## Where to look hardest

What we would ask a reviewer to spend time on, in order:

1. **Payment state machine** (`src/lib/orders.ts`, `src/routes/api.ts`): any path from "not paid" to "paid" that doesn't go through a recorded invoice at its amount, including races between the webhook, the cron and page views.
2. **Sealing** (`src/core/seal.ts`): construction, AAD binding, key loading, and whether anything writes buyer data before it is sealed.
3. **Admin gate** (`src/lib/access.ts`, the middlewares in `src/routes/admin/index.tsx`, `src/lib/permissions.ts`): JWT verification, the local-dev exception (`isLocalDev` in `src/lib/devmode.ts` is `DEV=1` and the request host is localhost; `PUBLIC_URL` is not read), and whether any route is reachable with fewer permissions than `required()` says.
4. **Theme editor** (`src/theme/schema.ts`, `src/theme/preview.ts`): it renders staff-supplied structure on public pages.
5. **Stock and discount guards** (`src/core/stock.ts`, the guard triggers in `migrations/`): overselling or reusing a single-use code under concurrency.

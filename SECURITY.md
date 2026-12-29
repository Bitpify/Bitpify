# Security

## Reporting a vulnerability

Please don't open a public issue. Use **GitHub private vulnerability reporting** on this repository: [Report a vulnerability](https://github.com/Bitpify/Bitpify/security/advisories/new) (GitHub → Security → Report a vulnerability). Reports go privately to the maintainers. Include what you found, how to reproduce it and what it lets an attacker do. We aim to reply within 7 days.

Bitpify has not had an external security review yet. The threat model, including the latest internal review and its findings, is in [docs/threat-model.md](docs/threat-model.md).

## What is protected, and how

### Customer data at rest

These fields are **sealed** before they reach D1:
- buyer name, email, street address, city, postal code, phone, order note, parcel locker id and pickup code (a pickup code's keyed hash is kept beside it, only to keep codes unique);
- the same fields in saved addresses, customer profiles, newsletter subscribers, staff notes and subscription delivery addresses.

How sealing works (`src/core/seal.ts`):
- **Encryption:** a fresh X25519 key pair per blob (ECDH with the store's public key), HKDF-SHA256, then AES-256-GCM.
- **Padding:** plaintext is padded to 256-byte steps, so the length of an address leaks nothing.
- **Row binding:** the additional data is `<sealDomain>|v1|<table>|<row id>`, so a blob copied onto another row fails to open.
- **Format:** `enc:v1:<key id>:<base64url>`.

Emails also get a **blind index**: HMAC-SHA256(`PII_INDEX_KEY`, lowercased email). It lets Bitpify find "orders for this email", sign-in and newsletter rows without storing the address.

What stays plain:
- country (needed to quote shipping, and identifies nobody on its own);
- amounts, products, statuses, timestamps;
- tracking numbers.

### Keys

| Name | Where | If lost | If leaked |
|---|---|---|---|
| `PII_SEAL_PUBLIC_KEY` | plain var | regenerate | nothing: it's public |
| `PII_SEAL_PRIVATE_KEY` | Worker secret + 2 offline backups | **all sealed data is unreadable** | anyone with a DB copy can read it: rotate and re-seal |
| `PII_INDEX_KEY` | Worker secret (+ storefront if it seals) + backups | email lookups break until re-indexed | emails can be confirmed by guessing |
| `PASSWORD_PEPPER` | Worker secret + backups | every password must be reset | offline guessing of leaked password hashes gets easier |
| `ORDER_LINK_SECRET` | Worker secret | guest status links stop working | guest status links can be forged |

Generate the PII keys with `node scripts/gen-pii-keys.mjs` on your own machine. Never paste the private key into a chat, an issue or a CI log.

`/api/cms/pii-check` returns only fingerprints: the key id (a hash of the public key) and an HMAC of a fixed string. Use it to confirm every service seals with the same keys.

### Failing closed

- **No keys, no service:** if the seal or index keys are missing or malformed, every request gets 503.
- **Checkout** also refuses orders without a Turnstile secret.
- **Admin** refuses every request if the Cloudflare Access team domain or AUD is missing. That check (and Turnstile) is skipped only for local dev: `DEV=1` and the request host is localhost, 127.0.0.1 or ::1. `PUBLIC_URL` cannot turn the exception on, and any other host keeps both checks even if `DEV=1`.
- **Example secrets:** if a configured value equals a published placeholder in `.dev.vars.example`, or a required production value is missing, every request gets 503 unless that same local-dev exception applies. The error names the variable and never includes the value.

### Retention

An hourly cron (`src/lib/retention.ts`) erases the buyer's name, address, phone, note, answers to your own checkout questions, locker id, pickup code (and its hash) and email. The order id, date, products, amounts and country stay as an anonymous sales record. Erasure happens:

- 30 days after delivery, or 60 days after shipping when there is no delivery scan;
- for an order that closes unpaid (cancelled, expired, an invoice that ran out 7 days ago, or a request never invoiced): the address, phone, note, answers, locker id and pickup code about an hour after it closes, and the name and email 30 days later, so the shop can still write to the buyer. Both stay sealed meanwhile;
- 7 days after sign-up for accounts and newsletter signups never confirmed.

What an AI assistant typed about a buyer (`agent_checkouts`, sealed) is erased when the order is sent from its link or the checkout is cancelled, and goes a day after the last change at the latest.

These are the defaults (`src/core/retentionPolicy.ts`). A shop that must keep order records longer, for its accounts or taxes, can change them in Admin → Settings → Privacy & data: after delivery and after shipping (up to 10 years, or 0 to keep until erased by hand), the name and email after an unpaid order closes (0 erases them with the address), when an expired invoice closes its order (1 to 90 days) and how long the access and activity logs are kept (30 days to 10 years). Each change is written to the access log, and the storefront and policy template follow the saved values. Erasing an order by hand, or a shopper deleting their account, still erases at once.

A subscription keeps its own sealed delivery address while it is active or paused, since every renewal ships there. Cancelling it, by the shopper or staff, or deleting the account erases that address at once. Renewal orders are ordinary orders and follow the rules above. Staff viewing a subscription's address is written to the access log.

Order requests that are never invoiced expire after 48 hours by default (Admin → Settings → Privacy, `0` turns it off), which returns their stock and erases them as above. The access log is kept for 12 months.

Note that D1 Time Travel keeps prior database states for its retention window (up to 30 days). Erased or re-sealed data stays recoverable there until that window passes.

### Admin

- **Access:** behind Cloudflare Access, and the Worker verifies the Access JWT itself.
- **Passwords:** PBKDF2-SHA256 with 100k iterations, after an HMAC pepper.
- **Second factor:** optional WebAuthn passkeys and/or an authenticator app (TOTP, RFC 6238). Once a staff member has either, the password alone no longer signs them in. The authenticator secret is sealed with `PASSWORD_PEPPER`, a code works once, and ten one-time recovery codes (stored hashed, shown once) cover a lost phone. Wrong codes are throttled like sign-in. Shoppers can turn on the same two-step sign-in in their account; with it on, a password-reset or email-confirmation link does not open a session by itself. Shoppers can change their email with their password; the link goes to the new address, works only for the signed-in account, and the old address is told. The owner can require it for every staff member (Settings → Staff). A sign-in from a browser not seen before emails that person, every sign-in and failed code is in the data access log, admin sessions end after 2 hours idle (12 at most), and each person can see and end their own sessions.
- **Shopper sign-in by emailed code:** 6 digits, once, 10 minutes, bound to the browser that asked (the code is stored hashed with a random cookie value), 6 wrong tries per code then the code is burnt, 6 codes per 15 minutes per address, Turnstile on the request, same reply for unknown addresses. Two-step sign-in still applies after it.
- **Admin password recovery:** *Forgot your password?* on the admin login sends a one-time link (1 hour, single use) and gives the same reply for unknown addresses. A reset signs the account out everywhere and removes its passkeys but keeps the authenticator app and recovery codes. The owner can send staff a reset link or clear a staff member's two-step sign-in. The owner's own lost two-step is an operator action (see the README, *Locked out of the admin?*).
- **Passwords:** at least 10 characters for shoppers and 12 for staff, hashed with PBKDF2 and a pepper. A new password is checked against known breaches (Have I Been Pwned range API: only 5 hex characters of its SHA-1 leave the Worker; if the service is unreachable the password is accepted). After two wrong passwords the shopper sign-in asks for the bot check when Turnstile is configured. A reset request gives the same answer and takes the same work for an unknown address.
- **Permissions:** the owner can do everything. Staff open only the areas the owner ticks for them (orders, customers, export, products, cost per item, discounts, content, theme, shipping, analytics, newsletter, settings), and the main areas can be set to view-only (pages open, every change refused), set in Settings → Staff. One middleware checks every admin request before its route runs (`src/lib/permissions.ts`); a path it doesn't know is owner-only, so a new admin page is never open to every staff member by accident. Exports of customer data need the *Export* permission on top of the area. Managing staff and custom CSS stay with the owner. Every change to someone's access is in the data access log, and edits to products, discounts, collections, content, shipping and the theme are in the owner-only activity log.
- **Cookies:** sessions use `__Host-` cookies (the admin cookie is `__Secure-`, scoped to `/admin`).
- **Requests:** state-changing requests must be same-origin, and sign-in is throttled per IP and per email. Throttle keys are keyed hashes (the email's blind index, an HMAC of the IP), so the table holds neither.
- **Re-authentication:** removing a passkey, turning off the authenticator app, making new recovery codes and changing a password need the current password, throttled like sign-in.
- **Audit:** every view or export of customer data is written to `cms_pii_access` and kept for 1 year.

### Storefront and uploads

- **No HTML from data.** Product names, descriptions and specs are plain text, escaped when the page is rendered. The storefront script reads prices and stock from JSON the server embeds, and the server re-prices every order from the products table.
- **Photos.** Only PNG, JPEG, WebP, GIF and AVIF are accepted, checked from the file's first bytes, not its name or claimed type, so an upload can't be an SVG or HTML page. Each file is limited to 8 MB, and one upload to 32 MB (checked from Content-Length before the body is read). Files are stored in R2 under a random name. Photos are served with their real image type and `Content-Security-Policy: default-src 'none'; sandbox`.
- **Image references.** A product image is either an uploaded file or a path on the shop's own domain. Links to other hosts, protocol-relative URLs and `..` are rejected, so product pages never load images from elsewhere.
- **Checkout.** Orders are accepted only from the shop's own origin and only after a Turnstile check. One email can hold 2 unpaid orders and one IP can place 10 per hour (`store.config.ts` → `limits`), so a limited drop can't be reserved by one person. The receipt token for the thank-you page travels in the URL fragment and is removed from the address bar once read.
- **Payments.** An order becomes paid only through an invoice the shop created for it (recorded in `order_invoices`) at exactly the amount it asked. BTCPay invoices made any other way, such as a pay button or another plugin on the same store, can't mark an order paid even if their metadata names it; money arriving on one flags the order for staff. Checkout creates that invoice when `payment.autoInvoice` is on (the default). An expired or invalid invoice keeps its stock for `payment.expiryGraceMinutes` (default 60 minutes) and then releases it; a payment that shows up after the release does not mark the order paid.

### Bitpify Email

- **Click counts, not tracking.** Every link in a campaign or automation goes through `/email/<c|a>/<id>/<link>`, which adds one to that link's counter and redirects. Nothing records who clicked, and there is no open pixel. The redirect target is the address stored when the email was rendered (https, or a page of the shop); an unknown link goes to the home page, so the counter can't be used as an open redirect.
- **Content.** Blocks are cleaned on every save (known types only, lengths capped) and rendered with escaping. Links must be https or a path on the shop; `javascript:`, `data:`, `http:` and protocol-relative links are dropped.
- **Bounces and complaints.** Resend's webhook (`/api/cms/email/webhook`) is verified with the signing secret saved in Settings (Svix HMAC-SHA256, 5-minute timestamp window, constant-time compare), and is off without one. A hard bounce or a spam complaint unsubscribes the address until it confirms again.
- **Automations** remember who got them by the email's blind index only, so nobody gets the same one twice.

### Customer accounts

- **Confirming an email needs the account password.** Otherwise someone could register your email with a password they know and, once you clicked "confirm", read your orders. If you didn't create the account, "Forgot password" proves the inbox and replaces the password instead.
- Registration and password reset answer the same way whether or not the email has an account.

### Theme editor

- **One way in.** Every theme from the editor goes through `normalizeTheme` (`src/theme/schema.ts`) before it is previewed or stored. It keeps only known sections, blocks and settings and clamps every value to its type and range: colours must be `#rrggbb`, scheme and font ids must exist, images must be uploads or site paths, and section ids are lowercase. Text is plain and escaped when rendered; there is no section that takes raw HTML or template code.
- **Links.** Menu, button and social links accept site paths, `https://` URLs (without user info), `mailto:` and `#anchors`. `javascript:`, `data:`, plain `http:` and protocol-relative links are dropped.
- **Custom CSS.** Only the owner can change it: when staff save, the stored CSS is kept. `<` and `@import` are removed, so it can't close its `<style>` tag or load another stylesheet, and the CSP already limits what CSS can load (images and fonts from the shop only).
- **Preview.** The editor's preview renders storefront pages with an unpublished theme through an internal request registered in a `WeakMap` (`src/theme/preview.ts`). No header, cookie or parameter from outside can switch the live site into preview. Only preview responses, under `/admin/theme/frame` and behind the staff session, can be framed, and only by the shop's own origin. The live store keeps `frame-ancestors 'none'`.
- **Uploads.** Theme images follow the same rules as product photos. Fonts must be WOFF2 (checked from the `wOF2` signature), up to 2 MB. Both are stored in R2 under random names and served sandboxed with their real type.
- **No third-party fonts.** The font library is served from the shop's own domain (`public/fonts`), so visitors' browsers never contact Google Fonts or another CDN, and `font-src` stays `'self'`.

### Not covered

- **A storefront you host elsewhere:** if you use your own storefront with Bitpify's API, XSS on it can read what the buyer types before it is sealed.
- **A compromised Cloudflare account or Worker:** it can read the secrets and therefore the data.
- **BTCPay Server's own security.**
- **Account pages inside an external shell:** when `SITE_SHELL_URL` is set, those pages keep `'unsafe-inline'` for scripts, because Bitpify can't vet that HTML. Every other page has a strict CSP with no inline scripts or event handlers.

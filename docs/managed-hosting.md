# Running Bitpify for other merchants (managed hosting)

For a host that runs one store per merchant without giving them a Cloudflare account. A store set up this way has no Cloudflare Access in front of `/admin`, so the Bitpify sign-in is the only gate. These switches make that safe and make the first sign-in easy. All are off unless the host sets them. A plan limit that is set but not a valid number counts as the strictest value, so a typo never lifts a limit.

| Name | Kind | What it does |
|---|---|---|
| `ADMIN_WITHOUT_ACCESS=1` | var | Admin is reachable without Cloudflare Access. Access, if also configured, still wins. |
| `ADMIN_REQUIRE_2FA=1` | var | Every staff member, the owner included, needs a passkey or an authenticator app before anything else opens. The owner cannot switch it off in Settings → Staff. |
| `STORE_SUSPENDED=1` | var | Suspends the store: see "Suspending a store" below. |
| `CORE_VERSION` | var | Free text the host sets at deploy time (a release or commit); `/health` reports it. |
| `MEDIA_QUOTA_MB` | var | Plan limit: total storage for photos, theme images, fonts and downloadable files, in MB. An upload that would pass it is refused with the numbers. Approximate: uploads that arrive at the same moment are each checked against the same total, so the limit can be passed by a few uploads at most. Each upload lists the bucket (one R2 list call per 1,000 objects). |
| `IMAGE_MAX_MB` | var | Plan limit: largest photo upload, 1 to 8 MB (core's own cap is 8). |
| `IMAGE_UPLOAD_MAX_PX` | var | With an `IMAGES` binding: each photo is resized once at upload to this longest side (320 to 4096) and stored as WebP. Animated images (GIF, animated WebP, AVIF sequences) are kept as sent. |
| `IMAGE_RESIZE_ON_SERVE=off` | var | Photos are served as stored, never resized per request. Each per-request size and format is a separate Images transformation every month, shared by every store in the account; with resizing at upload, this keeps the count to one per upload. |
| `MAX_STAFF` | var | Plan limit: staff accounts the owner may add besides themselves (`0` = owner only). |
| `ADMIN_CLAIM_SECRET` | secret, 32+ characters | Turns on the owner claim link below. Different for every store. Without it, `/admin/claim` accepts nothing. |

## The owner claim link

`/admin/setup` needs a setup token someone has to type. A host should not hand a token to a buyer, so it mints a link instead:

```
https://<store host>/admin/claim?token=<token>
```

The buyer opens it, sees their email (fixed, from the link, never from the form), chooses a name and a password, and is signed in as the owner. With `ADMIN_REQUIRE_2FA=1` they are then taken to Settings → Staff to add a passkey or an authenticator app before anything else opens.

Rules the store enforces:
- The link works only while the store has no admin. The moment the owner exists, every link, valid or not, is dead. There is no separate "used" flag to lose.
- The link expires at the time the host signed. Seven days is a sensible length. To send a new one, mint another.
- The token is signed with `ADMIN_CLAIM_SECRET`. A store never mints tokens; only the host does.
- The password rules are those of `/admin/setup`: 12 or more characters, and not in a known breach.

### Token format

`<payload>.<signature>`

- `payload` is base64url (no padding) of the UTF-8 JSON `{"e":"<owner email, lower case>","x":<expiry, Unix time in milliseconds>}`.
- `signature` is lower-case hex of HMAC-SHA256, keyed with `ADMIN_CLAIM_SECRET` (its UTF-8 bytes), over the string `admin-claim:v1:` followed by `payload` exactly as it appears in the token.

Node:

```js
import { createHmac } from 'node:crypto';

function mintClaimToken(secret, email, expiresAtMs) {
  const payload = Buffer.from(JSON.stringify({ e: email.trim().toLowerCase(), x: expiresAtMs })).toString('base64url');
  const sig = createHmac('sha256', secret).update(`admin-claim:v1:${payload}`).digest('hex');
  return `${payload}.${sig}`;
}
```

Treat the link like a password reset link: send it only to the buyer's email, and do not log it. A store's access logs hold the URL it was opened with, which is another reason the link dies once the owner exists and expires on its own.

## Suspending a store

When a subscription lapses the host sets `STORE_SUSPENDED=1` and redeploys. Nothing is deleted; setting it back to anything else (or removing it) reopens the store.

While suspended:
- The shop, cart, checkout, customer accounts and the public API answer `503` with a short "closed for now" page (the shop's name, no links), `Retry-After: 3600` and `noindex`. `robots.txt` disallows everything.
- **Still open:** `/admin` (so the owner can export their data and settle up), `/health`, the [admin API](api.md) if the owner turned it on (it is the owner's tool, like the admin), the BTCPay and Resend webhooks (an order that was already paid is still recorded), product images (`/media/`) and paid downloads (`/download/`).
- Background work: payments, webhooks and mail for orders already placed continue. Marketing campaigns, email automations, review requests and new subscription orders stop.

Only the value `1` suspends. Anything else, including `true`, does not.

## Health check

`GET /health` returns `{"ok":true,"suspended":false,"version":null}` with status 200 when the database answers, and `503` when it does not or when the store cannot serve (for example its keys are missing). `version` is the `CORE_VERSION` variable. It is never cached and holds nothing private.


## Setup cards on the admin home

Two rows in `cms_settings` (no migration; both off or empty by default) let a host guide a new merchant:

| Key | Value | What it does |
|---|---|---|
| `setup_cards` | `1` | Shows "Let's set up <store name>" above the admin home page: up to six cards, each linking to the page that does the job. A card is hidden once done (a product exists, the theme was published once, payments connected, a shipping rate exists, email sending set up, a store name other than the default plus a contact email). The section disappears when every card is done, or when the owner presses **Hide setup**, which sets the value to `0`. After that only the host can bring the cards back, by setting `setup_cards` to `1` again; the owner has no switch for it. Staff only see cards for pages they can open. |
| `sells` | comma list of `physical`, `digital`, `subscriptions` | Empty means `physical`. Without `physical` the shipping card is left out, and `subscriptions` changes the product card's wording. |

With `setup_cards` off the home page runs no extra query.

## A different store config for new shops

`store.config.ts` carries the sample shop: its name, tagline, logo, order prefix and four sample products. A host that creates shops for merchants usually wants each one to start empty and neutral. Bitpify reads that file as the module `bitpify-store-config`, so the host points the name at its own file in each shop's `wrangler.toml`, without touching Bitpify:

```toml
[alias]
"bitpify-store-config" = "./managed.store.config.ts"
```

The file default-exports `defineConfig({ ... })` like `store.config.ts`. Things to know:

- An empty `catalog` seeds no products; the shop shows "Nothing for sale yet".
- `identity.orderIdPrefix` and `identity.sealDomain` become part of order ids and the blind index of customer data. Pick them once for a shop; they cannot change later.
- The file is part of the build, so changing it only reaches a shop at its next deploy. Values a merchant can save in Admin → Settings (name, description, shipping rates, limits and more) win over the file ([docs/settings.md](settings.md)).

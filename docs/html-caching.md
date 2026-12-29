# Storefront HTML caching

**Off by default.** Online store → Preferences → *Page caching* turns it on and sets how long a copy is kept (10 to 600 seconds, 60 by default). The settings are rows in `cms_settings` (`html_cache`, `html_cache_ttl`, `html_cache_version`), so there is no migration. Code: `src/lib/htmlCache.ts` (policy and middleware), `src/core/htmlCacheVersion.ts` (version), tests in `test/html-cache.test.ts` and the *Page caching* section of `test/run.mjs`.

The worst possible bug in this feature is a cached page that shows one visitor's private data to another. Everything below is built around that.

## How it works

- The Worker decides. It looks pages up in the Workers Cache API (`caches.default`) and stores them there itself. No zone cache rule, no `Cache-Control: public` to browsers: every page, cached or not, still tells browsers `no-store`.
- The middleware runs right after the settings are read and before the theme, the catalog or any page code. A hit skips all of that; a miss renders the page as usual and stores a copy that carries every header the later middleware set (CSP, HSTS and the rest). In a shop with markets it also reads the active markets and their rates first, because they are part of the key.
- The cache key is `<request origin>/__bitpify-html-cache/<version>/<build>/<path>?<query>`:
  - **version** changes on every change that can show on a public page (below);
  - **build** is the stylesheet fingerprint plus `CORE_VERSION`, so a deploy with new styles never serves a page whose stylesheet URL is gone (an old fingerprint is a 404). A deploy that changes neither can serve a page rendered by the previous code for at most one TTL;
  - **path and query** exactly as requested, after the checks below; the host is part of the origin.
- Each stored copy records when it was stored and when it expires. On a hit the Worker checks both against the current TTL setting, so lowering the TTL takes effect at once. The stored copy also carries `Cache-Control: max-age` so the Cache API drops it by itself.
- Visitors see `x-bitpify-cache: hit` or `miss` on pages that used the cache (no header when it was bypassed). Useful for checking; it reveals nothing about anyone.

## What may be cached

Only an anonymous `GET` that returns `200` HTML, for these paths:

| Page | Path |
|---|---|
| Home | `/` |
| Shop and collections | `/shop`, `/collections`, `/collections/<handle>` |
| Product | `/shop/<slug>` |
| Content pages, policies, how paying works | `/pages/<handle>`, `/policies/<name>` (one segment), `/pay-with-bitcoin` |
| Content types and entries with pages | `/info/<type>`, `/info/<type>/<entry>` |
| Blog index and posts | `/blogs/<blog>`, `/blogs/<blog>/<post>` |

Query parameters: only `page`, `sort`, `available`, `variant`, `tag` and `reviews`, each at most once. Any other parameter (`?next=`, `?template=`, `?review=sent`, tracking tags…) means the page is rendered and not cached. The path may contain only plain characters (`A–Z a–z 0–9 - . _ ~ /`), no percent-escapes, dot segments or double slashes, so the path checked is the path the router sees. A shop whose handles use other characters simply does not cache those pages.

## What is never cached

Checked before the allowlist, and each has a test:

- `/admin` and everything under it.
- Customer account pages (`/account…`), including signed order links (`/account/order/<id>?t=…`).
- Cart, checkout, order pages and cart-recovery links (`/shop/cart`, `/shop/checkout`, `/shop/order/…`, `/shop/recover/…`).
- Downloads (`/download/…`) and review links (`/reviews/write/…`).
- Any request carrying one of Bitpify's cookies: customer session `bp_sess`, admin session `bp_admin`, flash message `bp_flash`, store password `bp_storepass`, sign-in steps `bp_admin_2fa`, `bp_cust_2fa`, `bp_login_code`, admin device `bp_device`, picked delivery country `bp_country`, with or without the `__Host-` / `__Secure-` prefix. The cart and checkout token live in the browser's local storage, not in a cookie. A test fails if any cookie the code sets is not named `bp_…`, or if a new `setCookie` call appears without being added to that test. Cookies the Worker never reads (Cloudflare's own, for example) do not stop caching.
- Any request with an `Authorization` header.
- The password page, and every page while the store is password protected (the setting is read on every request, so this is immediate).
- Search (`/search`, `/api/cms/search`).
- `/api/…`, the payment and email webhooks, email click links, `/health`, media, stylesheets, `robots.txt`, `sitemap.xml`, feeds.
- A suspended store (`STORE_SUSPENDED=1`).
- The theme editor's preview and draft rendering. The staff "View store" link either sets the store-password cookie (store protected: never cached) or opens the same page every visitor gets (store open).
- Any method but `GET` (including `HEAD`).
- Any response that is not `200`, not `text/html`, sets a cookie, varies on a request header other than `Accept-Encoding`, or says `private`.
- Any page rendered for a signed-in customer, with a flash message, or in the editor (checked again on the rendered response, behind the request checks).

The language, and in a shop with [markets](markets.md) the visitor's market with its rate, are part of the build in the key. Anything else a page may differ by per visitor must become part of the key or a bypass.

## Changes show at once: the version

`html_cache_version` is a random value in `cms_settings`, read with the other settings on every request. A new value means no page cached before it is looked up again.

- **Every admin change.** Any non-`GET` request to `/admin` by a signed-in staff member that the permission check does not refuse (401 or 403) writes a new version after it runs (`routes/admin/index.tsx`). That covers products, collections, pages, posts, theme publish, settings, stock, reviews and anything added later. The theme editor's preview frame and its draft autosave are exceptions: they change nothing a visitor sees until the theme is published. So is the price check of the Point of sale screen, which only reads.
- **Stock moves outside the admin.** Placing an order, cancelling or expiring an unpaid one (whether staff, the payment app or the cron does it), editing an order request, recording a restocked return and cancelling a paid order with restock all write a new version in the same D1 batch as the stock change (`core/stock.ts`, `lib/orders.ts`). A test fails if a file outside the admin writes stock without it.
- **Reviews changed outside the admin.** A shopper rewriting their review (it goes back to the queue and off the product page) or deleting their account (their reviews are erased) writes a new version in the same batch (`lib/reviews.ts`). The same test covers files that change `product_reviews`.
- **Turning caching off** needs no version: the setting is read on every request, and with it off the Worker neither looks up nor stores.

Not covered, by design, and bounded by the TTL: anything that changes by the clock alone, such as a blog post scheduled to go live at a set time or an automatic discount that starts or ends at a set time, appears up to one TTL late.

## BTC prices

Prices are rendered in BTC on the server at the cached BTC rate (`lib/btcRate.ts`: fresh for 10 minutes, then served while it refreshes, never past the invoice window). Taking the rate out of the HTML would mean rendering every price in the browser, so instead **a cached page never outlives the rate it shows**:

- before rendering, the Worker reads (without fetching) until when the cached rate is fresh; a page is stored only until then, and not at all while the rate is stale and being refreshed;
- the rate is read again after rendering, and the earlier of the two times wins (rates only get newer);
- with no rate at all the page shows store-currency prices only, which do not go stale, and is cached for the normal TTL. When the rate comes back, BTC-priced products that could not be bought become buyable at most one TTL later.

So a cached page never shows a rate older than an uncached page could show at that moment.

## Limits to know

- The Cache API is per data center and is not shared between them. The first visitor in each location renders the page.
- The Cache API does nothing on `*.workers.dev` and in the dashboard preview: caching only works on a custom domain or route. Cloudflare says it is unavailable for Workers fronted by Cloudflare Access; Bitpify puts Access in front of the admin only, so a storefront route is not affected unless Access is set up in front of it.
- A cache hit still runs the configuration check and reads the settings (one D1 query on a warm Worker: secrets and the catalog seed check are kept in memory); it skips the theme, policies, catalog, stock and page reads.
- There is no purge button: a new version is the purge, and any save in the admin makes one.

## Checking it

```bash
npm run test:unit      # test/html-cache.test.ts: every exclusion, the middleware with a fake cache, the version on stock moves
flock /tmp/bitpify-e2e.lock npm test   # the Page caching section runs against the real Worker
```

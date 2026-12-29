---
title: Settings
description: Find each shop setting in the admin and know which ones live elsewhere.
---

Open **Settings** in the admin menu. You see only the pages you are allowed to open. A value saved here replaces the default from `store.config.ts`.

## Change a setting

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/store-details-still.webp" />
<img src="/media/store-details.webp" alt="The contact email, the description and the time zone are filled in and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Changing the store details. The pictures use example data.</figcaption>
</figure>

1. Open **Settings** and choose a page.
2. Edit the fields.
3. Choose the page's save button.

Keys, the email sender and the payment connection also ask for your password.

## Settings pages

| Page | What you set | Who |
|---|---|---|
| Store details | Store name, contact email, search description, time zone, low-stock alert | Settings |
| Order limits | Items per order, unpaid orders per email, orders per IP per hour | Settings |
| Shipping and delivery | [Zones, rates and carriers](/orders/shipping/), and [labels](/orders/labels-and-live-prices/) | Shipping |
| Markets | [Prices and currency by country](/sell/markets/) | Owner |
| Locations | [Where you keep stock](/sell/locations/), which places sell online and where they ship | Settings |
| Taxes and duties | [VAT, reduced rates, business buyers and the tax report](/orders/taxes/), and [import duties](/orders/import-duties/) (owner) | Settings |
| Point of sale | [The till for a counter or market stall](/sell/point-of-sale/) | Settings |
| Payments | [Payment app and terms](/orders/payments/) | Owner saves |
| Checkout | Abandoned checkouts, phone number, tips, optional checkbox, "Why shop with us" points | Settings |
| Product reviews | Show reviews and send review requests | Settings |
| Store credit | Turn store credit on | Owner |
| Gift cards | Turn gift card sales on | Owner |
| Notifications | Integration keys and email sender | Owner saves |
| Email templates | Subjects and opening text of order emails | Settings |
| Rules | [Emails and tags when something happens](/admin/rules/) | Owner |
| Webhooks | [Events sent to your systems](/developers/webhooks/) | Owner |
| API access | [Tokens for your own programs](/developers/admin-api/) | Owner |
| Custom fields | Extra product and collection fields | Owner |
| Policies | Refund, privacy, terms, shipping and contact pages | Pages, blog and policies |
| Privacy & data | [Retention and the access log](/admin/privacy-and-data/) | Settings |
| Activity log | Who changed what | Owner |
| Users and permissions | [Staff and sign-in](/admin/staff-and-sign-in/) | Everyone for their own sign-in |

"Settings" in the last column means the owner and staff with **Store settings**.

## Off until you turn it on

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/reviews-on-still.webp" />
<img src="/media/reviews-on.webp" alt="Product reviews are turned on and the days before asking are set." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Turning product reviews on. The pictures use example data.</figcaption>
</figure>

Point of sale, business buyers, carrier labels, store credit, gift cards, product reviews, tips and API access start off. Abandoned checkouts start **on**: once a shopper types an email at checkout, the cart is saved. Untick **Save checkouts that aren't completed** under **Checkout** to stop this.

## Order limits

| Limit | Default |
|---|---|
| Most of one item per order | 10 |
| Unpaid order requests per email | 2 |
| New order requests per IP address per hour | 10 |

Your `store.config.ts` may set other defaults. A product can have its own maximum, and a minimum or a case size. See [Minimums and case sizes](/sell/products/#minimums-and-case-sizes).

## Set outside Settings

- **Online store:** theme, logo, menus, password protection, languages, page caching, product feed, AI shopping agents and the [Storefront API](/developers/storefront-api/). See [Themes](/store/themes/), [Languages](/store/languages/) and [Search engines and speed](/store/search-engines-and-speed/).
- **`store.config.ts`:** currency, order ID prefix and `sealDomain`.
- **Worker configuration:** your address (`PUBLIC_URL`), Turnstile keys, Cloudflare Access, customer-data keys, password pepper and order-link secret. See [Configuration](/developers/configuration/).

## Watch out

- A saved key wins over the Worker variable of the same name.
- Changing `PASSWORD_PEPPER` breaks passwords and makes keys saved in Settings unreadable.
- Payment term changes apply to the next invoice. Open invoices keep their terms.
- Do not change `sealDomain` or the currency after your first order.

---
title: Architecture
description: How the Bitpify code is laid out, how a request is routed, what runs on the schedule, and which outside services the shop talks to.
---

Bitpify is one Cloudflare Worker. It uses Hono for routes, a D1 database for data, and optional R2 and Cloudflare Images bindings for photos. The code is licensed under AGPL-3.0-only, as the file headers and `package.json` state. `LICENSE` holds the licence text.

## Code layout

| Folder | Holds |
|---|---|
| `src/core/` | The shop's rules and shapes: pricing, webhook signing, the product feed, UCP, filters. Some modules also query D1. |
| `src/lib/` | Code that touches the outside world: the database, BTCPay, mail, webhook delivery, tracking, tokens and sessions |
| `src/routes/` | HTTP handlers: `shop.tsx`, `account.tsx`, `admin/`, `api.ts`, `adminApi.ts`, `storefrontApi.ts`, `ucp.ts`, `productFeed.ts` |
| `src/views/` | Server-rendered pages (JSX) |
| `src/theme/` | The theme engine: presets, styles, the editor and the live preview |
| `src/i18n/` | Languages and the rewriting of links for each language |
| `migrations/` | 67 SQL migrations for D1. Numbers 0062 to 0064 are not used. |
| `store.config.ts` | Settings for one shop. See [Configuration](/developers/configuration/). |
| `test/` | Unit and end-to-end tests |

The aim is that business rules go in `core/` and anything that talks to D1 or an outside service goes in `lib/`, though some `core/` modules query D1 today. A deployment's own changes belong outside `core/`.

## Money and time

Every amount is an integer in minor units. Nothing is stored as a float. Times are stored in UTC and shown in the shop's time zone.

## How a request is routed

`src/index.tsx` builds the app. Global middleware first handles language prefixes, settings, the theme and page caching. Then the order matters:

1. `/health` checks that the database answers.
2. Webhooks from BTCPay (`/api/cms/btcpay/webhook`) and from the mail provider (`/api/cms/email/webhook`) are answered before the shop's password and suspension checks.
3. The admin API under `/api/admin/v1` answers before the same-origin check. It reads bearer tokens and no cookies.
4. The Storefront API, UCP and the product feed are answered before the theme loads. They read no cookies. Only a cart or checkout an AI agent prepares is saved; nothing is ordered.
5. `/api/cms`, `/admin`, `/account` and the storefront follow. The storefront checks the password and the suspension state first.

Back-office paths, such as `/admin`, `/api`, `/ucp` and `/media`, are never rewritten for languages.

## Scheduled jobs

The cron runs `scheduled()` every minute, with the hourly retention job on its own trigger. Each run does the following:

- Sends campaign and automation email, unless the store is suspended.
- Re-checks open bitcoin invoices, at most every four minutes for each.
- Releases stock for expired invoices and fills backorders.
- Runs subscriptions and gift card issue.
- Delivers due webhooks.
- Sends order emails every 5 minutes, review requests every 15 minutes, and parcel tracking every 30 minutes.
- Clears old sessions and login attempts at minute 17.

The hourly retention job deletes old access logs, activity logs and API request logs. Change entries in the API log are kept for a year. Read-only entries are kept for 30 days.

## Outside services

| Service | Used for | Inbound endpoint |
|---|---|---|
| BTCPay Server | Bitcoin invoices and their status | `/api/cms/btcpay/webhook` |
| Resend | Sending email, and bounce and complaint events | `/api/cms/email/webhook` |
| Cloudflare Access | Protects `/admin`. The Worker verifies its token. | None |
| Cloudflare Turnstile | Checks checkout, sign-up and password reset | None |
| Parcel carriers: DHL, FedEx, UPS, InPost, Nova Poshta, Ukrposhta | Live tracking, labels and live prices, optional | None |
| Google Cloud Translation | Machine translation drafts, optional | None |

The two webhook endpoints above exist to receive events from those services. They are not a public API for your code.

## Customer data

Names and addresses are sealed with the customer-data keys before they are stored (`src/lib/pii.ts`). The admin API and the webhook bodies never include them. The buyer's email is added to a webhook only for an endpoint that opted in.

## Caching

Public pages are kept in a cache keyed by a shop-wide version number. Every admin change and stock move replaces that version, so a change shows at once. The UCP catalog and the product feed use the same version.

## Where to go next

- [Configuration](/developers/configuration/) for the settings and secrets.
- [Self-host](/start/self-host/) and [Deploy button](/start/deploy-button/) for the first deploy.
- [Admin API](/developers/admin-api/), [Webhooks](/developers/webhooks/), [AI agents](/developers/ai-agents/) and [Product feed](/developers/product-feed/) for the interfaces.

These pages were written from the source code, not tested against a live deployment.

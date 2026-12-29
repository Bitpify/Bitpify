// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Lang } from './i18n/languages.ts';
import type { Theme } from './theme/schema';
export interface Env {
  DB: D1Database;
  /** Product photos (R2). Optional: without it, products use images under public/ only. */
  MEDIA?: R2Bucket;
  /** Optional Cloudflare Images binding: resizes and converts photos on /media/<key>?w=… */
  IMAGES?: ImagesBinding;
  PUBLIC_URL: string;
  BTCPAY_URL: string;
  BTCPAY_STORE_ID: string;
  /** Optional comma list, e.g. "BTC-CHAIN" to force on-chain only. Default: the store's enabled methods. */
  BTCPAY_PAYMENT_METHODS?: string;
  BTCPAY_API_KEY: string;
  BTCPAY_WEBHOOK_SECRET: string;
  ORDER_LINK_SECRET: string;
  /** Customer-data encryption (lib/pii.ts). Public key = var, the other two = secrets. */
  PII_SEAL_PUBLIC_KEY?: string;
  PII_SEAL_PRIVATE_KEY?: string;
  PII_INDEX_KEY?: string;
  /** HMAC pepper for password hashes (secret; see lib/crypto.ts). */
  PASSWORD_PEPPER?: string;
  ADMIN_SETUP_TOKEN?: string;
  /** Managed hosting: HMAC secret (32+ characters) for the owner claim link /admin/claim (lib/managed.ts). Without it the link is off. */
  ADMIN_CLAIM_SECRET?: string;
  /** "1" = every staff member needs a passkey or an authenticator app, and the owner cannot turn that off (managed hosting). */
  ADMIN_REQUIRE_2FA?: string;
  /** "1" = the shop is closed to visitors and checkout, the admin stays open (managed hosting, unpaid store; lib/managed.ts). */
  STORE_SUSPENDED?: string;
  /** Set by whoever deploys the store; reported by /health. Free text such as a release number or commit. */
  CORE_VERSION?: string;
  /** Managed hosting plan limits (lib/limits.ts, docs/managed-hosting.md). Off unless set. */
  MEDIA_QUOTA_MB?: string;
  IMAGE_MAX_MB?: string;
  IMAGE_UPLOAD_MAX_PX?: string;
  IMAGE_RESIZE_ON_SERVE?: string;
  MAX_STAFF?: string;
  /** "1" = no Cloudflare Access in front of /admin (managed hosting): the Bitpify sign-in is the only gate. Ignored while CF_ACCESS_* are set. */
  ADMIN_WITHOUT_ACCESS?: string;
  MAIL_FROM: string;
  RESEND_API_KEY?: string;
  /** Signs Resend's bounce and complaint webhook (lib/email.ts). Starts with whsec_. */
  RESEND_WEBHOOK_SECRET?: string;
  NP_API_KEY?: string;
  /** Google Cloud Translation API key (lib/machineTranslate.ts), usually saved in Settings rather than set here. */
  GOOGLE_TRANSLATE_API_KEY?: string;
  /** DHL Shipment Tracking – Unified API key (lib/carriers.ts). */
  DHL_API_KEY?: string;
  /** Ukrposhta StatusTracking bearer (lib/carriers.ts). */
  UKRPOSHTA_BEARER?: string;
  /** InPost ShipX organisation token (lib/parcels/inpost.ts), usually saved in Settings rather than set here. */
  INPOST_TOKEN?: string;
  /** Worldwide carriers: labels, live prices and tracking (docs/carriers.md). */
  UPS_CLIENT_ID?: string;
  UPS_CLIENT_SECRET?: string;
  DHL_EXPRESS_USER?: string;
  DHL_EXPRESS_PASSWORD?: string;
  DHL_PAKET_KEY?: string;
  DHL_PAKET_SECRET?: string;
  DHL_PAKET_USER?: string;
  DHL_PAKET_PASSWORD?: string;
  FEDEX_CLIENT_ID?: string;
  FEDEX_CLIENT_SECRET?: string;
  NTFY_TOPIC_URL?: string;
  /** Who gets order alerts by email: addresses, or "off". Empty = every owner account (core/notify.ts). */
  ALERT_EMAIL?: string;
  NTFY_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  /** Turnstile: checkout, account sign-up and password reset. */
  TURNSTILE_SECRET_KEY?: string;
  /** Local tests only. Applied only when this request is local dev (DEV=1 on localhost). */
  ORDER_IP_LIMIT_PER_HOUR?: string;
  /** Local end-to-end tests only (wrangler.test.toml): where the BTC rate is read from. Ignored unless the request is local dev. */
  BTC_RATE_URL?: string;
  /** Local tests only: a mock of the exchange rate source (lib/fx.ts). */
  FX_RATE_URL?: string;
  PUBLIC_TURNSTILE_SITE_KEY?: string;
  /** '1': serve before PUBLIC_URL, MAIL_FROM and the Turnstile keys are set (lib/setupAfterDeploy.ts). */
  SETUP_AFTER_DEPLOY?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  /**
   * "1" opts into local dev. It does nothing by itself: Access, Turnstile and
   * insecure cookies relax only when the request host is also localhost.
   * Never set this on a public deployment.
   */
  DEV?: string;
  /** "1" allows non-Secure cookies, and only on a local-dev request. */
  DEV_INSECURE_COOKIES?: string;
  /** tests only */
  NP_ENDPOINT?: string;
  /** The directory of apps and themes the admin shows (lib/directory.ts): another one's address, or "off". Unset = bitpify.com's. */
  DIRECTORY_URL?: string;
  /** External storefront only: URL of its frame for /account pages. Unset = the built-in storefront layout. */
  SITE_SHELL_URL?: string;
}

export interface Customer {
  id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  phone: string;
  email_verified_at: number | null;
  created_at: number;
  updated_at: number;
  /** Sealed {email, first_name, last_name, phone}; opened by lib/pii.ts. */
  pii?: string | null;
  /** The stored `email` column: the email's blind index, for queries. */
  email_key?: string;
}

export interface Admin {
  id: string;
  email: string;
  name: string;
  role: 'owner' | 'staff';
  /** Comma list of lib/permissions.ts names; ignored for the owner. */
  permissions: string;
  password_hash: string;
  /** 1 while the owner's temporary password is still in use (migration 0036). */
  must_change_password?: number;
  created_at: number;
}

/** orders.status values (migrations/0001_shop.sql). */
export type SiteStatus = 'reserved' | 'awaiting_payment' | 'paid' | 'shipped' | 'cancelled' | 'expired';
export type Flag = '' | 'processing' | 'invoice_expired' | 'needs_attention';
/** Why a payment needs a person (Orders → Payment issues). '' = none. */
export type Issue = '' | 'underpaid' | 'overpaid' | 'late' | 'double' | 'unknown_invoice' | 'invalid' | 'old_connection';

/** Row of the `orders` table. */
export interface SiteOrder {
  id: string;
  status: SiteStatus;
  currency: string;
  total_cents: number; // items after discounts — shipping is quoted with the invoice
  /** Paid from a balance (store credit, core/ledger.ts). The Bitcoin invoice is for the rest. 0 or absent on most orders. */
  tender_cents?: number;
  /** Items before discounts (null on orders from before discounts existed). */
  subtotal_cents: number | null;
  discount_cents: number;
  discount_title: string | null;
  /** Every discount the order got (core/discounts.ts, OrderDiscount[] as JSON); null on older orders. */
  discount_lines: string | null;
  free_shipping: number;
  /** Shipping rate picked at checkout, and its price then (NULL on older orders). */
  shipping_rate: string | null;
  shipping_quote_cents: number | null;
  buyer_name: string;
  buyer_email: string;
  buyer_country: string;
  buyer_address: string | null;
  buyer_city: string | null;
  buyer_postal_code: string | null;
  buyer_phone: string | null;
  buyer_note: string | null;
  ack_optional: number;
  invoice_sent_at: string | null;
  /** The checkout page's language (orders.lang, migration 0056); null on older orders = the shop's default. */
  lang?: string | null;
  /** VAT the order carries (its rate at order time; NULL on orders from before it existed). */
  vat_rate_bps: number | null;
  vat_cents: number | null;
  /** How it was sold: 'inclusive' prices contained the tax, 'exclusive' it was added; NULL untaxed/old. */
  vat_mode: string | null;
  /** VAT per rate, tax classes and reverse charge (core/orderTax.ts, migrations/0074). NULL or 0 on older orders. */
  vat_country?: string | null;
  vat_std_bps?: number | null;
  vat_reverse?: number;
  vat_relief_cents?: number;
  vat_bands?: string | null;
  vat_check?: string | null;
  /** A tip at checkout (core/pwyw.ts), inside total_cents; 0 for none. tip_max_pct: its cap when placed. */
  tip_cents: number;
  tip_max_pct: number | null;
  /** How it is delivered (migrations/0054): to an address, picked up from the shop, or to a parcel locker. */
  shipping_kind: 'ship' | 'pickup' | 'locker';
  /** The shipping rate it was placed with; NULL on older orders. A pickup order reads its pickup details from it once paid. */
  shipping_rate_id: number | null;
  /** The shop's own delivery (core/localDelivery.ts): the time picked, '' when none was asked, null when it is not one. */
  local_delivery?: string | null;
  created_at: string;
  updated_at: string;
  /** 'pos': sold at the counter (lib/pos.ts); 'storefront': sent here by a shop front of the owner's own (core/storefrontApi.ts); 'agent': prepared by an AI assistant (lib/agentCheckout.ts). NULL: the online store or staff (source tells which). */
  channel?: string | null;
}

export interface OrderMeta {
  order_id: string;
  source: 'web' | 'admin';
  shipping_cents: number | null;
  invoice_total_cents: number | null;
  btcpay_invoice_id: string | null;
  checkout_link: string | null;
  invoice_status: string | null;
  invoice_additional: string | null;
  /** 'pending' while the payment app holds the invoice for the owner's decision, 'approved' once decided, null when it was never held (migrations/0053). */
  invoice_hold: string | null;
  invoice_checked_at: number | null;
  /** Failed automatic invoice creates so far. Checkout counts as the first. */
  invoice_attempts: number;
  /** Epoch ms when the next automatic create may run. Null when none is due. */
  invoice_next_at: number | null;
  /** Epoch ms when reserved stock should be restored after an expired or invalid invoice. */
  stock_release_at: number | null;
  /** Previous BTCPay invoice to void before a replacement is created. Null when none is pending. */
  invoice_invalidate_id: string | null;
  flag: Flag;
  flag_note: string;
  issue: Issue;
  /** BTCPay invoice the issue is about when it is not the current one; '' otherwise. */
  issue_invoice: string;
  issue_at: number | null;
  issue_resolved_at: number | null;
  issue_resolution: string;
  issue_payout_link: string;
  paid_at: number | null;
  tracking_carrier: string;
  tracking_number: string;
  tracking_status: string;
  tracking_code: string;
  tracking_checked_at: number | null;
  shipped_at: number | null;
  delivered_at: number | null;
  pii_erased_at: number | null;
  /** Shipping details erased, name and email kept for a while (orders that closed unpaid). */
  shipping_erased_at?: number | null;
  /** What the order is worth after its paid items were changed (lib/orderEdits.ts); null: never changed. */
  edited_value_cents?: number | null;
  customer_id: string | null;
  /** "Ships in March 2027": the pre-order note(s) the order was placed with; '' = none. */
  preorder_note: string;
  /** Units of this order that were sold on backorder. */
  backorder_units?: number;
  /** 'digital': every item is a digital product, delivered when paid (lib/digital.ts). */
  delivery: '' | 'digital';
  /** On-chain transaction ids that paid the order, comma-separated; '' = none known (lib/txid.ts). */
  payment_txids: string;
  /** Sealed buyer fields (site migration 0005); lib/pii.ts fills buyer_* from it. */
  buyer_pii: string | null;
  buyer_email_idx: string | null;
  updated_at: number;
}

/** orders LEFT JOIN cms_order_meta — meta columns are null when no row exists yet. */
export type OrderView = SiteOrder & { [K in Exclude<keyof OrderMeta, 'order_id'>]: OrderMeta[K] | null } & {
  /** epoch ms of orders.created_at, for sorting/formatting */
  created_ms: number;
  /** The company it was placed for (lib/companies.ts). */
  company_id: string | null;
  /** The market it was placed in, and what its buyer read (core/market.ts). Null in the store currency. */
  market_id?: number | null;
  /** Import duties and taxes collected at checkout, part of total_cents, and the terms they were worked out with (core/duties.ts). */
  duty_cents?: number;
  duty_terms?: string | null;
  buyer_currency?: string | null;
  buyer_rate?: number | null;
  buyer_shown?: string | null;
  /** Paid in two (core/deposits.ts): what the first payment is for, and 1 until the rest is paid. Null, 0: paid at once. */
  deposit_cents?: number | null;
  balance_open?: number;
  /** On payment terms (core/terms.ts): the days it has, what staff took off the amount owed, and the buyer's own reference. */
  terms_days?: number | null;
  owed_less_cents?: number;
  po_number?: string | null;
  deposit_paid_at?: number | null;
  balance_requested_at?: number | null;
  balance_due_at?: number | null;
  balance_paid_at?: number | null;
  /** The invoice that paid the rest, or an order on payment terms. */
  balance_invoice_id?: string | null;
  /** Parcels shipped so far (order_shipments), for the "Partly shipped" badge. */
  parcels?: number;
  /** Comma-joined staff tags (order_tags). */
  tag_list?: string | null;
  /** In memory only, opened from buyer_pii (lib/pii.ts): the locker or parcel shop id, and the pickup code. */
  buyer_locker?: string | null;
  /** Answers to the shop's own checkout questions, from the sealed blob (lib/pii.ts openOrder). */
  buyer_answers?: import('./core/checkoutParts').Answer[] | null;
  pickup_code?: string | null;
  /** The same for a business buyer: company name and VAT number. */
  buyer_company?: string | null;
  buyer_vat_id?: string | null;
};

export interface OrderLine {
  /** Stock key: product slug, or `<slug>:<variant id>`. */
  slug: string;
  /** Product name, with the variant title when there is one. */
  name: string;
  variant_title: string | null;
  sku: string;
  image: string | null;
  quantity: number;
  unit_price_cents: number;
  line_cents: number;
  /** The product's weight in grams at order time; null = not weighed. */
  weightG: number | null;
  /** A digital product: downloaded, never shipped. */
  digital: boolean;
  /** A bundle line: what one unit held when it was ordered (core/bundles.ts). */
  components?: import('./core/bundles.ts').Component[];
  /** What a price rule took off this line (core/priceRules.ts). */
  break_cents?: number;
  /** Its add-ons (core/addons.ts), and what they cost in all on top of line_cents. Texts are opened, or null once erased. */
  addon_cents?: number;
  addons?: import('./core/addons.ts').OrderAddons[];
  /** The names in the language the order was placed in (core/lineText.ts). Only for what the buyer reads. */
  inLang?: { lang: string; name: string; addons?: import('./core/addons.ts').OrderAddons[] };
  /** The line's VAT rate and VAT (core/orderTax.ts); NULL on older orders. */
  vat_rate_bps?: number | null;
  vat_cents?: number | null;
  /** Backorder (core/backorders.ts): units not in stock when ordered, how many still are not, and the date promised. */
  backorder_qty?: number;
  backorder_owed?: number;
  backorder_date?: string | null;
  /** This line sold gift cards (order_lines.gift_card): no VAT, no discount, and codes once paid. */
  giftCard?: boolean;
  /**
   * Pay what you want (core/pwyw.ts): what the buyer chose for one item, in chosen_unit's minor units (cents of the
   * store currency, or sats), and the bounds it was accepted under. All null on a fixed-price line.
   */
  chosen_amount: number | null;
  chosen_unit: string | null;
  chosen_min: number | null;
  chosen_max: number | null;
}

export interface Address {
  id: string;
  customer_id: string;
  name: string;
  phone: string;
  country: string;
  city: string;
  address: string;
  postal_code: string;
  is_default: number;
  created_at: number;
  /** Sealed address fields; opened by lib/pii.ts. */
  pii?: string | null;
}

export type AppVars = {
  /** Admin session: when the password was last confirmed (0 = never). See lib/auth.ts confirmedRecently. */
  confirmedAt?: number;
  customer: Customer | null;
  /** The company the signed-in customer buys for (lib/companies.ts), and, on account pages, invitations waiting for them. */
  company: import('./lib/companies').Membership | null;
  companyInvites?: import('./lib/companies').Invite[];
  admin: Admin | null;
  settings: Settings;
  flash: import('./lib/auth').Flash | null;
  /** The storefront theme for this request: the live one, or the editor's draft in its preview. */
  theme: Theme;
  /** Settings → General store description, in the page's language. */
  storeDescription: string;
  /** True when the page renders inside the admin's theme editor. */
  themeEditor: boolean;
  /** The storefront language of this request (i18n/index.ts); the default language outside a prefixed page. */
  lang: Lang;
  /** The shop's active markets, and the one of this visitor (lib/markets.ts). Not set in a shop without any. */
  markets?: import('./lib/markets').LiveMarkets;
  market?: import('./lib/markets').Choice | null;
  /** The address this request came to, and its languages; not set in a shop without markets. */
  site?: import('./lib/markets').Site;
  /** The country this visitor's prices are for, when it is known. */
  country?: string | null;
  /** Store policies that have text (storefront footer and checkout). */
  policies: { path: string; title: string }[];
};

export type AppEnv = { Bindings: Env; Variables: AppVars };

export interface Settings {
  store_name: string;
  contact_email: string;
  ship_domestic_cents: number; // default shipping quote, store.config shipping.domesticCountries
  ship_intl_cents: number;     // default shipping quote, elsewhere
  /** JSON of the carriers offered when shipping, and the merchant's own (lib/carrierChoice.ts); empty = the store.config.ts list. */
  carrier_list: string;
  /** JSON of the carriers set up for labels and live prices (lib/parcels/settings.ts); empty = none. */
  carrier_settings: string;
  low_stock_threshold: number;
  /** Product reviews (core/reviews.ts): 1 = on. Off by default. */
  reviews_enabled: number;
  /** Days after delivery for the review request email; 0 = no email. */
  review_request_days: number;
  /** Expire never-invoiced order requests after N hours (0 = off). */
  reserved_expiry_hours: number;
  /** Retention in days (core/retentionPolicy.ts). 0 on delivered/shipped = keep until erased by hand; 0 on closed contact = erase with the shipping details. */
  retain_delivered_days: number;
  retain_shipped_days: number;
  retain_closed_contact_days: number;
  retain_expired_invoice_days: number;
  retain_log_days: number;
  /** 1 = every staff member must have a passkey or authenticator app before using the admin. */
  require_staff_2fa: number;
  announcement: string;
  /**
   * VAT mode (lib/vat.ts resolves it): 'off' — not registered, never charged
   * or shown; 'inclusive' — prices contain the tax, totals show it inside;
   * 'exclusive' — prices are pre-tax, the buyer's country's rate is added to
   * the invoice at checkout. Shopify calls the last two "exclude/include tax
   * in product prices".
   */
  tax_mode: string;
  /** 1 = checkout offers "Buying for a business", with a company name and VAT number. */
  tax_business: number;
  /** The shop's own EU VAT number, with its country prefix; '' = none, and then no reverse charge. */
  tax_vat_number: string;
  /** IANA zone for admin dates and the analytics day (store.config.ts `store.timeZone` is the default). */
  time_zone: string;
  /** Meta description of the storefront and the fallback for pages without their own. */
  store_description: string;
  /** Most of one product in a single order. */
  max_per_piece: number;
  /** Unpaid order requests one email can hold at once. */
  max_open_orders: number;
  /** New order requests one IP address can place per hour. */
  orders_per_ip_hour: number;
  /** Sender of every email ("Shop <shop@example.com>"); empty = the MAIL_FROM variable. The domain must be verified at the mail provider. */
  mail_from: string;
  /** Label of the optional checkout checkbox; empty = store.config.ts (or none). */
  checkout_ack: string;
  /** JSON array of "Why shop with us" items (core/store.ts parseReassurance); empty = store.config.ts or the built-in three. */
  reassurance: string;
  /** Explorer link with {txid} (https); empty = the buyer is not shown the transaction id (lib/txid.ts). */
  txid_explorer: string;
  /** 1 = the online store shows only the password page to visitors (lib/storefrontLock.ts). The password itself is not in Settings. */
  storefront_lock: number;
  /** Message on the password page; empty = a default line. */
  storefront_message: string;
  /** 1 = cache anonymous public storefront pages for a short time (lib/htmlCache.ts, docs/html-caching.md). Off by default. */
  html_cache: number;
  /** Seconds a cached page is kept, 10–600 (default 60); capped by the BTC rate's freshness. */
  html_cache_ttl: number;
  /** Changes whenever a public page may change (core/htmlCacheVersion.ts); part of the cache key. Not an admin field. */
  html_cache_version: string;
  /** 1 = answer AI shopping agents' UCP catalog requests (routes/ucp.ts, docs/ucp.md). Off by default. */
  ucp_catalog: number;
  /** 1: with the catalog on, AI assistants may prepare carts and checkouts (lib/agentCheckout.ts). */
  ucp_checkout: number;
  /** 1 = publish the product feed for shopping services (routes/productFeed.ts, docs/product-feed.md). Off by default. */
  product_feed: number;
  /** 1: the Storefront API answers (routes/storefrontApi.ts). */
  storefront_api: number;
  /** The addresses whose pages may call it, one per line. */
  storefront_origins: string;
  /** Storefront language without a URL prefix (i18n/languages.ts code). */
  default_language: string;
  /** Other storefront languages that are on, comma-separated codes, each under /<code>/. Empty = one language. */
  languages: string;
  /** 1 = show the language switcher when more than one language is on. */
  language_switcher: number;
  /** 1 = the storefront shows a machine translation only once someone has approved or edited it (core/translations.ts). */
  machine_translation_approval: number;
  /** Characters a month the owner lets machine translation send (core/translations.ts); 0 = no limit. Default 500k, Google's free allowance. */
  machine_translation_monthly_chars: number;
  /** 1 = save checkouts that get an email but no order (Orders → Abandoned checkouts, lib/checkouts.ts). */
  abandoned_checkouts: number;
  /** Phone number at checkout for orders that ship: 'required' (default), 'optional', or 'off' (not asked, never kept). core/store.ts PHONE_POLICY. */
  phone_policy: string;
  /** Tips at checkout (core/pwyw.ts tipSettings), off by default: 1 = offer a tip. */
  tips_enabled: number;
  /** 1: customers with an account can hold store credit and spend it at checkout (lib/credit.ts). */
  store_credit: number;
  /** 1: gift card products can be sold (lib/giftcards.ts). Cards already sold can be spent either way. */
  gift_cards: number;
  /** 1: staff with the Point of sale permission can sell at the counter (lib/pos.ts). Off by default. */
  pos_enabled: number;
  /** ISO code of the country the counter is in, for VAT; empty = store.config.ts shipping.defaultCountry. */
  pos_country: string;
  /** Days after a sale that its items can be exchanged at the counter (lib/posExchange.ts). 0: not there. */
  pos_exchange_days: number;
  /** 1: the admin API answers (routes/adminApi.ts). Off by default. */
  api_enabled: number;
  /** Up to three suggested tip percentages, "5,10,15". */
  tip_percents: string;
  /** 1 = the buyer may also type their own tip amount. */
  tip_custom: number;
  /** The most a tip may be, in percent of the goods after discounts (1–100). */
  tip_max_percent: number;
  /** Bitcoin payment terms (core/paymentPolicy.ts): defaults come from store.config.ts `payment`. */
  pay_signed_off: number;
  pay_confirmations: number;
  pay_invoice_hours: number;
  pay_overpay_cents: number;
  pay_auto_invoice: number;
  pay_expiry_stock: string;
  pay_grace_minutes: number;
  pay_reminder_hours: number;
  /** The payment app the owner chose (core/paymentApps.ts): 'opentill', 'btcpay' or '' (not chosen: the API key says which). */
  payment_app: string;
  /** JSON of the owner's reworded order emails (core/emailTemplates.ts); empty = the built-in wording. */
  email_templates: string;
  /** Logo in the top bar of every email (/site/…, /media/… or https); empty = the shop's name (core/emailLook.ts). */
  email_logo: string;
  /** 'light' (default) or 'dark' frame for every email. */
  email_style: string;
  /** 1 shows the "Set up your store" cards on the admin home (lib/setupCards.ts). Off by default; a host turns it on. */
  setup_cards: number;
  markets_on: number; // 1 while a market is active; written by lib/markets.ts, never typed
  /** What the shop sells, a comma list of physical, digital, subscriptions. Empty = physical. Orders the setup cards. */
  sells: string;
}

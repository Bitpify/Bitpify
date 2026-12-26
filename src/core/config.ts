// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Bitpify store configuration: everything that is specific to one shop.
 * Each deployment edits `store.config.ts` at the repo root; the code reads it
 * only through this module.
 */

export type ProductSpec = { label: string; value: string };

/**
 * A product in store.config.ts `catalog`. These only seed the `products`
 * table the first time it is empty; after that, products are edited in
 * Admin → Products.
 */
export type SeedProduct = {
  /** URL-safe id (a-z, 0-9, -): permanent, also the key of the `stock` table. */
  slug: string;
  name: string;
  /** Unit price in minor units (cents) of `currency`, so totals never use floats. */
  priceCents: number;
  /** Site paths under public/ (e.g. '/products/bar.png'); the first is the main image. */
  images: readonly string[];
  description?: string;
  /** Total pieces ever made (limited editions). */
  mintage?: number;
  specs?: readonly ProductSpec[];
  /** Display order: ascending, then slug. Defaults to the array order. */
  sortKey?: number;
};

export type Carrier = {
  id: string;
  name: string;
  /** Tracking page; `{n}` is replaced by the tracking number. */
  trackingUrl: string;
};

export type StoreConfig = {
  store: {
    name: string;
    /** Storefront origin, e.g. https://www.example.com (no trailing slash). */
    shopUrl: string;
    /** Where /admin and /account are served, if not on `shopUrl` (no trailing slash). */
    cmsUrl?: string;
    /** Store logo: a site path under public/ (e.g. '/brand/logo.svg') or an https URL. */
    logoUrl?: string;
    /** Favicon: a site path under public/. */
    faviconUrl?: string;
    contactEmail: string;
    /** One line under the store name on the home page. */
    tagline?: string;
    /** Meta description for search engines and link previews. */
    description?: string;
    /** Storefront product page; `{slug}` is replaced. Default `/shop/{slug}`. */
    productPath?: string;
    /** Page explaining how paying in Bitcoin works. Default: the built-in /pay-with-bitcoin. */
    paymentInfoUrl?: string;
    /**
     * Where the "Powered by Bitpify" link in the storefront footer points. Default: the official repository.
     * If you run a modified version for users over a network, the AGPL requires you to offer them your version's
     * source code: set this to where it is published (https only).
     */
    sourceUrl?: string;
    /** One line in the storefront footer, e.g. where you ship from. */
    footerNote?: string;
    /**
     * IANA time zone for admin dates and the analytics day
     * (for example `UTC` or `America/New_York`). Omitted or blank means UTC.
     */
    timeZone?: string;
    /** Extra links in the storefront header, after Shop. */
    navLinks?: readonly { label: string; href: string }[];
    /**
     * Hostnames the storefront's Turnstile widget may run on. An entry starting
     * with "*." allows one DNS label in front (preview deploys). Defaults to
     * the `shopUrl` host.
     */
    turnstileHosts?: readonly string[];
    /**
     * Set true if your storefront seals orders itself (with PII_SEAL_PUBLIC_KEY
     * and PII_INDEX_KEY) and serves GET /api/pii-check; the admin then checks
     * its key fingerprints match. Default false: orders go through /api/cms/orders.
     */
    storefrontSeals?: boolean;
  };
  identity: {
    /** Order ids look like `<prefix>-YYYYMMDD-xxxxxxxx`. Letters/digits, 2–8 chars. */
    orderIdPrefix: string;
    /**
     * Domain-separation label for sealed customer data. Changing it makes every
     * existing sealed row unreadable, so set it once before the first order.
     */
    sealDomain: string;
  };
  /** ISO 4217 code with exactly two decimals (EUR, USD…); every price and total is in minor units of it. Zero- and three-decimal codes (JPY, KWD) are rejected at load. */
  currency: string;
  /** Initial products: copied into the database once, when it has none. Then edit them in Admin → Products. */
  catalog: readonly SeedProduct[];
  checkout?: {
    /**
     * Optional checkbox in checkout. Omit it, or leave it empty, and checkout
     * shows no extra acknowledgement. When a buyer ticks it, the order stores
     * `ack_optional` = 1 and staff see this label.
     */
    optionalAck?: string;
    /**
     * The "Why shop with us" card beside the cart. Omit for the defaults
     * (encrypted details, Bitcoin invoice, tracked shipping).
     */
    reassurance?: Array<{ title: string; text: string; link?: { href: string; label: string } }>;
  };
  payment: {
    /**
     * Set true only after you have reviewed the terms in this block.
     * The example shop leaves it false, so those numbers are samples, not a
     * claim that an operator approved them. The shop still uses the numbers;
     * the admin payments page shows whether they are signed off.
     */
    signedOff: boolean;
    /** On-chain confirmations before a paid order may ship: 0, 1, 2 or 6 (3 to 5 count as 6) with BTCPay Server, 1 to 6 with Bitpify Payments (the same number as in the app). (The admin, Settings → Payments, can override every value in this block.) */
    confirmationsBeforeShipment: number;
    /** Invoice lifetime; the BTC amount is fixed for this long. */
    invoiceExpiryHours: number;
    /** Overpayments at or above this (minor units) are returned minus the network fee. */
    overpaymentReturnThresholdCents: number;
    /**
     * Create a BTCPay invoice as soon as checkout reserves the stock and send
     * the buyer to pay. Default true. false keeps the manual flow: the order
     * stays reserved until staff send an invoice.
     */
    autoInvoice?: boolean;
    /**
     * Unpaid BTCPay status Expired or Invalid. "release" (default) restores
     * stock after expiryGraceMinutes. "hold" only flags the order so a late
     * payment can still complete it; staff send a new invoice or expire it.
     * A partial payment is never released automatically.
     */
    expiryStock?: 'hold' | 'release';
    /**
     * Minutes after Expired or Invalid before stock is restored. Default 60.
     * 0 restores on the webhook. Ignored when expiryStock is "hold".
     */
    expiryGraceMinutes?: number;
    /**
     * Hours after an invoice was sent at which an unpaid buyer gets one reminder
     * email. Default 3. 0 turns reminders off; a value at or past
     * invoiceExpiryHours is ignored (the invoice would be gone).
     */
    invoiceReminderHours?: number;
  };
  shipping: {
    /** ISO country codes (or names, as buyers type them) that get the domestic rate. */
    domesticCountries: readonly string[];
    /** Pre-filled in address forms. */
    defaultCountry?: string;
    /** Default quotes in minor units; staff can change them per order. */
    domesticCents: number;
    internationalCents: number;
  };
  /** Abuse limits for order requests (reservations hold stock unpaid). */
  limits: {
    maxPerPiece: number;
    maxOpenOrdersPerEmail: number;
    /**
     * New order requests one IP address can place per hour (default 10).
     * Per-email limits alone let one person hold a limited drop with many
     * addresses; Turnstile slows that down, this caps it.
     */
    maxOrdersPerIpPerHour?: number;
  };
  carriers: readonly Carrier[];
};

export const defineConfig = (c: StoreConfig) => c;

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Your shop. Edit this file for your deployment: name, URLs, payment terms,
 * shipping and carriers. Prices are in minor units (cents).
 *
 * Products are edited in Admin → Products. `catalog` below only seeds them the
 * first time the database has none.
 *
 * Bitpify reads this file as the module `bitpify-store-config`. A deployment that
 * pins Bitpify (for example as a git submodule) can point that name at its own
 * file with a module alias in its wrangler.toml and leave this one alone:
 *
 *   [alias]
 *   "bitpify-store-config" = "./store.config.ts"
 */
import { defineConfig } from './src/core/config.ts';

export default defineConfig({
  store: {
    name: 'Example Mint',
    shopUrl: 'https://shop.example.com',
    logoUrl: '/brand/logo.svg',
    faviconUrl: '/brand/favicon.svg',
    contactEmail: 'shop@example.com',
    tagline: 'Limited-run bullion and chips. Bitcoin only.',
    description: 'Example Mint sells limited-run silver bars, rounds and chips for bitcoin. On-chain payments only.',
    footerNote: 'On-chain Bitcoin only.',
    /** IANA zone for admin dates and analytics. UTC when omitted. */
    timeZone: 'UTC',
    turnstileHosts: ['shop.example.com'],
    /** Where "Powered by Bitpify" links. Leave out for the official repository; a modified version sets its own source address here (AGPL). */
    // sourceUrl: 'https://git.example.com/example-mint/bitpify',
  },
  identity: {
    orderIdPrefix: 'EXM',
    sealDomain: 'example-mint',
  },
  currency: 'EUR',
  catalog: [
    {
      slug: 'silver-bar-1oz', name: 'Silver Bar 1 oz', priceCents: 5900, mintage: 500, sortKey: 1,
      images: ['/products/silver-bar.png'],
      description: 'A one-ounce bar of .999 fine silver, struck and numbered by hand.',
      specs: [{ label: 'Metal', value: 'Silver .999' }, { label: 'Weight', value: '31.1 g' }, { label: 'Size', value: '50 × 28 mm' }],
    },
    {
      slug: 'gold-chip', name: 'Gold Chip', priceCents: 24900, mintage: 100, sortKey: 2,
      images: ['/products/gold-chip.png'],
      description: 'A gold-plated collector chip with a numbered edge.',
      specs: [{ label: 'Finish', value: 'Gold plated' }, { label: 'Diameter', value: '39 mm' }],
    },
    {
      slug: 'poker-chip-set', name: 'Poker Chip Set', priceCents: 12900, sortKey: 3,
      images: ['/products/chip-set.png'],
      description: 'Twenty clay chips in four colours, in a wooden case.',
      specs: [{ label: 'Chips', value: '20' }, { label: 'Material', value: 'Clay' }],
    },
    {
      slug: 'silver-round', name: 'Silver Round', priceCents: 3900, sortKey: 4,
      images: ['/products/silver-round.png'],
      description: 'A one-ounce silver round with a reeded edge.',
      specs: [{ label: 'Metal', value: 'Silver .999' }, { label: 'Weight', value: '31.1 g' }],
    },
  ],
  checkout: {
    // optionalAck is off unless you set a label. Example:
    // optionalAck: 'I have read the handling note. This order does not include gift wrapping.',
    // Optional. Leave out to use the defaults (encrypted details, Bitcoin invoice, tracked shipping).
    reassurance: [
      { title: 'Checked before shipping', text: 'Every item is inspected and packed with care before it ships.' },
      { title: 'Bitcoin invoice', text: 'Checkout opens an on-chain Bitcoin invoice. If it cannot be opened immediately, we email it and keep the items reserved.', link: { href: '/pay-with-bitcoin', label: 'Pay with Bitcoin' } },
      { title: 'Private by design', text: 'Your name and address are encrypted before they are stored, and erased 30 days after delivery.' },
    ],
  },
  payment: {
    signedOff: false,
    confirmationsBeforeShipment: 2,
    invoiceExpiryHours: 6,
    overpaymentReturnThresholdCents: 500,
    // Checkout creates the BTCPay invoice and sends the buyer to pay.
    // false: the order stays reserved until staff send an invoice.
    autoInvoice: true,
    // 'release' restores stock expiryGraceMinutes after BTCPay says the
    // invoice Expired or Invalid. 'hold' only flags it; staff decide.
    expiryStock: 'release',
    expiryGraceMinutes: 60,
    // One reminder email this many hours after the invoice, if it is still unpaid. 0 = off.
    invoiceReminderHours: 3,
  },
  shipping: {
    domesticCountries: ['US', 'United States'],
    defaultCountry: 'United States',
    domesticCents: 300,
    internationalCents: 2500,
  },
  limits: {
    maxPerPiece: 10,
    maxOpenOrdersPerEmail: 2,
    maxOrdersPerIpPerHour: 10,
  },
  carriers: [
    { id: 'dhl', name: 'DHL', trackingUrl: 'https://www.dhl.com/en/express/tracking.html?AWB={n}' },
    { id: 'fedex', name: 'FedEx', trackingUrl: 'https://www.fedex.com/fedextrack/?trknbr={n}' },
    { id: 'ups', name: 'UPS', trackingUrl: 'https://www.ups.com/track?tracknum={n}' },
    { id: 'usps', name: 'USPS', trackingUrl: 'https://tools.usps.com/go/TrackConfirmAction?tLabels={n}' },
    { id: 'dpd', name: 'DPD', trackingUrl: 'https://www.dpdgroup.com/nl/mydpd/my-parcels/track?lang=en&parcelNumber={n}' },
    { id: 'gls', name: 'GLS', trackingUrl: 'https://gls-group.eu/EU/en/parcel-tracking?match={n}' },
    { id: 'royal_mail', name: 'Royal Mail', trackingUrl: 'https://www.royalmail.com/track-your-item#/tracking-results/{n}' },
    { id: 'postnl', name: 'PostNL', trackingUrl: 'https://postnl.post/track?barcodes={n}' },
    { id: 'deutsche_post', name: 'Deutsche Post', trackingUrl: 'https://www.dhl.de/en/privatkunden/dhl-sendungsverfolgung.html?piececode={n}' },
  ],
});

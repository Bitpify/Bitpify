// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The shop of a deployment made with the Deploy to Cloudflare button (see docs/deploy-button.md).
 * Replaces store.config.ts of the main repository in the template: a neutral name, no example
 * products, and the shop address taken from the PUBLIC_URL value of the deploy form, because this
 * file is compiled into the Worker and cannot know the address any other way. The store name,
 * contact address, products and most settings are changed in the admin; edit this file for the
 * rest (shipping, carriers, payment terms).
 */
import { env } from 'cloudflare:workers';
import { defineConfig } from './src/core/config.ts';

const shopUrl = String(env.PUBLIC_URL ?? '').trim().replace(/\/$/, '') || 'https://unset.invalid';
// "My Shop <shop@example.com>" or a bare address.
const contactEmail = /<([^>]+)>/.exec(String(env.MAIL_FROM ?? ''))?.[1] ?? (String(env.MAIL_FROM ?? '').trim() || 'shop@example.com');

export default defineConfig({
  store: {
    name: 'My Shop',
    shopUrl,
    logoUrl: '/brand/logo.svg',
    faviconUrl: '/brand/favicon.svg',
    contactEmail,
    tagline: 'A Bitcoin-only shop.',
    description: 'An online shop that takes Bitcoin on-chain, and nothing else.',
    footerNote: 'On-chain Bitcoin only.',
    /** IANA zone for admin dates and analytics. UTC when omitted. */
    timeZone: 'UTC',
    /** Where "Powered by Bitpify" links. Leave out for the official repository; a modified version sets its own source address here (AGPL). */
    // sourceUrl: 'https://git.example.com/example-mint/bitpify',
  },
  identity: {
    orderIdPrefix: 'ORD',
    sealDomain: 'bitpify-shop',
  },
  currency: 'EUR',
  // Products are added in the admin.
  catalog: [],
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
    { id: 'usps', name: 'USPS', trackingUrl: 'https://tools.usps.com/go/TrackConfirmAction?tLabels={n}' },
    { id: 'ups', name: 'UPS', trackingUrl: 'https://www.ups.com/track?tracknum={n}' },
    { id: 'dhl', name: 'DHL', trackingUrl: 'https://www.dhl.com/en/express/tracking.html?AWB={n}' },
    // Carriers below also get live status and delivery from their API (see README → Parcel tracking).
    { id: 'nova_poshta', name: 'Nova Poshta', trackingUrl: 'https://novaposhta.ua/tracking/?cargo_number={n}' },
    { id: 'ukrposhta', name: 'Ukrposhta', trackingUrl: 'https://track.ukrposhta.ua/tracking_UA.html?barcode={n}' },
    { id: 'inpost', name: 'InPost', trackingUrl: 'https://inpost.pl/sledzenie-przesylek?number={n}' },
  ],
});

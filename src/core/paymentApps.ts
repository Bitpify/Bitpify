// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Payment apps: the server that creates a shop's Bitcoin invoices and says when they are paid.
 *
 * Two apps are supported and they stand side by side. Both speak the same invoice API (BTCPay's Greenfield
 * API), so the shop talks to either through one client; what differs is written down here, in one place:
 * how a key and a store id look, what the app can do, and the words the admin uses for it.
 *
 * The order of `PAYMENT_APPS` is the order the admin lists them in. Neither is a "default" or a "fallback":
 * a shop that has not chosen yet sees both, and an existing connection keeps working as it was.
 */

export type PaymentAppId = 'opentill' | 'btcpay';

export type PaymentApp = {
  id: PaymentAppId;
  /** The name shown to the owner. */
  label: string;
  /** The same name as it reads inside a sentence ("BTCPay has a webhook…"). */
  short: string;
  /** One honest sentence: what it is. */
  about: string;
  /** Where the owner finds each value in that app (shown as the hint under the field). */
  where: { server: string; store: string; key: string; webhook: string };
  /** Returns an error message, or null when the value looks right. Only the shape is checked; the server is asked next. */
  checkStoreId: (v: string) => string | null;
  checkApiKey: (v: string) => string | null;
  /**
   * Whether the app can create a refund for the shop. Bitpify Payments is watch-only: it never holds funds or
   * spending keys, so the owner refunds from their own wallet.
   */
  refunds: boolean;
};

const PAYMENTS_KEY = /^otk_[A-Za-z0-9_-]{20,120}$/;

export const PAYMENT_APPS: readonly PaymentApp[] = [
  {
    id: 'opentill',
    label: 'Bitpify Payments',
    short: 'Bitpify Payments',
    about: 'A watch-only Bitcoin checkout on your own Cloudflare account. It never holds funds or spending keys: buyers pay straight to your wallet.',
    where: {
      server: 'The address of your Bitpify Payments deployment, like https://pay.yourshop.com.',
      store: 'Bitpify Payments dashboard → Settings → Store ID.',
      key: 'Bitpify Payments dashboard → Settings → API keys. Starts with otk_. Make it for this store only, with just: view invoices, create invoice, modify invoices.',
      webhook: 'The secret of the Bitpify Payments webhook that points at the Webhook URL above, for all invoice events.',
    },
    checkStoreId: (v) => (/^[A-Za-z0-9_-]{8,64}$/.test(v) ? null : 'A store id is 8–64 letters, digits, - or _ (Bitpify Payments dashboard → Settings → Store ID).'),
    checkApiKey: (v) => (PAYMENTS_KEY.test(v) ? null : 'A Bitpify Payments API key starts with otk_ and has no spaces (Bitpify Payments dashboard → Settings → API keys).'),
    refunds: false,
  },
  {
    id: 'btcpay',
    label: 'BTCPay Server',
    short: 'BTCPay',
    about: 'The established open-source Bitcoin payment server. You run it, or someone runs it for you; buyers pay to your wallet.',
    where: {
      server: 'The address of your BTCPay Server, like https://pay.yourshop.com.',
      store: 'BTCPay → Store → Settings → General → Store ID.',
      key: 'BTCPay → Account → Manage account → API keys, for this store only, with just: view invoices, create invoice, modify invoices.',
      webhook: 'The secret of the BTCPay webhook that points at the Webhook URL above, for all invoice events.',
    },
    checkStoreId: (v) => (/^[A-Za-z0-9]{16,64}$/.test(v) ? null : 'A store id is 16–64 letters and digits (BTCPay → Store → Settings → General → Store ID).'),
    checkApiKey: (v) => (/^[A-Za-z0-9]{20,100}$/.test(v) ? null : 'An API key is 20–100 letters and digits (BTCPay → Account → Manage account → API keys).'),
    refunds: true,
  },
];

export const isPaymentAppId = (v: unknown): v is PaymentAppId => PAYMENT_APPS.some((a) => a.id === v);

export const paymentAppById = (id: PaymentAppId): PaymentApp => PAYMENT_APPS.find((a) => a.id === id)!;

/**
 * The app a shop uses: the one the owner saved. Without a saved choice (a connection made in the Worker
 * configuration before apps existed), the key says which it is: a Bitpify Payments key starts with `otk_`, which
 * no BTCPay key does. So an existing shop keeps behaving exactly as before.
 */
export function paymentAppOf(saved: string | undefined | null, apiKey: string | undefined | null): PaymentApp {
  if (isPaymentAppId(saved)) return paymentAppById(saved);
  return paymentAppById(typeof apiKey === 'string' && apiKey.startsWith('otk_') ? 'opentill' : 'btcpay');
}

/**
 * Permissions that a granted permission already includes, in both apps. A key made with only "modify
 * invoices" can create and view invoices too, so the connection test must not ask for them separately.
 */
const INCLUDES: Record<string, readonly string[]> = {
  'btcpay.store.canmodifyinvoices': ['btcpay.store.cancreateinvoice', 'btcpay.store.canviewinvoices', 'btcpay.store.canmanageinvoicestatus'],
  'btcpay.store.canmodifystoresettings': ['btcpay.store.canviewstoresettings', 'btcpay.store.canviewinvoices', 'btcpay.store.canmodifyinvoices', 'btcpay.store.cancreateinvoice', 'btcpay.store.canmanageinvoicestatus'],
  'btcpay.store.canmanageinvoicestatus': ['btcpay.store.canviewinvoices'],
  'btcpay.store.canviewstoresettings': ['btcpay.store.canviewinvoices'],
};

/** Does the key hold `want` for this store, directly, scoped to the store, or through a permission that includes it? */
export function holdsPermission(granted: readonly string[], want: string, storeId: string): boolean {
  const base = (p: string) => (p.endsWith(`:${storeId}`) ? p.slice(0, -storeId.length - 1) : p);
  return granted.some((g) => {
    const p = base(g);
    return p === want || (INCLUDES[p]?.includes(want) ?? false);
  });
}

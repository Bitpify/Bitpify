// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Core store modules (src/core): products (D1), payment terms from
 * store.config.ts, stock/order SQL, sealing. The order API and the admin share
 * them, so they never disagree about prices, stock rules or order ids.
 */
export { CURRENCY, formatMoney, getProduct, getProducts, loadProducts, productImageUrl, seedCatalog } from '../core/catalog.ts';
export type { CatalogProduct, Product } from '../core/catalog.ts';
export { createOrderId, ensureStockRows, isOrderId, readAllStock, reserveOrder, restoreOrder, StockError } from '../core/stock.ts';
export { CONFIRMATION_CHOICES, supportedConfirmations, invoiceExpiryMs, invoiceRateHoldSentence, overpaymentThresholdLabel, paymentPolicy, requireSignedPaymentPolicy } from '../core/paymentPolicy.ts';
export { default as storeConfig } from '../../store.config.ts';

import { paymentPolicy } from '../core/paymentPolicy.ts';

/** BTCPay invoice window, in minutes, from the configured payment terms. */
export const invoiceExpiryMinutes = () => paymentPolicy.invoiceExpiryHours * 60;

/** BTCPay speed policy for the configured confirmations before shipment. */
export function speedPolicy(): 'HighSpeed' | 'MediumSpeed' | 'LowMediumSpeed' | 'LowSpeed' {
  const n = paymentPolicy.confirmationsBeforeShipment;
  if (n <= 0) return 'HighSpeed';
  if (n === 1) return 'MediumSpeed';
  if (n <= 2) return 'LowMediumSpeed';
  return 'LowSpeed'; // 6 confirmations
}

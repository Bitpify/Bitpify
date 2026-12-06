// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { paymentAppOf, type PaymentApp } from '../core/paymentApps';
import type { Env, Settings } from '../types';

/** The payment app this shop uses: the owner's saved choice, or, for a connection made before apps existed, the one its API key belongs to. */
export const appOfShop = (s: Pick<Settings, 'payment_app'>, env: Pick<Env, 'BTCPAY_API_KEY'>): PaymentApp => paymentAppOf(s.payment_app, env.BTCPAY_API_KEY);

/** Said instead of trying: a watch-only app has no refund to create. */
export const noRefundMessage = (app: PaymentApp) =>
  `${app.label} never holds your funds, so it cannot create a refund. Send the refund from your own wallet, then note it on the order.`;

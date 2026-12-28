// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Pickup orders (privacy shipping kit, migrations/0054). The pickup address and instructions are hidden until
 * the order is paid: before that the buyer sees only the area the merchant wrote. This is the one place that
 * decides what a pickup order may show, and the only caller of core/shipping.ts pickupDetails.
 */
import type { OrderView } from '../types';
import { pickupArea, pickupDetails } from '../core/shipping';

type D1Database = import('@cloudflare/workers-types').D1Database;

export type PickupView = {
  /** The public area, or '' when the rate is gone. */
  area: string;
  /** True once the order is paid: the fields below are filled only then. */
  revealed: boolean;
  /** Null when the rate was deleted or changed kind since: the buyer is told to ask the shop. */
  address: string | null;
  instructions: string | null;
  /** Null when erased with the buyer's data. */
  code: string | null;
};

/** Paid (or picked up / ready). A cancelled or refunded order hides the address again. */
export const pickupRevealed = (o: Pick<OrderView, 'status'> & { balance_open?: number; terms_days?: number | null }) => (o.status === 'paid' && (!o.balance_open || o.terms_days != null)) || o.status === 'shipped';

/**
 * What the buyer of this order may see about its pickup. Null for an order that is not a pickup.
 * The address, instructions and code are read only when the order is paid.
 */
export async function pickupFor(db: D1Database, o: Pick<OrderView, 'status' | 'shipping_kind' | 'shipping_rate_id' | 'pickup_code' | 'balance_open' | 'terms_days'>): Promise<PickupView | null> {
  if (o.shipping_kind !== 'pickup') return null;
  if (!pickupRevealed(o)) return { area: (await pickupArea(db, o.shipping_rate_id)) ?? '', revealed: false, address: null, instructions: null, code: null };
  const d = await pickupDetails(db, o.shipping_rate_id);
  return { area: d?.area ?? '', revealed: true, address: d?.address ?? null, instructions: d?.instructions || null, code: o.pickup_code ?? null };
}

/** For staff on the order page: everything, whatever the status (the address is the shop's own). */
export async function pickupForStaff(db: D1Database, o: Pick<OrderView, 'shipping_kind' | 'shipping_rate_id' | 'pickup_code'>): Promise<PickupView | null> {
  if (o.shipping_kind !== 'pickup') return null;
  const d = await pickupDetails(db, o.shipping_rate_id);
  return { area: d?.area ?? '', revealed: true, address: d?.address ?? null, instructions: d?.instructions || null, code: o.pickup_code ?? null };
}

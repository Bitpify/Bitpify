// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import storeConfig from 'bitpify-store-config';
import type { Settings } from '../types';
import { loadZones, seedZones, type Zone } from '../core/shipping';

type D1Database = import('@cloudflare/workers-types').D1Database;

/** The shop's shipping zones; on first use, made from the old domestic / international amounts. */
export async function shippingZones(db: D1Database, settings: Settings): Promise<Zone[]> {
  const zones = await loadZones(db);
  if (zones.length) return zones;
  try {
    await seedZones(db, { domesticCountries: [...storeConfig.shipping.domesticCountries], domesticCents: settings.ship_domestic_cents, intlCents: settings.ship_intl_cents });
  } catch (e) {
    console.warn('shipping zones: seeding failed', e instanceof Error ? e.message : e);
  }
  return loadZones(db);
}

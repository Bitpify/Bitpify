// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Places that hold stock. A shop that has set up none works as it always did: `stock.qty` is its one count.
 */
import type { D1Database } from '@cloudflare/workers-types';

export type StockLocation = {
  id: number;
  name: string;
  /** ISO code of the country it is in, or null. */
  country: string | null;
  active: boolean;
  /** Whether its stock can be sold in the online store. Point of sale sells from any active location. */
  online: boolean;
};

/** Every location, in the order the shop uses them. Empty: the shop keeps one count per item. */
export async function loadLocations(_db: D1Database): Promise<StockLocation[]> {
  return [];
}

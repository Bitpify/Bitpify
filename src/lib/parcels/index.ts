// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Env } from '../../types';
import { dhlExpress } from './dhlexpress';
import { dhlPaket } from './dhlpaket';
import { fedex } from './fedex';
import { inpost } from './inpost';
import { novaPoshta } from './novaposhta';
import { ups } from './ups';
import type { CarrierSettings } from './settings';
import type { CarrierApi, CarrierService } from './types';

/** Carriers with prices and labels. Tracking of a number typed by hand is separate (lib/carriers.ts). */
export const CARRIER_APIS: readonly CarrierApi[] = [novaPoshta, inpost, fedex, ups, dhlExpress, dhlPaket];
export const carrierApi = (id: string): CarrierApi | null => CARRIER_APIS.find((c) => c.id === id) ?? null;
export const serviceOf = (c: CarrierApi | null, id: string): CarrierService | null => c?.services.find((s) => s.id === id) ?? null;
/** Carriers this shop has set up. */
export const readyCarriers = (env: Env, settings: CarrierSettings) => CARRIER_APIS.filter((c) => c.missing({ env, settings }) === null);

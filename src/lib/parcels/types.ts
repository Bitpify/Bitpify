// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Carrier-neutral prices and labels (docs/carriers.md). A carrier implements what its API offers; everything is
 * optional, and the rest of the shop asks before it uses one. The merchant's own carrier account pays the carrier:
 * Bitpify only sends the request.
 */
import type { Env } from '../../types';
import type { RateKind } from '../../core/shipping';
import type { CarrierSettings } from './settings';

export type LockerSize = 'small' | 'medium' | 'large';
export interface ParcelSize { weightG: number; lengthCm: number; widthCm: number; heightCm: number; lockerSize?: LockerSize }
export interface QuoteRequest {
  service: string;
  parcel: ParcelSize;
  /** The only thing about the buyer a price question may hold, and only for a carrier with `priceNeedsCity`. */
  city: string;
  /** Declared value in minor units of the carrier's currency. */
  valueCents: number;
}
export interface LabelTo { name: string; phone: string; email: string; street: string; building: string; flat: string; city: string; region: string; postalCode: string; /** Branch number or locker id. */ point: string }
export interface LabelRequest { service: string; parcel: ParcelSize; to: LabelTo; valueCents: number; description: string; labelId: number; reference: string }
export interface LabelResult { ref: string; /** '' while the carrier hasn't given it yet. */ tracking: string; costCents: number | null }

export interface CarrierCtx { env: Env; settings: CarrierSettings; fetchImpl: typeof fetch; timeoutMs?: number; /** Pause between two status checks (tests: 0). */ pollMs?: number }

export interface CarrierService { id: string; label: string; to: 'address' | 'branch' | 'locker'; /** Which kind of rate can use its price. */ rateKind: RateKind }

export interface CarrierApi {
  /** Same id as in store.config.ts `carriers`, so tracking works as for a number typed by hand. */
  id: string;
  name: string;
  /** Both ends of a parcel are in this country, and its prices are in this currency. */
  country: string;
  currency: string;
  services: readonly CarrierService[];
  priceNeedsCity: boolean;
  /** What still has to be set up, or null when it can be used. */
  missing(ctx: Pick<CarrierCtx, 'env' | 'settings'>): string | null;
  quote?(ctx: CarrierCtx, q: QuoteRequest): Promise<number>;
  createLabel?(ctx: CarrierCtx, r: LabelRequest): Promise<LabelResult>;
  /** Reads a label again, for carriers that give the tracking number later. */
  checkLabel?(ctx: CarrierCtx, ref: string): Promise<LabelResult>;
  /** Looks for a label whose answer was lost. `number`: typed by staff, when the carrier has no reference to search by. */
  findLabel?(ctx: CarrierCtx, q: { reference: string; since: number; number: string }): Promise<LabelResult | null>;
  /** True when `findLabel` needs the number staff read in the carrier's own account. */
  findNeedsNumber?: boolean;
  getLabelFile?(ctx: CarrierCtx, ref: string): Promise<Uint8Array>;
  cancelLabel?(ctx: CarrierCtx, ref: string): Promise<void>;
}

/** The carrier said no, or was never asked: nothing was made or changed. The message is safe to show to staff. */
export class CarrierRefused extends Error {}
/** No clear answer: a timeout, a dropped connection, an error page. The request may have gone through. */
export class CarrierUnsure extends Error {}

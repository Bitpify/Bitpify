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
  /** All a price question may hold about the buyer: the city, only for a carrier with `priceNeedsCity`, and for a worldwide carrier also the country (ISO code) and postal code. */
  city: string;
  country: string;
  postalCode: string;
  /** The shop's currency: asked for where the carrier lets you choose. */
  currency: string;
  /** Declared value in minor units of the carrier's currency; for a worldwide carrier, of the shop's. */
  valueCents: number;
}
export interface LabelTo { name: string; phone: string; email: string; street: string; building: string; flat: string; city: string; region: string; postalCode: string; /** Branch number or locker id. */ point: string; /** Worldwide carriers: ISO code and a second address line. `region` is then the state or province code. */ country?: string; line2?: string }
/** One line of the customs papers. `weightG` and `unitCents` are for one item. */
export interface CustomsLine { description: string; quantity: number; unitCents: number; weightG: number; hsCode: string; origin: string; part: string }
export type ExportReason = 'sale' | 'gift' | 'sample';
export interface Customs { currency: string; lines: CustomsLine[]; reason: ExportReason; /** Who pays duties and import taxes: the buyer (DAP) or the shop (DDP). */ dutiesBy: 'buyer' | 'shop'; /** What the buyer paid for shipping, in the same currency. */ postageCents: number }
export interface LabelRequest {
  service: string; parcel: ParcelSize; to: LabelTo; valueCents: number; description: string; labelId: number; reference: string;
  /** Present when the parcel crosses a customs border (customs.ts). */
  customs?: Customs | null;
}
/** `customs`: a declaration such as the CN23. */
export interface LabelDoc { kind: 'label' | 'invoice' | 'customs'; mime: string; bytes: Uint8Array }
export interface LabelResult {
  ref: string; /** '' while the carrier hasn't given it yet. */ tracking: string; costCents: number | null;
  /** Of `costCents`, from a carrier without a currency of its own. */
  currency?: string;
  /** Files the carrier gives only now. */
  files?: LabelDoc[];
  /** Something the carrier remarked about a label it made, for staff. */
  note?: string;
}
/** A price from a carrier that answers in a currency of its choice. */
export interface Price { cents: number; currency: string }

export interface CarrierCtx { env: Env; settings: CarrierSettings; fetchImpl: typeof fetch; /** Use the carrier's test environment. */ test?: boolean; timeoutMs?: number; /** Pause between two status checks (tests: 0). */ pollMs?: number }

export interface CarrierService { id: string; label: string; to: 'address' | 'branch' | 'locker'; /** Which kind of rate can use its price. */ rateKind: RateKind }

export interface CarrierApi {
  /** Same id as in store.config.ts `carriers`, so tracking works as for a number typed by hand. */
  id: string;
  name: string;
  /** Both ends of a parcel are in this country, and its prices are in this currency. '' for a worldwide carrier: from the shop's sender address to any country, in the currency its answer names. */
  country: string;
  currency: string;
  services: readonly CarrierService[];
  priceNeedsCity: boolean;
  /** What still has to be set up, or null when it can be used. */
  missing(ctx: Pick<CarrierCtx, 'env' | 'settings'>): string | null;
  /** The shop switched this carrier to its test environment. */
  testMode?(settings: CarrierSettings): boolean;
  /** What a price depends on in the settings, besides the parcel: part of the kept price's key. */
  priceKey?(settings: CarrierSettings): unknown[];
  /** A number is in the carrier's own `currency`. */
  quote?(ctx: CarrierCtx, q: QuoteRequest): Promise<number | Price>;
  createLabel?(ctx: CarrierCtx, r: LabelRequest): Promise<LabelResult>;
  /** Reads a label again, for carriers that give the tracking number later. */
  checkLabel?(ctx: CarrierCtx, ref: string): Promise<LabelResult>;
  /** Looks for a label whose answer was lost. `number`: typed by staff, when the carrier has no reference to search by. */
  findLabel?(ctx: CarrierCtx, q: { reference: string; since: number; number: string }): Promise<LabelResult | null>;
  /** True when `findLabel` needs the number staff read in the carrier's own account. */
  findNeedsNumber?: boolean;
  /** Works without the recipient's phone number. */
  phoneOptional?: boolean;
  /** The buyer has to agree before their email address is passed on, so it isn't filled in. */
  askEmail?: boolean;
  /** The shop writes the commercial invoice itself (invoicePdf.ts). */
  ownInvoice?: boolean;
  /** The label as a PDF, as often as it is asked for. */
  getLabelFile?(ctx: CarrierCtx, ref: string): Promise<Uint8Array>;
  /** True when the carrier gives the file only in the answer that made the label, so the shop keeps it (files.ts). */
  fileOnce?: boolean;
  /** True when duties can only be billed to the shop. */
  dutiesByShopOnly?: boolean;
  /** Left out when the carrier has no way to cancel a label; `noCancel` then says what to do. */
  cancelLabel?(ctx: CarrierCtx, ref: string): Promise<void>;
  noCancel?: string;
}

/** The carrier said no, or was never asked: nothing was made or changed. The message is safe to show to staff. */
export class CarrierRefused extends Error {}
/** No clear answer: a timeout, a dropped connection, an error page. The request may have gone through. */
export class CarrierUnsure extends Error {}

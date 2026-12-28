// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Products that go on sale by themselves (products.publish_at, migrations/0080). Reading: core/catalog.ts rowToProduct. */
import type { Product, ProductStatus } from './catalog.ts';

/** SQL: the row of `alias` is on sale: active, or a draft whose go-live time has come (migrations/0080). */
export const onSaleSql = (alias: string) => `(${alias}.status = 'active' OR (${alias}.status = 'draft' AND ${alias}.publish_at <= CAST(unixepoch('subsec') * 1000 AS INTEGER)))`;
/** The furthest ahead a product can be scheduled. */
export const MAX_SCHEDULE_MS = 5 * 366 * 86400_000;
/** Why `at` can't be a go-live time, or null when it can. */
export const scheduleError = (at: number, now = Date.now()): string | null =>
  at <= now ? 'The go-live time must be in the future.' : at > now + MAX_SCHEDULE_MS ? 'The go-live time can be at most five years ahead.' : null;
/**
 * What publish_at becomes when a status is written. Only a draft waits for a date: any other status drops it, and so
 * does putting a product back to draft (its old date must not bring it on sale again).
 */
export const publishAtFor = (status: ProductStatus, given: number | null | undefined, old?: Pick<Product, 'status' | 'publishAt'> | null): number | null =>
  status !== 'draft' ? null : given !== undefined ? given : old?.status === 'draft' ? old.publishAt ?? null : null;

/** Scheduled products made active in one run of the every-minute job; the rest follow a minute later and are on sale meanwhile. */
export const MAX_DUE_PER_RUN = 200;

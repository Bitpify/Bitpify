// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Abuse limits for order requests. store.config.ts gives the defaults; the owner changes them in
 * Admin → Settings → Order limits, and loadSettings (lib/settings.ts) applies the saved values here at
 * the start of every request, so readers always use LIMITS.x at call time, never a copy.
 */
import config from 'bitpify-store-config';

export const LIMITS = {
  maxPerPiece: config.limits.maxPerPiece,
  maxOpenOrdersPerEmail: config.limits.maxOpenOrdersPerEmail,
  maxOrdersPerIpPerHour: config.limits.maxOrdersPerIpPerHour ?? 10,
};

/** Accepted ranges, shared by the form and by loadSettings (a hand-edited row cannot switch a limit off). */
export const LIMIT_RANGES = {
  maxPerPiece: [1, 100],
  maxOpenOrdersPerEmail: [1, 50],
  maxOrdersPerIpPerHour: [1, 1000],
} as const;

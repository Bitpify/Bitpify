// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Stats figures (render.tsx, Count up when shown). */

/** A figure that starts with a number can count up: "30 days" → 30, " days". Returns null for anything else. */
export const countParts = (v: string): { pre: string; num: string; post: string } | null => {
  const m = /^(\D{0,3})(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,3})?(.*)$/s.exec(String(v ?? '').trim());
  if (!m) return null;
  const num = m[2] + (m[3] ?? '');
  return Number(num.replace(/,/g, '')) > 0 ? { pre: m[1], num, post: m[4] } : null;
};

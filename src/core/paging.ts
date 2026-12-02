// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Products per page on the shop and collection pages. */
export const SHOP_PAGE_SIZE = 24;

export type Paged<T> = { items: T[]; page: number; pages: number; total: number };

/** `raw` is the ?page= text. A bad, missing or too-large page falls back to the nearest real one. */
export function paginate<T>(all: T[], raw: unknown, size = SHOP_PAGE_SIZE): Paged<T> {
  const total = all.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const n = Math.floor(Number(raw));
  const page = Number.isFinite(n) && n >= 1 ? Math.min(n, pages) : 1;
  return { items: all.slice((page - 1) * size, page * size), page, pages, total };
}

/** Page numbers to show: first, last, and two either side of the current one; `null` is a gap ("…"). */
export function pageWindow(page: number, pages: number): (number | null)[] {
  const want = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pages));
  const out: (number | null)[] = [];
  let prev = 0;
  for (const p of [...want].sort((a, b) => a - b)) {
    if (p - prev > 1) out.push(null);
    out.push(p);
    prev = p;
  }
  return out;
}

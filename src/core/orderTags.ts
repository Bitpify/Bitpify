// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Staff tags on orders: normalising what staff type, and the limits. Pure. */
export const MAX_TAG_LEN = 30;
export const MAX_TAGS_PER_ORDER = 20;
export const MAX_TAGS_PER_ACTION = 10;

/** "Gift, WHOLESALE  \n call back" → ["gift", "wholesale", "call back"]. Letters, digits, space, - _ : . only. */
export function parseOrderTags(input: unknown): string[] {
  if (typeof input !== 'string') return [];
  const out: string[] = [];
  for (const part of input.split(/[,\n]/)) {
    const t = part.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N} _:.-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LEN).trim();
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= MAX_TAGS_PER_ACTION) break;
  }
  return out;
}

export const splitTagList = (v: string | null | undefined): string[] => (v ? v.split(',').filter(Boolean) : []);

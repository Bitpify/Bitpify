// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Product field parsers shared by the product form and the CSV import. */

/** "Label: value" per line → specs; at most 20 lines. null when a line is malformed. */
export function parseSpecs(text: string): { label: string; value: string }[] | null {
  const out: { label: string; value: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const i = line.indexOf(':');
    if (i < 1) return null;
    const label = line.slice(0, i).trim().slice(0, 40);
    const value = line.slice(i + 1).trim().slice(0, 120);
    if (!label || !value) return null;
    out.push({ label, value });
  }
  return out.length <= 20 ? out : null;
}

/** "Silver, 1 oz , silver" → ["silver", "1 oz"]: lowercase, de-duplicated, at most 30. */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(',')) {
    const t = raw.replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40);
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, 30);
}

/** A new variant id: 8 lowercase hex characters. */
export const newVariantId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');

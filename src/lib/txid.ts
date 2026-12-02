// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** On-chain transaction ids of an order (Wave 1.4). Nothing here talks to a third party. */

const TXID = /^[0-9a-f]{64}$/i;

/** The transaction ids in BTCPay's payment-methods answer. Only on-chain methods count, so a Lightning payment hash is never taken for one. Defensive: any other shape gives []. */
export function parseTxids(body: unknown): string[] {
  if (!Array.isArray(body)) return [];
  const out: string[] = [];
  for (const m of body) {
    if (!m || typeof m !== 'object') continue;
    const method = String((m as Record<string, unknown>).paymentMethodId ?? (m as Record<string, unknown>).paymentMethod ?? '');
    if (!/chain/i.test(method)) continue;
    const payments = (m as Record<string, unknown>).payments;
    if (!Array.isArray(payments)) continue;
    for (const p of payments) {
      if (!p || typeof p !== 'object') continue;
      const status = String((p as Record<string, unknown>).status ?? '');
      if (/^invalid$/i.test(status)) continue;
      // BTCPay writes an on-chain payment id as "<txid>-<output index>".
      const txid = String((p as Record<string, unknown>).id ?? '').split('-')[0].toLowerCase();
      if (TXID.test(txid) && !out.includes(txid)) out.push(txid);
    }
  }
  return out;
}

/** Stored form (comma-separated) back to a list. */
export function txidList(stored: string | null | undefined): string[] {
  return (stored ?? '').split(',').map((t) => t.trim().toLowerCase()).filter((t) => TXID.test(t));
}

/** The owner's explorer link template: https only, and it must contain {txid}. Anything else is not a template. */
export function parseExplorerTemplate(v: unknown): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t || t.length > 300 || !t.includes('{txid}')) return '';
  try {
    const u = new URL(t.replace('{txid}', '0'.repeat(64)));
    return u.protocol === 'https:' ? t : '';
  } catch { return ''; }
}

/** Link for one transaction id, or '' when no explorer is set. */
export function explorerUrl(template: string | null | undefined, txid: string): string {
  const t = parseExplorerTemplate(template);
  return t && TXID.test(txid) ? t.replaceAll('{txid}', txid.toLowerCase()) : '';
}

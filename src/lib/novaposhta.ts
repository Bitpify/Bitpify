// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Env } from '../types';

export interface NpStatus {
  number: string;
  status: string;      // human-readable status text from the carrier API
  code: string;        // StatusCode
  scheduled?: string;  // ScheduledDeliveryDate
  received?: string;   // RecipientDateTime
  city?: string;
  warehouse?: string;
}

// Status codes for this carrier: 9, 10, 11 = parcel received by the recipient.
// 102/103/108 = refused / return. Everything else is shown as-is.
export const NP_DELIVERED = new Set(['9', '10', '11']);
export const NP_RETURNED = new Set(['102', '103', '108']);

export const NP_ENDPOINT = 'https://api.novaposhta.ua/v2.0/json/';

/** Batch lookup (the carrier accepts up to 100 documents per call). */
export async function npTrack(env: Env, docs: { number: string; phone?: string }[], endpoint = NP_ENDPOINT): Promise<NpStatus[]> {
  if (!docs.length) return [];
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      apiKey: env.NP_API_KEY || '',
      modelName: 'TrackingDocument',
      calledMethod: 'getStatusDocuments',
      methodProperties: {
        Documents: docs.slice(0, 100).map((d) => ({
          DocumentNumber: d.number,
          // A recipient/sender phone unlocks the full status details.
          Phone: (d.phone || '').replace(/\D/g, ''),
        })),
      },
    }),
  });
  if (!r.ok) throw new Error(`parcel tracking ${r.status}`);
  const j = (await r.json()) as { success: boolean; data: any[]; errors?: string[] };
  if (!j.success) throw new Error(`parcel tracking: ${(j.errors || []).join('; ')}`);
  return (j.data || []).map((d) => ({
    number: String(d.Number || ''),
    status: String(d.Status || ''),
    code: String(d.StatusCode || ''),
    scheduled: d.ScheduledDeliveryDate || undefined,
    received: d.RecipientDateTime || undefined,
    city: d.CityRecipient || undefined,
    warehouse: d.WarehouseRecipient || undefined,
  }));
}

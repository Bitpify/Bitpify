// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { t } from '../i18n/index.ts';
import { statusText, type PauseReason, type SubStatus } from '../core/subscriptions';

const TONE: Record<SubStatus, string> = { pending: 'b-info', active: 'b-ok', paused: 'b-warn', cancelled: '' };

/** Status badge for a subscription, same wording for shoppers and staff. */
export const SubBadge = (p: { status: SubStatus; reason: PauseReason }) => (
  <span class={`badge ${TONE[p.status]}`}>{t(statusText(p.status, p.reason))}</span>
);

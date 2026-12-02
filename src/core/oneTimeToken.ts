// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * One-time tokens in `cms_tokens` (password reset, email confirm, passkey
 * challenges, the admin passkey step). Spending one is a single conditional
 * UPDATE, so two concurrent requests cannot both take the same token.
 */
import { sha256Hex } from "./receipt.ts";

type D1Database = import("@cloudflare/workers-types").D1Database;

/** Consumes a token atomically; returns its subject, or null if it was already used, expired, or unknown. */
export async function consumeToken(db: D1Database, kind: string, token: string, at = Date.now()): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const res = await db
    .prepare(
      `UPDATE cms_tokens SET used_at = ?1
       WHERE token_hash = ?2 AND kind = ?3 AND used_at IS NULL AND expires_at > ?1
       RETURNING subject`,
    )
    .bind(at, await sha256Hex(token), kind)
    .all<{ subject: string }>();
  // changes, not merely a returned row: a losing racer updates nothing.
  if (res.meta.changes !== 1) return null;
  return res.results[0]?.subject ?? null;
}

/**
 * Pending admin passkey sign-in (`admin_2fa`). True only for the request that
 * consumed this token for `adminId`. The caller must not start a session otherwise.
 */
export async function takeAdmin2fa(db: D1Database, token: string, adminId: string): Promise<boolean> {
  return (await consumeToken(db, "admin_2fa", token)) === adminId;
}

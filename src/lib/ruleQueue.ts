// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Something happened to an order: queued for each rule about it (lib/rules.ts runs them). Never throws: a rule must not break an order. */
export async function queueRules(db: D1Database, event: string, orderId: string): Promise<void> {
  try {
    await db.prepare('INSERT OR IGNORE INTO rule_events (rule_id, ref, at) SELECT id, ?2, ?3 FROM auto_rules WHERE enabled = 1 AND event = ?1').bind(event, orderId, Date.now()).run();
  } catch (e) {
    console.error('rules', event, e instanceof Error ? e.name : 'Error');
  }
}

-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Payment issues (Orders → Payment issues): why an order's payment needs a person,
-- in a form the admin can list and act on. flag/flag_note stay as they are.
ALTER TABLE cms_order_meta ADD COLUMN issue TEXT NOT NULL DEFAULT ''
  CHECK (issue IN ('', 'underpaid', 'overpaid', 'late', 'double', 'unknown_invoice', 'invalid', 'old_connection'));
-- The BTCPay invoice the issue is about, when it is not the order's current one (late, double, unknown).
ALTER TABLE cms_order_meta ADD COLUMN issue_invoice TEXT NOT NULL DEFAULT '';
ALTER TABLE cms_order_meta ADD COLUMN issue_at INTEGER;
ALTER TABLE cms_order_meta ADD COLUMN issue_resolved_at INTEGER;
ALTER TABLE cms_order_meta ADD COLUMN issue_resolution TEXT NOT NULL DEFAULT '';
-- Claim link of a refund made from the issue (BTCPay works out the amount, so it is not in order_refunds).
ALTER TABLE cms_order_meta ADD COLUMN issue_payout_link TEXT NOT NULL DEFAULT '';
CREATE INDEX cms_order_meta_issue ON cms_order_meta(issue, issue_resolved_at);

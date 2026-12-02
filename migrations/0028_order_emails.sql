-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- One-time buyer emails sent by the every-minute job: the order-received note for orders still waiting for an invoice,
-- and the reminder for an invoice that is still unpaid. NULL = not sent yet.
ALTER TABLE cms_order_meta ADD COLUMN received_email_at INTEGER;
ALTER TABLE cms_order_meta ADD COLUMN reminder_sent_at INTEGER;

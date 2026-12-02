-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- Webhooks: an endpoint can opt in to receive the buyer's email with order events (off by default).
-- Only the flag is stored. The email is read from the sealed order when the event is sent and is
-- never written to webhook_deliveries, so the stored copy of a delivery still holds no buyer data.
ALTER TABLE webhook_endpoints ADD COLUMN include_buyer INTEGER NOT NULL DEFAULT 0 CHECK (include_buyer IN (0, 1));

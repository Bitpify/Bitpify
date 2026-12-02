-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- A staff member added by the owner signs in with a temporary password and must choose their own first.
ALTER TABLE cms_admins ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;

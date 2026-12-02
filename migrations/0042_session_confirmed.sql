-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- When the person last confirmed their password in this admin session (0042).
-- For 10 minutes after that, settings that ask for the password accept an empty
-- field (like GitHub's sudo mode), so a run of security changes does not ask
-- again and again. Changing the password always asks for the current one.
ALTER TABLE cms_sessions ADD COLUMN confirmed_at INTEGER;

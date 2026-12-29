-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- The directory of apps and themes (core/directory.ts, docs/directory.md) is read from its own address; nothing of it is stored but this. Adds only.
-- Why an app the shop uses was taken out of the directory; '' when it was not.
ALTER TABLE apps ADD COLUMN withdrawn TEXT NOT NULL DEFAULT '';
-- Where a theme came from when it was not a file from this computer: 'directory <host>', or the host of a link.
ALTER TABLE theme_library ADD COLUMN origin TEXT NOT NULL DEFAULT '';

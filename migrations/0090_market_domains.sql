-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- An address of its own for a market, such as shop.example.fr, and the language it opens in. Additive.
-- domain: a host name, lower case, that the shop's Worker also answers. lang: '' is the shop's default language.
ALTER TABLE markets ADD COLUMN domain TEXT CHECK (domain IS NULL OR length(domain) BETWEEN 4 AND 253);
ALTER TABLE markets ADD COLUMN lang TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX markets_domain ON markets (domain) WHERE domain IS NOT NULL;

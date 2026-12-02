-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

-- The databases BTCPay Server and NBXplorer are configured to use
-- (regtest names, as in a generated btcpayserver-docker deployment).
-- Runs once, when the postgres data volume is first initialised.
CREATE DATABASE nbxplorerregtest;
CREATE DATABASE btcpayserverregtest;

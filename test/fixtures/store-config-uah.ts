// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// The example store, selling in UAH: for tests of what depends on the shop's currency.
import config from "../../store.config.ts";

export default { ...config, currency: "UAH" };

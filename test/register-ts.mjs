// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Node's type stripper does not add .ts to extensionless imports. src/lib uses
// those (Wrangler resolves them); this hook does the same for unit tests.
import { register } from 'node:module';

register('./resolve-ts.mjs', import.meta.url);

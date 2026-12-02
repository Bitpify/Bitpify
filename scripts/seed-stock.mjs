#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Prints SQL that creates a qty-0 stock row for every product in store.config.ts.
//   node --experimental-strip-types scripts/seed-stock.mjs > /tmp/seed.sql
//   npx wrangler d1 execute <db> --remote --file /tmp/seed.sql
// The admin Stock page does the same on first load; this is for scripted setups.
const { default: config } = await import('../store.config.ts');
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
for (const p of config.catalog) console.log(`INSERT OR IGNORE INTO stock (slug, qty) VALUES (${q(p.slug)}, 0);`);

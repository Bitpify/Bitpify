#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Generates the keys for customer-data encryption (see SECURITY.md).
// Run it on YOUR machine, never on a server or in a chat:
//
//   node scripts/gen-pii-keys.mjs
//
// It prints three values. Nothing is written to disk or sent anywhere.
//   1. PII_SEAL_PUBLIC_KEY   – public. A plain variable in wrangler.toml, and on
//                              your storefront if it seals orders itself.
//   2. PII_SEAL_PRIVATE_KEY  – SECRET. Only on the Bitpify Worker (wrangler
//                              secret), plus two offline backups (password
//                              manager + paper/USB). Lose it and every stored
//                              address is unreadable.
//   3. PII_INDEX_KEY         – SECRET. On the Bitpify Worker, and on the
//                              storefront if it seals orders, plus the same backups.
import { webcrypto as crypto } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
const kid = Buffer.from(await crypto.subtle.digest('SHA-256', pub)).toString('hex').slice(0, 8);
const index = b64url(crypto.getRandomValues(new Uint8Array(32)));

console.log(`
Key id: ${kid}

1) PII_SEAL_PUBLIC_KEY  (public)
${b64url(pub)}

2) PII_SEAL_PRIVATE_KEY  (SECRET: Worker secret + password manager + offline copy)
${JSON.stringify({ kty: 'OKP', crv: 'X25519', x: jwk.x, d: jwk.d })}

3) PII_INDEX_KEY  (SECRET: Worker secret (+ storefront secret) + password manager + offline copy)
${index}
`);

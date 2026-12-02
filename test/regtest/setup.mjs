// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Headless onboarding for the regtest BTCPay: register the first user (a
// fresh server makes the first registered user the administrator), create a
// store and an on-chain wallet, an API key with exactly the permissions
// Bitpify's checkout needs, a store webhook signed with the secret the Worker
// verifies, and 101 mined blocks so the store wallet is funded.
//
// Authentication: BTCPay's Greenfield API accepts HTTP Basic auth for
// accounts less than five minutes old — "give new accounts time to create
// API keys" — so this script bootstraps a fresh server with the admin's email
// and password alone. Re-running against an already-onboarded server cannot
// Basic-auth; bring the stack down (`docker compose ... down -v`) and up
// again, or point REGTEST at your own store values by hand.
//
// Prints the values for .dev.vars and writes them to .dev.vars.regtest next
// to the repo root. Run after `docker compose up -d`, once BTCPay answers on
// :8080 (its first boot takes a minute or two; the stack restarts itself
// until NBXplorer and postgres are ready).
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';

const B = (process.env.BTCPAY_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const RPC = {
  url: process.env.BITCOIN_RPC_URL ?? 'http://127.0.0.1:43782',
  user: process.env.BITCOIN_RPC_USER ?? 'regtest',
  password: process.env.BITCOIN_RPC_PASSWORD ?? 'regtest',
};
const ADMIN = { email: 'admin@regtest.local', password: 'regtest-admin-password-1' };
// How BTCPay reaches the Worker on the host. The btcpayserver image maps
// host.docker.internal to its network gateway — the host, both on GitHub's
// ubuntu runners and on Docker Desktop.
const WORKER_URL = (process.env.WORKER_URL_FOR_BTCPAY ?? 'http://host.docker.internal:8787').replace(/\/$/, '');

const j = async (path, { method = 'GET', headers = {}, body } = {}) => {
  const res = await fetch(B + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return parsed;
};
const basic = { authorization: 'Basic ' + Buffer.from(`${ADMIN.email}:${ADMIN.password}`).toString('base64') };

// JSON-RPC to the regtest bitcoind (the compose file publishes :43782).
const rpc = async (method, params = [], wallet = '') => {
  const res = await fetch(`${RPC.url}${wallet ? '/wallet/' + wallet : ''}`, {
    method: 'POST',
    headers: {
      authorization: 'Basic ' + Buffer.from(`${RPC.user}:${RPC.password}`).toString('base64'),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'regtest-setup', method, params }),
  });
  const parsed = await res.json().catch(() => null);
  if (!parsed || parsed.error) throw new Error(`rpc ${method}: ${JSON.stringify(parsed?.error ?? parsed)}`);
  return parsed.result;
};

// 1. The first registered user on a fresh server becomes the admin (the
//    controller honors isAdministrator when no admin exists yet), and
//    registrations are then disabled. On an already-onboarded server this
//    answers 400/401 — continue and sign in below either way.
await j('/api/v1/users', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: { email: ADMIN.email, password: ADMIN.password, name: 'Regtest Admin', isAdministrator: true, sendInvitationEmail: false },
}).catch((e) => {
  if (!/-> 40[01349]:/.test(String(e.message))) throw e; // already onboarded: sign in instead
});

// 2. A store, priced in EUR like the test shop.
const store = await j('/api/v1/stores', {
  method: 'POST', headers: basic, body: { name: 'Bitpify regtest', defaultCurrency: 'EUR' },
});
const storeId = store.id;

// 3. An on-chain wallet: one call generates the seed, imports the account and
//    enables the BTC payment method. savePrivateKeys false — the seed in the
//    response is disposable regtest money, not saved anywhere.
//    A 503 "not-available" here just means BTCPay has not registered its
//    on-chain services yet (NBXplorer finishing its startup sync): wait, retry.
const withChainServices = async (fn, label) => {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= 100 || !/-> 503: \{"code":"not-available"/.test(String(e.message))) throw e;
      if (i % 6 === 0) console.log(`${label}: BTCPay's BTC-CHAIN services not up yet, waiting…`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
};
const wallet = await withChainServices(
  () => j(`/api/v1/stores/${storeId}/payment-methods/BTC/wallet/generate`, {
    method: 'POST',
    headers: basic,
    body: { label: 'Bitpify regtest', accountNumber: 0, wordList: 'English', wordCount: 12, scriptPubKeyType: 'Segwit', savePrivateKeys: false },
  }),
  'wallet setup',
);

// 4. Fund: 101 blocks to the wallet's next address, so NBXplorer's tracking
//    is proven before the suite starts paying invoices.
const addr = await withChainServices(
  () => j(`/api/v1/stores/${storeId}/payment-methods/BTC/wallet/address`, { headers: basic }),
  'wallet address',
);
await rpc('generatetoaddress', [101, addr.address]);

// 5. The suite's buyer wallet, pre-funded here so its first payment is not
//    stuck behind NBXplorer indexing a fresh 101-block batch mined seconds
//    before it (test/run.mjs's buyer() only mines when it finds no funds).
try { await rpc('createwallet', ['buyer']); } catch { /* already exists on a reused stack */ }
const buyerAddress = await rpc('getnewaddress', [], 'buyer');
await rpc('generatetoaddress', [101, buyerAddress]);
// 6. API key with what Bitpify's checkout and staff actions ask BTCPay for,
//    plus what the e2e suite itself drives: canmanageinvoicestatus is the
//    permission voiding a replaced invoice (and marking one settled by hand)
//    needs on current BTCPay — canmodifyinvoices would allow neither — and
//    canmodifywebhooks lets the suite pause the webhook for the
//    missed-delivery step. A production shop hands out only the first two.
const key = await j('/api/v1/api-keys', {
  method: 'POST',
  headers: basic,
  body: {
    label: 'bitpify-regtest',
    permissions: [
      'btcpay.store.cancreateinvoice',
      'btcpay.store.canviewinvoices',
      'btcpay.store.canmanageinvoicestatus',
      'btcpay.store.webhooks.canmodifywebhooks',
    ],
  },
});

// 7. A store webhook delivering every event to the Worker's endpoint, signed
//    with a secret the same shape as production's. BTCPay signs deliveries
//    with HMAC-SHA256(secret, body) — exactly what src/lib/btcpay.ts verifies.
const webhookSecret = crypto.randomBytes(24).toString('hex');
const webhook = await j(`/api/v1/stores/${storeId}/webhooks`, {
  method: 'POST',
  headers: basic,
  body: {
    url: `${WORKER_URL}/api/cms/btcpay/webhook`,
    enabled: true,
    automaticRedelivery: true,
    authorizedEvents: { everything: true },
    secret: webhookSecret,
  },
});

// No BTCPAY_PAYMENT_METHODS: the store has exactly one enabled payment method
// (on-chain BTC), so every invoice is BTC-only without pinning a list.
const vars = `# Written by test/regtest/setup.mjs — regtest only, never production.
BTCPAY_URL=${B}
BTCPAY_STORE_ID=${storeId}
BTCPAY_API_KEY=${key.apiKey}
BTCPAY_WEBHOOK_SECRET=${webhookSecret}
# Read by the e2e suite only (its "missed webhook" step pauses this webhook).
WEBHOOK_ID=${webhook.id}
`;
writeFileSync('.dev.vars.regtest', vars);
console.log(vars);
console.log(`Store wallet funded with 101 blocks (seed not saved; disposable).`);
console.log(`Webhook ${webhook.id} -> ${WORKER_URL}/api/cms/btcpay/webhook`);
console.log('Copy the values into .dev.vars (replace the mock BTCPAY_* lines), keep DEV=1,');
console.log('then: BIND_IP=0.0.0.0 ./test/reset.sh && REGTEST=1 node test/run.mjs');

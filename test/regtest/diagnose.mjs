// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Failure diagnostics for the regtest e2e: what does BTCPay Server itself think
// happened? Reads the values the workflow wrote into .dev.vars and prints the
// newest invoices (did the payment ever register?) and the store webhook's
// delivery history (did BTCPay try to call us, and what did it get back?).
import fs from 'node:fs';

const vars = fs.readFileSync('.dev.vars', 'utf8');
const v = (name) => (vars.match(new RegExp(`^${name}=(.*)$`, 'm')) || [])[1]?.trim();
const B = v('BTCPAY_URL');
const auth = { authorization: `token ${v('BTCPAY_API_KEY')}`, 'content-type': 'application/json' };
const store = v('BTCPAY_STORE_ID');
const wid = v('WEBHOOK_ID');
const get = async (path) => {
  const res = await fetch(`${B}${path}`, { headers: auth });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const list = await get(`/api/v1/stores/${store}/invoices`);
const rows = Array.isArray(list.body) ? list.body : [];
console.log(`--- invoices (${rows.length}, newest first)`);
for (const i of rows.slice(0, 8)) {
  console.log(`${i.id} ${i.status}/${i.additionalStatus} ${i.amount} ${i.currency} order=${i.metadata?.orderId ?? ''} paid=${i.paidAmount}`);
}
if (wid) {
  const deliveries = await get(`/api/v1/webhooks/${wid}/deliveries`);
  const ds = Array.isArray(deliveries.body) ? deliveries.body : [];
  console.log(`--- webhook ${wid} deliveries (${ds.length})`);
  for (const d of ds.slice(0, 20)) {
    console.log(`${d.id} ${d.status} http=${d.httpCode} ${(d.errorMessage || '').slice(0, 120)}`);
  }
} else {
  console.log('--- no WEBHOOK_ID in .dev.vars; cannot list deliveries');
}

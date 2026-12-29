// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What an AI assistant does with a Bitpify shop, step by step and without the AI: find a product, prepare a checkout,
 * and give the buyer the link (docs/ucp.md). For trying it out against a shop on this computer:
 *
 *   npm run demo                       (a shop with products; turn on both ticks under Preferences → AI shopping agents)
 *   node examples/assistant/assistant.mjs "silver"
 *
 * SHOP is the shop, http://localhost:8787 unless you say otherwise. A real shop has to be able to read this program's
 * profile, so for one of those PROFILE must be the public https address you put it at.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const VERSION = '2026-08-25';
const NAMES = ['catalog.search', 'catalog.lookup', 'cart', 'checkout', 'discount', 'fulfillment'];
/** What this assistant understands. The shop reads it to know what to answer with. */
export const profile = { ucp: { version: VERSION, services: {}, capabilities: Object.fromEntries(NAMES.map((n) => [`dev.ucp.shopping.${n}`, [{ version: VERSION }]])), payment_handlers: {} } };

export async function shopFor(shop, words, buyer, address, profileUrl) {
  const found = await (await fetch(`${shop}/.well-known/ucp`)).json(), endpoint = found.ucp.services['dev.ucp.shopping'][0].endpoint;
  if (!found.ucp.capabilities['dev.ucp.shopping.checkout']) throw new Error('This shop does not let assistants prepare orders.');
  const call = async (method, path, body) => {
    const r = await fetch(endpoint + path, { method, headers: { 'content-type': 'application/json', 'ucp-agent': `profile="${profileUrl}"`, 'request-id': randomUUID(), ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const x = await r.json();
    // A refusal says why. Everything else, a missing address for example, comes back in `messages` of the checkout.
    if (x.ucp?.status === 'error') throw new Error(x.messages.map((m) => m.content).join(' '));
    return x;
  };
  const { products } = await call('POST', '/catalog/search', { query: words, context: { address_country: address.address_country } });
  const variant = products.flatMap((p) => p.variants).find((v) => v.availability.available);
  if (!variant) throw new Error(`Nothing found for "${words}".`);
  const checkout = await call('POST', '/checkout-sessions', { line_items: [{ item: { id: variant.id }, quantity: 1 }], buyer, fulfillment: { methods: [{ type: 'shipping', destinations: [address] }] } });
  return { checkout, again: () => call('GET', `/checkout-sessions/${checkout.id}`) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const shop = (process.env.SHOP ?? 'http://localhost:8787').replace(/\/$/, ''), port = Number(process.env.PORT ?? 8799);
  const server = http.createServer((_, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(profile)); });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  try {
    const { checkout } = await shopFor(shop, process.argv.slice(2).join(' ') || 'silver', { first_name: 'Ann', last_name: 'Example', email: 'ann@example.com', phone_number: '+4930123456' },
      { street_address: 'Example Street 1', address_locality: 'Berlin', postal_code: '10115', address_country: 'DE' }, process.env.PROFILE ?? `http://127.0.0.1:${port}/`);
    const money = (n) => new Intl.NumberFormat('en', { style: 'currency', currency: checkout.currency }).format(n / 100);
    for (const l of checkout.line_items) console.log(`${l.quantity} x ${l.item.title}`);
    for (const t of checkout.totals) console.log(`  ${t.display_text ?? t.type}: ${money(t.amount)}`);
    for (const m of checkout.messages ?? []) console.log(`- ${m.content}`);
    console.log(`\nFor the buyer: ${checkout.continue_url}`);
  } catch (e) { console.error(e.message); process.exitCode = 1; } finally { server.close(); }
}

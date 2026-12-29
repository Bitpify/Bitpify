// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * A small Bitpify app (docs/apps.md): it counts a shop's paid orders per country and tags large ones "big". One file, no packages.
 * It answers `fetch(request)`, so it runs as a Cloudflare Worker, in Deno or Bun, or in Node behind a few lines (server.mjs).
 * `store` keeps what the shops gave it: here a Map, which forgets everything on a restart. Use a database, and keep tokens encrypted.
 */
const enc = new TextEncoder();
const hmac = async (secret, text) => {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
};
/** Compares without giving away where two texts differ. */
const same = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0); return d === 0; };
const read = (body) => { try { const m = JSON.parse(body); return m && typeof m === 'object' ? m : null; } catch { return null; } };
/** An address on the public web. A message to /connect names the shop, and anyone can send one: never let it point at your own network. */
export const isPublic = (address) => {
  try { const u = new URL(address); return u.protocol === 'https:' && !u.port && !u.username && /^(?!\d+(\.\d+)*$)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(u.hostname) && !/\.(local|localhost|internal|lan|home|corp|arpa)$/.test(u.hostname); } catch { return false; }
};
const fresh = (t) => Math.abs(Date.now() / 1000 - Number(t)) < 300;

/** Did this shop send this body? The header is `t=<seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export async function signed(secret, header, body) {
  const { t, v1 } = Object.fromEntries((header ?? '').split(',').map((x) => x.split('=')));
  return !!t && !!v1 && fresh(t) && same(v1, await hmac(secret, `${t}.${body}`));
}
/** Did this shop send this person? Checks the address the shop opens the app with. */
export async function opened(secret, q) {
  const text = ['open', q.get('t'), q.get('shop'), q.get('installation'), q.get('place') ?? '', q.get('ref') ?? ''].join('\n');
  return fresh(q.get('t')) && same(q.get('sig') ?? '', await hmac(secret, text));
}

const html = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const page = (body) => new Response(`<!doctype html><meta charset="utf-8"><title>Order counter</title>${body}`, { headers: { 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer' } });

export function createApp({ base, store = new Map(), fetchImpl = fetch }) {
  const manifest = {
    format: 'bitpify-app', version: 1, id: 'order-counter', name: 'Order counter', about: 'Counts your paid orders per country, and tags the large ones.',
    developer: { name: 'Example Apps', website: 'https://example.com/', support: 'help@example.com', privacy: 'https://example.com/privacy' },
    scopes: ['orders:read', 'orders:write'], why: { 'orders:write': 'To tag an order above 500 as “big”.' },
    events: ['order.paid'],
    connect_url: `${base}/connect`, webhook_url: `${base}/events`, open_url: `${base}/`, links: [{ place: 'order', label: 'See the count', url: `${base}/` }],
  };
  /** Calls the shop's admin API with the token it gave us. */
  const api = (shop, path, init = {}) => fetchImpl(`${shop.api}${path}`, { ...init, redirect: 'manual', headers: { authorization: `Bearer ${shop.token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });

  return async function handle(request) {
    const url = new URL(request.url), at = `${request.method} ${url.pathname}`;
    if (at === 'GET /bitpify-app.json') return Response.json(manifest);

    // The shop connects us, gives us a new token, or says goodbye.
    if (at === 'POST /connect') {
      const body = await request.text(), m = read(body);
      if (!m) return new Response('not a message', { status: 400 });
      const known = store.get(m.installation);
      if (m.type === 'app.connected') {
        // Anyone can send this, for a shop that they run. A token that the named address accepts shows that it comes from there, and no more:
        // take only public addresses, limit how many shops you take, or keep a list of the shops you serve.
        const local = base.startsWith('http://127.0.0.1'); // on your own computer, with a shop that runs there too
        if (!local && (typeof m.shop !== 'string' || !isPublic(m.shop))) return new Response('not a shop we can reach', { status: 400 });
        const shop = { ...known, shop: m.shop, api: m.api, token: m.token, secret: m.secret, countries: known?.countries ?? {}, done: known?.done ?? new Set() };
        if (typeof m.api !== 'string' || !m.api.startsWith(`${m.shop}/`) || (known && known.shop !== m.shop) || (await api(shop, '')).status !== 200) return new Response('not a shop we can reach', { status: 400 });
        store.set(m.installation, shop);
        return new Response(null, { status: 204 });
      }
      if (!known || !(await signed(known.secret, request.headers.get('bitpify-signature'), body))) return new Response('bad signature', { status: 401 });
      if (m.type === 'app.renewed') store.set(m.installation, { ...known, token: m.token });
      if (m.type === 'app.removed') store.delete(m.installation); // and everything we kept about this shop
      return new Response(null, { status: 204 });
    }

    // Something happened. The installation is the shop's `bitpify-endpoint`; its secret signs the body.
    if (at === 'POST /events') {
      const body = await request.text(), shop = store.get(request.headers.get('bitpify-endpoint') ?? '');
      if (!shop || !(await signed(shop.secret, request.headers.get('bitpify-signature'), body))) return new Response('bad signature', { status: 401 });
      const { id, type, data } = JSON.parse(body);
      // The same event can arrive twice, also after others: keep the ids you have handled.
      if (type === 'order.paid' && !shop.done.has(id)) {
        shop.done.add(id);
        shop.countries[data.order.country ?? '?'] = (shop.countries[data.order.country ?? '?'] ?? 0) + 1;
        if (data.order.total_cents > 50_000) await api(shop, `/orders/${data.order.id}/tags`, { method: 'POST', body: JSON.stringify({ add: ['big'] }) });
      }
      return new Response(null, { status: 204 });
    }

    // Someone opened us from the shop's admin.
    if (at === 'GET /') {
      const shop = store.get(url.searchParams.get('installation') ?? '');
      if (!shop || !(await opened(shop.secret, url.searchParams))) return new Response('Open this app from your shop.', { status: 401 });
      const rows = Object.entries(shop.countries).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li>${html(k)}: ${n}</li>`).join('');
      return page(`<h1>Paid orders of ${html(shop.shop)}</h1><ul>${rows || '<li>None yet</li>'}</ul>${url.searchParams.get('ref') ? `<p>You came from order ${html(url.searchParams.get('ref'))}.</p>` : ''}`);
    }
    return new Response('Not found', { status: 404 });
  };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Minimal BTCPay Greenfield + parcel-tracking mock for local tests.
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.MOCK_PORT || 9911);
const STORE = process.env.BTCPAY_STORE_ID || 'teststore';
const SECRET = process.env.BTCPAY_WEBHOOK_SECRET || 'whsec_test';
const WORKER = process.env.WORKER_URL || 'http://127.0.0.1:8787';
const invoices = new Map();
const refunds = [];
const M_BASE = `http://localhost:${PORT}`;
const np = new Map(); // tracking number -> {code,status}
let seq = 0;
// mempool.space-style price feed (lib/btcRate.ts reads it when BTC_RATE_URL points here). Off until a test sets it.
let btcRate = null;

const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => r(b)); });

async function sendWebhook(inv, type, { badSig = false, forgedStatus } = {}) {
  const payload = JSON.stringify({
    deliveryId: 'd' + (++seq), webhookId: 'wh1', originalDeliveryId: 'd' + seq, isRedelivery: false,
    type, timestamp: Math.floor(Date.now() / 1000), storeId: STORE, invoiceId: inv.id, metadata: inv.metadata,
    ...(forgedStatus ? { status: forgedStatus } : {}),
  });
  const sig = crypto.createHmac('sha256', badSig ? 'wrong' : SECRET).update(payload).digest('hex');
  const r = await fetch(`${WORKER}/api/cms/btcpay/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'BTCPay-Sig': `sha256=${sig}` }, body: payload });
  return { status: r.status, text: await r.text() };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  const auth = req.headers.authorization;
  try {
    // ── Exchange rates (the ECB's daily XML, lib/fx.ts) ──
    if (req.method === 'GET' && p === '/fx.xml') { res.writeHead(200, { 'content-type': 'application/xml' }); return res.end(`<Cube><Cube time='${new Date(Date.now() - 86400_000).toISOString().slice(0, 10)}'><Cube currency='USD' rate='1.0695'/><Cube currency='JPY' rate='173.21'/><Cube currency='PLN' rate='4.4243'/></Cube></Cube>`); }
    // ── BTC rate (mempool.space /api/v1/prices shape) ──
    if (req.method === 'POST' && p === '/_rate') { const b = JSON.parse((await body(req)) || '{}'); btcRate = typeof b.EUR === 'number' ? b.EUR : null; return json(res, 200, {}); }
    if (req.method === 'GET' && p === '/prices') return btcRate ? json(res, 200, { time: Math.floor(Date.now() / 1000), EUR: btcRate }) : json(res, 404, {});
    // ── Greenfield ──
    let m;
    if (req.method === 'GET' && p === '/api/v1/api-keys/current') {
      if (auth === 'token readonlykey') return json(res, 200, { permissions: ['btcpay.store.canviewinvoices'] });
      if (auth === 'token broadkey') return json(res, 200, { permissions: ['btcpay.store.cancreateinvoice', 'btcpay.store.canviewinvoices', 'btcpay.store.canmodifyinvoices', 'btcpay.store.canmodifystoresettings'] });
      if (auth !== 'token testkey') return json(res, 401, {});
      return json(res, 200, { permissions: ['btcpay.store.cancreateinvoice', 'btcpay.store.canviewinvoices', 'btcpay.store.canmodifyinvoices'] });
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/v1\/stores\/([^/]+)$/))) {
      if (!['token testkey', 'token readonlykey', 'token broadkey'].includes(auth)) return json(res, 401, {});
      return decodeURIComponent(m[1]) === STORE ? json(res, 200, { id: STORE, name: 'Mock store' }) : json(res, 404, {});
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/v1\/stores\/([^/]+)\/webhooks$/))) {
      if (!auth || !auth.startsWith('token ')) return json(res, 401, {});
      return json(res, 200, [{ id: 'wh1', enabled: true, url: `${process.env.PUBLIC_URL || 'http://localhost:8787'}/api/cms/btcpay/webhook` }]);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/stores\/([^/]+)\/invoices$/))) {
      if (auth !== 'token testkey') return json(res, 401, { code: 'unauthenticated' });
      if (m[1] !== STORE) return json(res, 404, {});
      const b = JSON.parse(await body(req));
      const id = 'INV' + (++seq) + crypto.randomBytes(3).toString('hex');
      const inv = { id, storeId: STORE, status: 'New', additionalStatus: 'None', amount: b.amount, currency: b.currency, metadata: b.metadata, checkout: b.checkout, checkoutLink: `http://localhost:${PORT}/i/${id}` };
      invoices.set(id, inv);
      return json(res, 200, inv);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/stores\/([^/]+)\/invoices\/([^/]+)\/status$/))) {
      if (auth !== 'token testkey') return json(res, 401, {});
      if (decodeURIComponent(m[1]) !== STORE) return json(res, 404, {});
      const inv = invoices.get(decodeURIComponent(m[2]));
      if (!inv) return json(res, 404, {});
      const b = JSON.parse(await body(req));
      if (b.status !== 'Invalid') return json(res, 400, {});
      if (inv.status === 'Settled' || inv.status === 'Processing') return json(res, 409, { status: inv.status });
      inv.status = 'Invalid';
      return json(res, 200, inv);
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/v1\/stores\/([^/]+)\/invoices$/))) {
      if (auth !== 'token testkey') return json(res, 401, {});
      if (m[1] !== STORE) return json(res, 404, {});
      const orderId = url.searchParams.get('orderId');
      const rows = [...invoices.values()].filter((inv) => !orderId || inv.metadata?.orderId === orderId);
      return json(res, 200, rows);
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/v1\/stores\/([^/]+)\/invoices\/([^/]+)$/))) {
      if (auth !== 'token testkey') return json(res, 401, {});
      const inv = invoices.get(decodeURIComponent(m[2]));
      return inv && m[1] === STORE ? json(res, 200, inv) : json(res, 404, {});
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/v1\/stores\/([^/]+)\/invoices\/([^/]+)\/payment-methods$/))) {
      if (auth !== 'token testkey') return json(res, 401, {});
      const inv = invoices.get(decodeURIComponent(m[2]));
      if (!inv || m[1] !== STORE) return json(res, 404, {});
      // A Lightning method with a 64-hex payment id is always there, to prove it is never taken for a transaction id.
      return json(res, 200, [
        { paymentMethodId: 'BTC-CHAIN', payments: inv.payments || [] },
        { paymentMethodId: 'BTC-LN', payments: [{ id: 'ab'.repeat(32), status: 'Settled' }] },
      ]);
    }
    if (req.method === 'POST' && (m = p.match(/^\/api\/v1\/stores\/([^/]+)\/invoices\/([^/]+)\/refund$/))) {
      if (auth !== 'token testkey') return json(res, 401, {});
      const b = JSON.parse(await body(req));
      if (!['Custom', 'OverpaidAmount', 'RateThen'].includes(b.refundVariant) || (b.refundVariant === 'Custom' && !/^\d+\.\d{2}$/.test(String(b.customAmount)))) return json(res, 422, { message: 'bad refund' });
      const id = `PP${refunds.length + 1}`;
      refunds.push({ invoice: decodeURIComponent(m[2]), ...b });
      return json(res, 200, { id, viewLink: `${M_BASE}/pull-payments/${id}` });
    }
    if (req.method === 'GET' && p === '/_refunds') return json(res, 200, refunds);
    // ── test controls ──
    if (req.method === 'POST' && (m = p.match(/^\/_set\/([^/]+)$/))) {
      const inv = invoices.get(m[1]); if (!inv) return json(res, 404, {});
      Object.assign(inv, JSON.parse(await body(req)));
      return json(res, 200, inv);
    }
    if (req.method === 'POST' && (m = p.match(/^\/_webhook\/([^/]+)$/))) {
      const inv = invoices.get(m[1]); if (!inv) return json(res, 404, {});
      const o = JSON.parse((await body(req)) || '{}');
      const n = o.times || 1;
      const results = await Promise.all(Array.from({ length: n }, () => sendWebhook(inv, o.type || 'InvoiceSettled', o)));
      return json(res, 200, results);
    }
    if (req.method === 'GET' && p === '/_invoices') return json(res, 200, [...invoices.values()]);
    if (req.method === 'POST' && p === '/_np') { const b = JSON.parse(await body(req)); np.set(b.number, b); return json(res, 200, {}); }
    // ── Parcel tracking ──
    if (req.method === 'POST' && p === '/np') {
      const b = JSON.parse(await body(req));
      const docs = b.methodProperties?.Documents || [];
      return json(res, 200, { success: true, data: docs.map((d) => ({ Number: d.DocumentNumber, Status: np.get(d.DocumentNumber)?.status || 'In transit', StatusCode: np.get(d.DocumentNumber)?.code || '5', ScheduledDeliveryDate: '22.11.2026 14:00:00' })), errors: [] });
    }
    if (p.startsWith('/i/')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<h1>Mock BTCPay checkout</h1>'); }
    json(res, 404, { p });
  } catch (e) {
    json(res, 500, { error: String(e) });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`mock btcpay on ${PORT}`));

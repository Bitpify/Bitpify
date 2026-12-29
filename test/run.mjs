// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// End-to-end checks for the Bitpify Worker against a local D1 and mock BTCPay.
// npm test   (= ./test/reset.sh && node test/run.mjs)
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';

const W = 'http://127.0.0.1:8787';
// No keep-alive to wrangler dev: undici can reuse a pooled socket at the
// moment workerd closes it as idle, and the request dies with "other side
// closed" (UND_ERR_SOCKET). One connection per request avoids that race.
const fetchKeepAlive = globalThis.fetch;
globalThis.fetch = (url, init = {}) => {
  if (!String(url).startsWith(W)) return fetchKeepAlive(url, init);
  const headers = new Headers(init.headers);
  headers.set('connection', 'close');
  return fetchKeepAlive(url, { ...init, headers });
};
const M = 'http://127.0.0.1:9911';
const ORIGIN = 'http://localhost:8787';
const LOG = '/tmp/wrangler.log';
let pass = 0, fail = 0;
const out = [];
const ok = (cond, name, extra = '') => { cond ? pass++ : fail++; out.push(`  ${cond ? '✔' : '✘'} ${name}${cond ? '' : ' ' + extra}`); };
// No inline scripts or handlers anywhere, and a CSP that would block them (src/lib/csp.ts).
const cspIssues = [];
function strictCsp(x, p) {
  if (!(x.headers.get('content-type') || '').startsWith('text/html')) return;
  if (x.status < 300 && !/^<!doctype html>/i.test(x.text)) cspIssues.push(`${p}: no doctype`);
  if (x.status < 300 && !/<\/html>\s*$/i.test(x.text)) cspIssues.push(`${p}: text after </html>`);
  const csp = x.headers.get('content-security-policy') || '';
  if (x.text.includes('turnstile/v0/api.js') && csp.includes('require-trusted-types-for')) cspIssues.push(`${p}: Trusted Types on a page with the bot check`);
  const scriptSrc = (csp.match(/(?:^|;\s*)script-src ([^;]*)/) || [])[1] || '';
  if (!scriptSrc || scriptSrc.includes("'unsafe-inline'")) cspIssues.push(`${p}: script-src ${scriptSrc || 'missing'}`);
  if (!/script-src-attr 'none'/.test(csp)) cspIssues.push(`${p}: no script-src-attr 'none'`);
  const inline = x.text.match(/<script\b(?![^>]*\bsrc=)(?![^>]*type="application\/(?:ld\+)?json")[^>]*>/g);
  if (inline) cspIssues.push(`${p}: inline <script> ${inline[0]}`);
  const handler = x.text.match(/<[a-z][^>]*\son[a-z]+=["'][^>]*>/i);
  if (handler) cspIssues.push(`${p}: inline handler ${handler[0].slice(0, 80)}`);
}
const cspCheck = (label) => { ok(cspIssues.length === 0, `${label}: strict CSP, no inline scripts or handlers`, cspIssues.join(' | ')); cspIssues.length = 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Browser {
  jar = new Map();
  store(res) {
    for (const c of res.headers.getSetCookie?.() || []) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (/max-age=0/i.test(c) || /expires=Thu, 01 Jan 1970/i.test(c) || v === '') this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async req(method, path, { form, json, origin = ORIGIN, headers = {} } = {}) {
    const h = { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers };
    if (origin) h.origin = origin;
    let body;
    if (form) { body = new URLSearchParams(); for (const [k, v] of Object.entries(form)) for (const x of [].concat(v)) body.append(k, x); }
    if (json) { body = JSON.stringify(json); h['content-type'] = 'application/json'; }
    const res = await fetch(W + path, { method, headers: h, body, redirect: 'manual' });
    this.store(res);
    return { status: res.status, loc: res.headers.get('location'), text: await res.text(), headers: res.headers };
  }
  async multipart(path, fd) {
    const res = await fetch(W + path, { method: 'POST', headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), origin: ORIGIN }, body: fd, redirect: 'manual' });
    this.store(res);
    return { status: res.status, loc: res.headers.get('location'), text: await res.text(), headers: res.headers };
  }
  get(p, o) { return this.req('GET', p, { origin: null, ...o }); }
  post(p, form, o) { return this.req('POST', p, { form, ...o }); }
  async follow(r) { let x = r; for (let i = 0; i < 5 && x.loc?.startsWith('/'); i++) x = await this.get(x.loc); return x; }
}

const mock = async (path, obj) => (await fetch(M + path, { method: 'POST', headers: { connection: 'close' }, body: JSON.stringify(obj || {}) })).json();
const invoices = async () => (await fetch(M + '/_invoices', { headers: { connection: 'close' } })).json();

// ── The settle seam ───────────────────────────────────────────────────────
// npm test drives BTCPay's invoice states by poking the mock on :9911.
// REGTEST=1 points the same steps at a real BTCPay Server in regtest
// (test/regtest/): a buyer wallet pays the invoice over bitcoind's RPC and
// mining the speed policy's confirmations settles it, BTCPay delivers the
// webhooks itself, and the Worker re-checks the real API every time. Only the
// steps that simulate what a real server would never do — a forged delivery,
// a rewritten invoice amount — stay on the mock, where they belong.
const REGTEST = process.env.REGTEST === '1';
const devVar = (name) => (fs.readFileSync('.dev.vars', 'utf8').match(new RegExp(`^${name}=(.*)$`, 'm')) || [])[1]?.trim();
const PAY_BASE = REGTEST ? devVar('BTCPAY_URL') : M;
const BTCPAY_TOKEN = REGTEST ? devVar('BTCPAY_API_KEY') : 'testkey';
const BTCPAY_STORE = REGTEST ? devVar('BTCPAY_STORE_ID') : 'teststore';
const btcpay = async (path, opts = {}) => {
  const res = await fetch(`${PAY_BASE}/api/v1${path}`, {
    method: opts.method ?? 'GET',
    headers: { authorization: `token ${BTCPAY_TOKEN}`, 'content-type': 'application/json', connection: 'close', ...(opts.headers ?? {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`BTCPay ${path} ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
// The invoice as the suite reads it: the mock's row, or the real API mapped
// to the same shape. The real server echoes the checkout options it stored.
const invoice = async (id) => {
  if (!REGTEST) return (await invoices()).find((i) => i.id === id);
  const raw = await btcpay(`/invoices/${encodeURIComponent(id)}`);
  const c = raw.checkout ?? {};
  return {
    id: raw.id, storeId: raw.storeId, status: raw.status, additionalStatus: raw.additionalStatus,
    amount: raw.amount, currency: raw.currency, metadata: raw.metadata, checkoutLink: raw.checkoutLink,
    checkout: { speedPolicy: c.speedPolicy, expirationMinutes: c.expirationMinutes, redirectURL: c.redirectURL },
  };
};
// JSON-RPC to the regtest bitcoind (test/regtest/docker-compose.yml, :43782).
const rpcAuth = 'Basic ' + Buffer.from('regtest:regtest').toString('base64');
const rpc = async (method, params = [], wallet = '') => {
  const res = await fetch(`http://127.0.0.1:43782${wallet ? '/wallet/' + wallet : ''}`, {
    method: 'POST', headers: { authorization: rpcAuth, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'e2e', method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`rpc ${method}: ${JSON.stringify(j.error)}`);
  return j.result;
};
let buyerAddr = null;
const buyer = async () => {
  if (!buyerAddr) {
    if (!(await rpc('listwallets')).includes('buyer')) await rpc('createwallet', ['buyer']);
    // setup.mjs pre-funds this wallet; mine only when it is empty, so a fresh
    // 101-block batch is never indexed right before the first payment.
    const funded = parseFloat(await rpc('getbalance', [], 'buyer')) > 0;
    buyerAddr = await rpc('getnewaddress', [], 'buyer');
    if (!funded) await rpc('generatetoaddress', [101, buyerAddr]); // coinbase matures; the wallet can pay any invoice
  }
  return buyerAddr;
};
/** The buyer pays the invoice on-chain. fraction < 1 underpays it. */
const payInvoice = async (id, fraction = 1) => {
  const pms = await btcpay(`/invoices/${encodeURIComponent(id)}/payment-methods`);
  const pm = (Array.isArray(pms) ? pms : [pms]).find((x) => /^BTC/.test(x.paymentMethodId)) ?? pms[0];
  if (!pm?.destination) throw new Error(`invoice ${id} exposes no BTC destination: ${JSON.stringify(pms).slice(0, 300)}`);
  await buyer();
  const amount = (parseFloat(pm.due ?? pm.amount) * fraction).toFixed(8);
  await rpc('sendtoaddress', [pm.destination, amount, 'bitpify e2e', '', false], 'buyer');
};
/** Confirmations for the configured speed policy: LowMediumSpeed → 2 blocks. */
const mine = async (n) => rpc('generatetoaddress', [n, await buyer()]);
/** The staff moves in BTCPay: void an invoice, or settle a late payment by hand. */
const markInvoice = (id, status) => btcpay(`/invoices/${encodeURIComponent(id)}/status`, { method: 'POST', body: { status } });
const webhookOn = async (enabled) => {
  const id = devVar('WEBHOOK_ID');
  const wh = await btcpay(`/webhooks/${id}`);
  await btcpay(`/webhooks/${id}`, { method: 'PUT', body: { enabled, automaticRedelivery: wh.automaticRedelivery, url: wh.url, authorizedEvents: wh.authorizedEvents } });
};
const waitFor = async (fn, ms, label, every = 700) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error(`regtest: timed out waiting for ${label}`);
    await sleep(every);
  }
};
if (REGTEST) console.log('REGTEST=1: settle steps run against a real BTCPay Server (test/regtest/); forgery checks stay on the mock');
// The guest order link, as lib/orders.ts computes it (dev ORDER_LINK_SECRET).
const LINK_SECRET = fs.readFileSync('.dev.vars', 'utf8').match(/^ORDER_LINK_SECRET=(.*)$/m)[1].trim();
const guestLinkFor = (id) => `/account/order/${id}?t=${crypto.createHmac('sha256', LINK_SECRET).update(`order:${id}`).digest('hex').slice(0, 32)}`;
// Reads and writes the local D1 file directly with node:sqlite (about 1 s faster per call than spawning
// `wrangler d1 execute`, and the suite makes hundreds of calls). Falls back to wrangler when node:sqlite is missing.
let sqliteLib = null;
try { sqliteLib = await import('node:sqlite'); } catch { /* older Node: use wrangler */ }
const D1_DIR = '.wrangler/state/v3/d1/miniflare-D1DatabaseObject';
const d1File = () => {
  const files = fs.existsSync(D1_DIR) ? fs.readdirSync(D1_DIR).filter((f) => f.endsWith('.sqlite')).map((f) => `${D1_DIR}/${f}`) : [];
  return files.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0] ?? null;
};
const sqlViaWrangler = (q) => JSON.parse(execSync(`npx wrangler d1 execute bitpify-test -c wrangler.test.toml --local --json --command ${JSON.stringify(q).replace(/\$/g, '\\$')}`, {
  encoding: 'utf8', env: { ...process.env, NO_PROXY: '127.0.0.1,localhost' }, stdio: ['ignore', 'pipe', 'ignore'],
}))[0].results;
const sql = (q) => {
  const file = sqliteLib && d1File();
  if (!file) return sqlViaWrangler(q);
  const db = new sqliteLib.DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    if (/;\s*\S/.test(q)) { db.exec(q); return []; } // several statements: node:sqlite would run only the first
    return db.prepare(q).all().map((r) => ({ ...r }));
  } finally { db.close(); }
};
const one = (q) => sql(q)[0];
// Blind index of an email, as lib/pii.ts computes it (dev PII_INDEX_KEY).
const INDEX_KEY = fs.readFileSync('.dev.vars', 'utf8').match(/^PII_INDEX_KEY=(.*)$/m)[1].trim();
const idx = (e) => crypto.createHmac('sha256', INDEX_KEY).update(e.trim().toLowerCase()).digest('hex');
const lastLink = (re) => { const m = [...fs.readFileSync(LOG, 'utf8').matchAll(new RegExp(re, 'g'))]; return m.length ? m[m.length - 1][0] : null; };
const order = (id) => one(`SELECT o.*, m.flag, m.btcpay_invoice_id, m.shipping_cents, m.invoice_total_cents, m.tracking_number, m.tracking_status, m.delivered_at, m.paid_at FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id WHERE o.id = '${id}'`);
const qty = (slug) => one(`SELECT qty FROM stock WHERE slug = '${slug}'`).qty;
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };

/** Simulates a legacy plaintext order row (the cron seals it): same SQL shape as core/stock.ts reserveOrder. */
function siteCheckout(id, email, lines, country = 'United States') {
  const total = lines.reduce((a, [, q, p]) => a + q * p, 0);
  const now = new Date().toISOString();
  const stmts = [
    `INSERT INTO orders (id, status, currency, total_cents, buyer_name, buyer_email, buyer_country, buyer_address, buyer_city, buyer_postal_code, buyer_phone, ack_pay_invoiced, ack_read_pay_page, ack_optional, created_at, updated_at, receipt_sha256, receipt_expires_at)
     VALUES ('${id}', 'reserved', 'EUR', ${total}, 'Mina Adler', '${email}', '${country}', '120 Market Street', 'Austin', '78701', '+15125550148', 1, 1, 1, '${now}', '${now}', '${'a'.repeat(64)}', '${now}')`,
    ...lines.map(([slug, q, p]) => `INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents) VALUES ('${id}', '${slug}', ${q}, ${p}, ${q * p})`),
    ...lines.map(([slug, q]) => `UPDATE stock SET qty = qty - ${q} WHERE slug = '${slug}' AND qty >= ${q}`),
  ];
  sql(stmts.join("; ").replace(/\s+/g, " "));
}

const admin = new Browser();
// Products from the example store.config.ts. Prices below are what a storefront stored; the CMS bills what is stored.
const WHITE = 'silver-bar-1oz', RED = 'gold-chip', BLUE = 'poker-chip-set', GREEN = 'silver-round';

console.log('Health');
{
  const hb = new Browser();
  const h = await hb.get('/health');
  ok(h.status === 200 && JSON.parse(h.text).ok === true && JSON.parse(h.text).suspended === false, '/health answers with the database up and the store not suspended');
  ok(h.headers.get('cache-control') === 'no-store' && h.text.length < 120, '/health is short and not cached');
}

console.log('Owner claim link');
const CLAIM_SECRET = fs.readFileSync('.dev.vars', 'utf8').match(/^ADMIN_CLAIM_SECRET=(.*)$/m)[1].trim();
const claimToken = (email, exp, secret = CLAIM_SECRET) => {
  const p = Buffer.from(JSON.stringify({ e: email, x: exp })).toString('base64url');
  return `${p}.${crypto.createHmac('sha256', secret).update(`admin-claim:v1:${p}`).digest('hex')}`;
};
const claimer = new Browser();
let cr = await claimer.get('/admin/claim?token=' + claimToken('buyer@example.com', Date.now() - 1000));
ok(cr.status === 400 && cr.text.includes('not valid'), 'an expired claim link is refused');
cr = await claimer.get('/admin/claim?token=' + claimToken('buyer@example.com', Date.now() + 3600e3, 'another-secret-another-secret-123456'));
ok(cr.status === 400, 'a link signed with another secret is refused');
await claimer.post('/admin/claim', { token: claimToken('buyer@example.com', Date.now() - 1000), password: 'correct horse battery' });
ok(one('SELECT COUNT(*) n FROM cms_admins').n === 0, 'posting an expired link creates nobody');
const goodClaim = claimToken('buyer@example.com', Date.now() + 3600e3);
cr = await claimer.get('/admin/claim?token=' + goodClaim);
ok(cr.status === 200 && cr.text.includes('buyer@example.com') && cr.text.includes('readonly'), 'a valid link shows the form with the email fixed');
await claimer.post('/admin/claim', { token: goodClaim, password: 'short' });
ok(one('SELECT COUNT(*) n FROM cms_admins').n === 0, 'a short password is refused');
const claimed = await claimer.post('/admin/claim', { token: goodClaim, email: 'evil@x.com', name: 'Buyer', password: 'correct horse battery' });
ok(claimed.loc === '/admin' && one('SELECT email FROM cms_admins').email === 'buyer@example.com', "a valid link creates the owner with the link's email, not the form's");
ok((await new Browser().get('/admin/claim?token=' + goodClaim)).loc === '/admin/login', 'the link is dead once an owner exists');
await new Browser().post('/admin/claim', { token: goodClaim, password: 'correct horse battery' });
ok(one('SELECT COUNT(*) n FROM cms_admins').n === 1, 'a second claim creates nobody');
sql("DELETE FROM cms_sessions WHERE kind = 'admin'");
sql('DELETE FROM cms_admins');

console.log('Admin auth');
ok((await admin.get('/admin/login')).loc === '/admin/setup', 'no staff yet → setup');
await admin.post('/admin/setup', { token: 'nope-nope-nope-nope', email: 'owner@example.com', password: 'correct horse battery' });
ok(one('SELECT COUNT(*) n FROM cms_admins').n === 0, 'wrong setup token rejected');
let r = await admin.post('/admin/setup', { token: 'setup_token_0123456789', email: 'owner@example.com', password: 'correct horse battery', name: 'Reese' });
ok(r.loc === '/admin', 'owner created with setup token');
await new Browser().post('/admin/setup', { token: 'setup_token_0123456789', email: 'evil@x.com', password: 'correct horse battery' });
ok(one('SELECT COUNT(*) n FROM cms_admins').n === 1, 'setup only works once');
ok((await new Browser().get('/admin/orders')).loc === '/admin/login', 'admin requires login');
ok((await admin.post('/admin/settings/general', { store_name: 'x' }, { origin: 'https://evil.example' })).status === 403, 'cross-origin POST blocked');
r = await admin.get('/admin/settings/webhooks');
ok(r.status === 200 && r.text.includes('Include the buyer') && !/name="include_buyer"[^>]*checked/.test(r.text), "webhook form offers the buyer's email, unticked by default");

console.log('Site checkout order → admin');
sql(`INSERT OR REPLACE INTO stock (slug, qty) VALUES ('${WHITE}', 14), ('${RED}', 14), ('${BLUE}', 109), ('${GREEN}', 107)`);
const startWhite = qty(WHITE);
const A = 'EXM-20261121-0a0b0c0d';
siteCheckout(A, 'buyer@example.com', [[WHITE, 2, 4100], [BLUE, 1, 7900]]);
ok(qty(WHITE) === startWhite - 2, 'site reserve decremented stock');
r = await admin.get('/admin/orders?tab=requests');
ok(r.text.includes(A) && r.text.includes('Order request'), 'site order shows under Requests');
r = await admin.get(`/admin/orders/${A}`);
ok(r.status === 200 && r.text.includes('Quote shipping') && r.text.includes('value="3.00"'), 'order page offers invoice with the domestic shipping default 3.00');
ok(r.text.includes('Optional box ticked at checkout') && r.text.includes('Optional confirmation') && !r.text.includes('engraving'), 'a ticked optional checkout box is shown to staff');

console.log('Send BTCPay invoice');
r = await admin.post(`/admin/orders/${A}/invoice`, { shipping: '3.50', email: '1' });
let o = order(A);
ok(o.status === 'awaiting_payment' && o.invoice_sent_at && o.shipping_cents === 350 && o.invoice_total_cents === 8200 + 7900 + 350, 'awaiting_payment, invoice_sent_at set, total incl. shipping', JSON.stringify(o));
let inv = await invoice(o.btcpay_invoice_id);
ok(inv.amount === '164.50' && inv.currency === 'EUR', 'invoice amount 164.50 EUR', inv.amount);
ok(inv.checkout.expirationMinutes === 360 && inv.checkout.speedPolicy === 'LowMediumSpeed', 'configured policy → 360 min, 2 confirmations');
ok(inv.metadata.orderId === A && !JSON.stringify(inv).match(/Adler|buyer@|512555/), 'no PII sent to BTCPay');
ok(!!lastLink(`Pay \\(on-chain Bitcoin\\): ${REGTEST ? 'http://127.0.0.1:8080' : 'http://localhost:9911'}/i/\\w+`), 'invoice email sent with pay link');
const guestLink = pathOf(inv.checkout.redirectURL);
ok(guestLink.startsWith(`/account/order/${A}?t=`), 'BTCPay returns buyer to the CMS status page');
ok((await new Browser().get(`/account/order/${A}?t=bad`)).status === 404, 'guest link with wrong token → 404');
r = await new Browser().get(guestLink);
ok(r.status === 200 && r.text.includes('Pay invoice') && r.text.includes('fixed for 6 hours'), 'guest status page shows pay button + policy');

console.log('Webhooks');
if (!REGTEST) {
  // Only the mock can send a forged or wrongly signed delivery.
  ok((await mock(`/_webhook/${inv.id}`, { badSig: true }))[0].status === 401, 'bad signature → 401');
  await mock(`/_webhook/${inv.id}`, { type: 'InvoiceSettled', forgedStatus: 'Settled' });
  ok(order(A).status === 'awaiting_payment', 'forged Settled ignored (BTCPay says New)');
}
if (REGTEST) {
  // The buyer pays; at 0 confirmations a real BTCPay reports the invoice Processing.
  // The wait is generous on purpose: setup.mjs pre-mined ~200 funding blocks and
  // the runner's indexer drains that backlog at roughly a block a second before
  // it matches the mempool payment. Every later step mines two-block batches,
  // so this is the only slow wait in the run.
  await payInvoice(inv.id);
  await waitFor(() => order(A).flag === 'processing', 300_000, 'the 0-conf InvoiceProcessing webhook');
} else {
  await mock(`/_set/${inv.id}`, { status: 'Processing' });
  await mock(`/_webhook/${inv.id}`, { type: 'InvoiceProcessing' });
}
ok(order(A).flag === 'processing', 'Processing → confirming flag');
if (REGTEST) {
  await mine(2); // LowMediumSpeed: the second confirmation settles it
  await waitFor(() => order(A).status === 'paid', 90_000, 'the InvoiceSettled webhook');
} else {
  await mock(`/_set/${inv.id}`, { status: 'Settled' });
}
if (!REGTEST) {
  const res6 = await mock(`/_webhook/${inv.id}`, { times: 6 });
  ok(res6.every((x) => x.status === 200), '6 concurrent Settled webhooks accepted');
}
o = order(A);
ok(o.status === 'paid' && o.paid_at && o.flag === '', 'order paid (site status)');
ok(one(`SELECT COUNT(*) n FROM cms_order_events WHERE order_id='${A}' AND message LIKE 'Payment confirmed%'`).n === 1, 'paid exactly once');
ok(qty(WHITE) === startWhite - 2, 'paying does not touch stock again (reserved at checkout)');
if (!REGTEST) {
  await mock(`/_set/${inv.id}`, { status: 'Expired' });
  await mock(`/_webhook/${inv.id}`, {});
}
ok(order(A).status === 'paid', 'paid is final');

console.log('Expiry → new invoice → late payment on old invoice');
const B = 'EXM-20261121-1a1b1c1d';
siteCheckout(B, 'late@example.com', [[RED, 1, 5300]]);
await admin.post(`/admin/orders/${B}/invoice`, { shipping: '25.00' });
const oldInv = order(B).btcpay_invoice_id;
if (REGTEST) {
  // Greenfield can only mark an invoice Invalid or Settled, never Expired on
  // demand, so the regtest run voids it instead — the same unpayable state a
  // staff member reaches from BTCPay's invoice page.
  await markInvoice(oldInv, 'Invalid');
  await waitFor(() => order(B).flag === 'needs_attention', 60_000, 'the InvoiceInvalid webhook');
} else {
  await mock(`/_set/${oldInv}`, { status: 'Expired' });
  await mock(`/_webhook/${oldInv}`, {});
}
o = order(B);
ok(o.status === 'awaiting_payment' && o.flag === (REGTEST ? 'needs_attention' : 'invoice_expired'), 'unpaid invoice → flag only; stock still held');
r = await admin.get('/admin/orders?tab=attention');
if (REGTEST) {
  // The list shows badges (and this tab is called "Needs attention" anyway);
  // the voided invoice's note is the flash on the order page.
  const detail = await admin.get(`/admin/orders/${B}`);
  ok(r.text.includes(B) && detail.text.includes('The payment app marked the invoice Invalid.'), 'shows under Needs attention');
} else {
  ok(r.text.includes(B) && r.text.includes('Invoice expired'), 'shows under Needs attention');
}
await admin.post(`/admin/orders/${B}/invoice`, { shipping: '25.00' });
o = order(B);
ok(o.btcpay_invoice_id !== oldInv && o.flag === '', 'a new invoice replaces the unpayable one');
if (REGTEST) {
  // The buyer pays the voided invoice anyway. BTCPay leaves that money
  // unaccounted, so a staff member settles the invoice by hand in BTCPay —
  // the same merchant move the mock's PaidLate poke stands in for.
  await payInvoice(oldInv);
  await mine(2);
  await markInvoice(oldInv, 'Settled');
  await waitFor(() => order(B).status === 'paid', 90_000, 'the settled old invoice to count');
} else {
  await mock(`/_set/${oldInv}`, { status: 'Settled', additionalStatus: 'PaidLate' });
  await mock(`/_webhook/${oldInv}`, {});
}
o = order(B);
ok(o.status === 'paid' && o.btcpay_invoice_id === oldInv, 'late payment on the OLD invoice still counts');

console.log('Invoices the shop did not issue never count as payment');
const F = 'EXM-20261121-9a9b9c9d';
siteCheckout(F, 'foreign@example.com', [[RED, 1, 5300]]);
await admin.post(`/admin/orders/${F}/invoice`, { shipping: '0' });
const fInv = order(F).btcpay_invoice_id;
ok(one(`SELECT amount_cents a, currency c FROM order_invoices WHERE invoice_id = '${fInv}' AND order_id = '${F}'`)?.a === 5300, 'the shop records every invoice it creates, with its amount');
// Someone creates their own invoice on the same BTCPay store (a pay button, another plugin)
// with this order's id in the metadata, pays it and BTCPay signs the webhook as usual.
const foreign = REGTEST
  ? await btcpay(`/stores/${BTCPAY_STORE}/invoices`, { method: 'POST', body: { amount: '5.00', currency: 'EUR', metadata: { orderId: F } } })
  : await (await fetch(M + `/api/v1/stores/teststore/invoices`, {
      method: 'POST', headers: { authorization: 'token testkey', 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ amount: '0.01', currency: 'EUR', metadata: { orderId: F } }),
    })).json();
if (REGTEST) {
  // 0.01 EUR is below a real server's minimum invoice amount, so the foreign
  // invoice asks for 5.00; not being the shop's invoice is the point.
  await payInvoice(foreign.id);
  await mine(2);
  await waitFor(() => order(F).flag === 'needs_attention', 90_000, 'the settled foreign invoice to be flagged');
} else {
  await mock(`/_set/${foreign.id}`, { status: 'Settled' });
  r = await mock(`/_webhook/${foreign.id}`, {});
}
o = order(F);
ok(o.status === 'awaiting_payment' && o.flag === 'needs_attention' && o.btcpay_invoice_id === fInv, 'a settled foreign invoice naming the order does not mark it paid; it is flagged', JSON.stringify(o));
ok(one(`SELECT COUNT(*) n FROM cms_order_events WHERE order_id='${F}' AND message LIKE '%did not issue%'`).n === 1, 'and the order timeline says why');
// Our own invoice whose amount no longer matches what the shop asked for.
// A real invoice's amount cannot be rewritten after creation: only the mock
// can play that attack. The regtest run settles the real invoice instead.
if (REGTEST) {
  await payInvoice(fInv);
  await mine(2);
  await waitFor(() => order(F).status === 'paid', 90_000, 'the real invoice to settle');
} else {
  await mock(`/_set/${fInv}`, { status: 'Settled', amount: '0.01' });
  await mock(`/_webhook/${fInv}`, {});
  ok(order(F).status === 'awaiting_payment', 'an issued invoice with a different amount does not count either');
  await mock(`/_set/${fInv}`, { status: 'Settled', amount: '53.00' });
  await mock(`/_webhook/${fInv}`, {});
}
o = order(F);
ok(o.status === 'paid' && o.flag === '', 'the real invoice, at the asked amount, marks it paid and clears the flag');

console.log('Underpayment, cancel, payment after cancel');
const C = 'EXM-20261121-2a2b2c2d';
siteCheckout(C, 'under@example.com', [[GREEN, 2, 12900]]);
const greenBefore = qty(GREEN);
await admin.post(`/admin/orders/${C}/invoice`, { shipping: '0' });
const cInv = order(C).btcpay_invoice_id;
if (REGTEST) {
  // Underpay to the invoice's address, then void it: money in limbo on a
  // real server is the needs-attention state the mock drives with
  // Expired + PaidPartial.
  await payInvoice(cInv, 0.2);
  await markInvoice(cInv, 'Invalid');
  await waitFor(() => order(C).flag === 'needs_attention', 60_000, 'the underpaid, voided invoice to be flagged');
} else {
  await mock(`/_set/${cInv}`, { status: 'Expired', additionalStatus: 'PaidPartial' });
  await mock(`/_webhook/${cInv}`, {});
}
ok(order(C).flag === 'needs_attention', 'underpayment → needs attention');
await admin.post(`/admin/orders/${C}/close`, { to: 'cancelled' });
ok(order(C).status === 'cancelled' && qty(GREEN) === greenBefore + 2, "cancel uses the site's restoreOrder (stock back)");
await admin.post(`/admin/orders/${C}/close`, { to: 'cancelled' });
ok(qty(GREEN) === greenBefore + 2, 'restore is idempotent');
if (REGTEST) {
  await payInvoice(cInv); // pays what is left on the voided invoice
  await mine(2);
  await markInvoice(cInv, 'Settled');
  await waitFor(() => order(C).flag === 'needs_attention', 90_000, 'payment after cancel to be flagged');
} else {
  await mock(`/_set/${cInv}`, { status: 'Settled', additionalStatus: 'PaidLate' });
  await mock(`/_webhook/${cInv}`, {});
}
o = order(C);
ok(o.status === 'cancelled' && o.flag === 'needs_attention', 'payment after cancel → flagged, status untouched');

console.log('Expired order → reopen with a new invoice');
const X = 'EXM-20261121-7e7f7e7f';
siteCheckout(X, 'asleep@example.com', [[GREEN, 1, 12900]]);
const xStock = qty(GREEN);
await admin.post(`/admin/orders/${X}/invoice`, { shipping: '42.00' });
const xInv = order(X).btcpay_invoice_id;
await admin.post(`/admin/orders/${X}/close`, { to: 'expired' });
ok(order(X).status === 'expired' && qty(GREEN) === xStock + 1, 'the order is expired and its stock is back');
r = await admin.get(`/admin/orders/${X}`);
ok(r.text.includes('Reopen and send a new invoice') && r.text.includes('value="42.00"'), 'its page offers to reopen it, with the shipping quoted before');
await admin.post(`/admin/orders/${X}/reopen`, { shipping: '42.00' });
o = order(X);
ok(o.status === 'awaiting_payment' && o.flag === '' && o.btcpay_invoice_id !== xInv && o.invoice_total_cents === 17100 && qty(GREEN) === xStock, 'reopen creates a new invoice and reserves the stock again', JSON.stringify(o));
ok((await invoice(xInv)).status === 'Invalid', 'the previous invoice can no longer be paid');
r = await admin.get(`/admin/orders/${X}`);
ok(!r.text.includes('Reopen and send a new invoice'), 'an open order is not offered again');
await admin.post(`/admin/orders/${X}/close`, { to: 'cancelled' });

console.log('Missed webhook → cron');
const D = 'EXM-20261121-3a3b3c3d';
siteCheckout(D, 'cron@example.com', [[BLUE, 1, 7900]]);
await admin.post(`/admin/orders/${D}/invoice`, { shipping: '3.00' });
const dInv = order(D).btcpay_invoice_id;
if (REGTEST) {
  // Pause the store webhook first, so the invoice settles with no delivery at
  // all — the exact "BTCPay never called us" case the cron re-check covers.
  await webhookOn(false);
  await payInvoice(dInv);
  await mine(2);
  await waitFor(async () => (await invoice(dInv)).status === 'Settled', 90_000, 'the invoice to settle on-chain');
  await webhookOn(true);
} else {
  await mock(`/_set/${dInv}`, { status: 'Settled' });
}
sql(`UPDATE cms_order_meta SET invoice_checked_at = 0 WHERE order_id = '${D}'`);
for (let i = 0; i < 5 && order(D).status !== 'paid'; i++) { await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500); }
ok(order(D).status === 'paid', 'cron re-check marks it paid');

console.log('Ship');
await admin.post(`/admin/orders/${A}/ship`, { carrier: 'usps', tracking: '20450123456789', notify: '1' });
o = order(A);
ok(o.status === 'shipped' && o.tracking_number === '20450123456789', 'shipped (site status) with a tracking number');
ok(!!lastLink(`Order ${A} shipped with USPS`), 'shipping email sent');
await admin.post(`/admin/orders/${B}/ship`, { carrier: 'usps', tracking: '1' });
const E = 'EXM-20261121-4a4b4c4d';
siteCheckout(E, 'x@example.com', [[BLUE, 1, 7900]]);
await admin.post(`/admin/orders/${E}/ship`, { carrier: 'usps', tracking: '1' });
ok(order(E).status === 'reserved', 'unpaid order cannot be shipped');

console.log('Paid cancel + DM order');
const blueBefore = qty(BLUE);
await admin.post(`/admin/orders/${D}/close`, { to: 'cancelled', restock: '1' });
ok(order(D).status === 'cancelled' && qty(BLUE) === blueBefore + 1, 'paid order cancel with restock');
r = await admin.post('/admin/orders/new', { [`qty_${RED}`]: '2', name: 'DM Buyer', email: 'dm@example.com', country: 'Poland', next: 'paid' });
const dm = one(`SELECT o.*, m.source FROM orders o JOIN cms_order_meta m ON m.order_id = o.id WHERE buyer_email_idx = '${idx('dm@example.com')}'`);
ok(dm && /^EXM-\d{8}-[a-f0-9]{8}$/.test(dm.id) && dm.status === 'paid' && dm.source === 'admin', 'DM order via site reserveOrder, marked paid');
r = await admin.post('/admin/orders/new', { [`qty_${RED}`]: '150', name: 'Greedy', email: 'g@example.com', country: 'UA' });
ok((await admin.follow(r)).text.includes('Not enough stock'), 'DM order respects stock guard');

console.log('Stock page');
r = await admin.get('/admin/stock');
ok(r.status === 200 && r.text.includes('Poker Chip Set') && r.text.includes(`qty_${GREEN}`), 'stock page lists catalog');
const g = qty(GREEN);
await admin.post('/admin/stock', { [`qty_${GREEN}`]: String(g + 5) });
ok(qty(GREEN) === g + 5, 'stock edit saved');

console.log('Customer accounts');
const cu = new Browser();
r = await cu.post('/account/register', { email: 'buyer@example.com', password: 'a-very-long-password', first_name: 'Ivan', last_name: 'Petrenko' });
const firstReply = (await cu.follow(r)).text;
ok(r.loc === '/account/login' && !cu.jar.has('bp_sess'), 'register → told to check the inbox, not signed in yet');
// Signing up again with a registered email gives the very same answer (no enumeration).
const again = new Browser();
r = await again.post('/account/register', { email: 'buyer@example.com', password: 'another-long-password', first_name: 'X', last_name: 'Y' });
const secondReply = (await again.follow(r)).text;
const flashOf = (t) => (t.match(/class="flash[^"]*"[^>]*>([^<]*)/) || [])[1];
ok(r.loc === '/account/login' && flashOf(firstReply) && flashOf(firstReply) === flashOf(secondReply), 'a registered email gets the identical reply', `${flashOf(firstReply)} | ${flashOf(secondReply)}`);
ok(one(`SELECT COUNT(*) n FROM cms_customers WHERE email = '${idx('buyer@example.com')}'`).n === 1, 'no second account is created');
ok(/You already have an account at Example Mint/.test(fs.readFileSync(LOG, 'utf8')), 'the owner is emailed instead');
await cu.post('/account/login', { email: 'buyer@example.com', password: 'a-very-long-password' });
r = await cu.get('/account');
ok(r.text.includes('Confirm your email to see') && !r.text.includes(A), 'unverified account sees no orders');
const v = lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+');
const viaLink = new Browser();
r = await viaLink.get(pathOf(v));
ok(r.status === 200 && r.text.includes('Enter your password to confirm') && !viaLink.jar.has('bp_sess'), 'opening the link in another browser asks for the password (mail scanners use nothing up)');
const vt = new URL(v).searchParams.get('t');
r = await viaLink.post('/account/verify', { t: vt, password: 'not-the-password' });
ok(r.loc?.startsWith('/account/verify?t=') && !viaLink.jar.has('bp_sess') && one(`SELECT email_verified_at e FROM cms_customers WHERE email = '${idx('buyer@example.com')}'`).e === null,
  'pre-hijacking: without the account password the link confirms nothing (someone else may have registered this email)');
r = await viaLink.post('/account/verify', { t: vt, password: 'a-very-long-password' });
ok(r.loc === '/account' && viaLink.jar.has('bp_sess'), 'with the password, the confirmation link signs the owner in');
ok((await new Browser().get(pathOf(v))).loc === '/account', 'the link is single-use');
r = await cu.get('/account');
ok(r.text.includes(A), 'after verification, the site checkout order appears (matched by email)');
r = await cu.get(`/account/orders/${A}`);
ok(r.status === 200 && r.text.includes('Delivered') && r.text.includes('20450123456789'), 'order detail with tracking');
ok((await cu.get(`/account/orders/${B}`)).status === 404, "someone else's order → 404");
ok(JSON.parse((await cu.get('/api/cms/me')).text).address === null, '/me before saving an address');
await cu.post('/account/addresses', { name: 'Mina Adler', phone: '+15125550148', address: '120 Market Street', city: 'Austin', postal_code: '78701', country: 'United States', is_default: '1' });
await cu.post('/account/addresses', { name: 'Ivan P', address: 'Bahnhofstrasse 1', city: 'Zürich', postal_code: '8001', country: 'Switzerland' });
ok(one('SELECT COUNT(*) n FROM cms_addresses WHERE is_default = 1').n === 1, 'one default address');
const me = JSON.parse((await cu.get('/api/cms/me')).text);
ok(me.signedIn && me.address.address === '120 Market Street' && me.address.postalCode === '78701', '/api/cms/me returns default address for checkout prefill');
ok(JSON.parse((await new Browser().get('/api/cms/me')).text).signedIn === false, '/api/cms/me signed out');
const bad = new Browser();
for (let i = 0; i < 6; i++) await bad.post('/account/login', { email: 'buyer@example.com', password: 'wrong' });
ok((await bad.follow(await bad.post('/account/login', { email: 'buyer@example.com', password: 'a-very-long-password' }))).text.includes('Too many attempts'), 'login throttled');
await cu.post('/account/reset', { email: 'buyer@example.com' });
const rl = lastLink('http://localhost:8787/account/reset/[\\w-]+');
const rb = new Browser();
ok((await rb.post(pathOf(rl), { password: 'brand-new-password-1' })).loc === '/account', 'password reset works');
ok((await rb.post(pathOf(rl), { password: 'brand-new-password-2' })).loc === '/account/reset', 'reset link single-use');
ok((await cu.get('/account')).loc?.startsWith('/account/login'), 'reset ends old sessions');

// The test computes codes the way an authenticator app does.
const b32 = (str) => { let bits = 0, val = 0; const out = []; for (const ch of str.toUpperCase().replace(/[^A-Z2-7]/g, '')) { val = (val << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
const codeAt = (secret, step) => { const m = Buffer.alloc(8); m.writeUInt32BE(Math.floor(step / 2 ** 32), 0); m.writeUInt32BE(step >>> 0, 4); const h = crypto.createHmac('sha1', b32(secret)).update(m).digest(); const o = h[19] & 15; return String(((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6).padStart(6, '0'); };
const nowStep = () => Math.floor(Date.now() / 30000);

console.log('Customer authenticator app');
{
  const PW = 'brand-new-password-1';
  sql('DELETE FROM cms_login_attempts');
  const me = new Browser();
  await me.post('/account/login', { email: 'buyer@example.com', password: PW });
  ok(me.jar.has('bp_sess'), 'the shopper can sign in');
  const prof = (await me.get('/account/profile')).text;
  ok(prof.includes('Two-step sign-in') && prof.includes('/account/totp/setup'), 'Profile & security offers two-step sign-in');
  const setup = (await me.get('/account/totp/setup')).text;
  const secret = (setup.match(/class="mono" style="letter-spacing[^>]*>([A-Z2-7 ]+)</) || [])[1]?.replace(/ /g, '');
  ok(secret?.length === 32 && setup.includes('<svg'), 'setup shows a QR code and the key to type in');
  ok(one("SELECT secret FROM cms_customer_totp").secret.indexOf(secret) === -1, 'the secret is stored sealed');
  r = await me.post('/account/totp/enable', { code: codeAt(secret, nowStep()) });
  ok(one("SELECT COUNT(*) n FROM cms_customer_totp WHERE confirmed_at IS NOT NULL").n === 0, 'turning it on needs the password');
  r = await me.post('/account/totp/enable', { code: '000000', current: PW });
  ok(one("SELECT COUNT(*) n FROM cms_customer_totp WHERE confirmed_at IS NOT NULL").n === 0, 'a wrong code does not turn it on');
  const logLen = () => fs.readFileSync(LOG, 'utf8').length;
  const logFrom = (n) => fs.readFileSync(LOG, 'utf8').slice(n);
  const before0 = logLen();
  r = await me.post('/account/totp/enable', { code: codeAt(secret, nowStep()), current: PW });
  const codes = [...r.text.matchAll(/<li>([a-z2-7]{5}-[a-z2-7]{5})<\/li>/g)].map((x) => x[1]);
  ok(r.status === 200 && codes.length === 10 && r.headers.get('cache-control') === 'no-store', 'a right code turns it on and shows ten recovery codes once');
  await sleep(300);
  ok(/Security change on your/.test(logFrom(before0)) && /Two-step sign-in was turned on/.test(logFrom(before0)), 'the shopper is told, at their own address, that two-step was turned on');
  ok(!/otpauth:|abcde-fghij/.test(logFrom(before0)) && !codes.some((c) => logFrom(before0).includes(c)), 'the notice carries no code and no link');

  const login = async () => { const b = new Browser(); const x = await b.post('/account/login?next=/account/orders', { email: 'buyer@example.com', password: PW }); return { b, x }; };
  let { b, x } = await login();
  ok(x.loc?.startsWith('/account/login/code') && !b.jar.has('bp_sess') && (await b.get('/account')).loc?.startsWith('/account/login'), 'with it on, the right password alone does not sign in');
  ok((await b.get('/account/login/code')).text.includes('6-digit code'), 'the code step is shown');
  r = await b.post('/account/login/code', { code: '123456' });
  ok(!b.jar.has('bp_sess'), 'a wrong code is refused');
  const good = codeAt(secret, nowStep() + 1);
  r = await b.post('/account/login/code?next=/account/orders', { code: good });
  ok(b.jar.has('bp_sess') && r.loc === '/account/orders', 'the right code signs in and keeps the page they wanted');
  ({ b } = await login());
  await b.post('/account/login/code', { code: good });
  ok(!b.jar.has('bp_sess'), 'the same code is refused a second time');
  ok((await new Browser().get('/account/login/code')).loc === '/account/login', 'the code page is closed without the password step');
  ({ b } = await login());
  await b.post('/account/login/code', { code: codes[0] });
  ok(b.jar.has('bp_sess'), 'a recovery code signs in');
  ({ b } = await login());
  await b.post('/account/login/code', { code: codes[0] });
  ok(!b.jar.has('bp_sess'), '…and works only once');

  // The password reset email and the confirmation link are not the second factor.
  await me.post('/account/reset', { email: 'buyer@example.com' });
  const rl2 = lastLink('http://localhost:8787/account/reset/[\\w-]+');
  const rb2 = new Browser();
  r = await rb2.post(pathOf(rl2), { password: 'brand-new-password-3' });
  ok(r.loc === '/account/login' && !rb2.jar.has('bp_sess'), 'resetting the password does not sign in when two-step is on');
  ({ b, x } = await (async () => { const bb = new Browser(); const xx = await bb.post('/account/login', { email: 'buyer@example.com', password: 'brand-new-password-3' }); return { b: bb, x: xx }; })());
  ok(x.loc?.startsWith('/account/login/code'), 'the new password still needs the code');
  sql('DELETE FROM cms_login_attempts');
  const tok = 'verifytok0123456789abcdefABCDEF0123456789abcd';
  const crypto2 = await import('node:crypto');
  sql(`INSERT INTO cms_tokens(token_hash, kind, subject, expires_at) VALUES ('${crypto2.createHash('sha256').update(tok).digest('hex')}', 'verify', (SELECT id FROM cms_customers WHERE email = '${idx('buyer@example.com')}'), ${Date.now() + 3600000})`);
  const vb = new Browser();
  r = await vb.post('/account/verify', { t: tok, password: 'brand-new-password-3' });
  ok(!vb.jar.has('bp_sess'), 'confirming the email with the password does not sign in when two-step is on');

  // New codes and turning it off need the password.
  const PW2 = 'brand-new-password-3';
  const sess = new Browser();
  await sess.post('/account/login', { email: 'buyer@example.com', password: PW2 });
  await sess.post('/account/login/code', { code: codes[1] });
  ok(sess.jar.has('bp_sess'), 'a recovery code works after a password reset too');
  r = await sess.post('/account/totp/recovery', {});
  ok(!r.text.includes('new recovery codes'), 'new recovery codes need the password');
  r = await sess.post('/account/totp/recovery', { current: PW2 });
  const fresh = [...r.text.matchAll(/<li>([a-z2-7]{5}-[a-z2-7]{5})<\/li>/g)].map((m) => m[1]);
  ok(fresh.length === 10, 'new recovery codes are made with the password');
  ({ b } = await login());
  await b.post('/account/login/code', { code: codes[2] });
  ok(!b.jar.has('bp_sess'), 'the old codes stop working');
  r = await sess.post('/account/totp/disable', {});
  ok(one("SELECT COUNT(*) n FROM cms_customer_totp").n === 1, 'turning it off needs the password');
  r = await sess.post('/account/totp/disable', { current: PW2 });
  ok(one("SELECT COUNT(*) n FROM cms_customer_totp").n === 0 && one("SELECT COUNT(*) n FROM cms_customer_recovery").n === 0, 'with the password it is off, and the recovery codes are gone');
  sql('DELETE FROM cms_login_attempts');
  const plain = new Browser();
  await plain.post('/account/login', { email: 'buyer@example.com', password: PW2 });
  ok(plain.jar.has('bp_sess'), 'sign-in is back to the password alone');
  // Later tests sign in with the password the first reset test set.
  await plain.post('/account/password', { current: PW2, password: PW });
  sql('DELETE FROM cms_login_attempts');
  await rb.post('/account/login', { email: 'buyer@example.com', password: PW }); // `rb` is the session the next tests use
}

console.log('Shopper: email change, Buy again, order filters');
{
  const PW = 'brand-new-password-1';
  sql('DELETE FROM cms_login_attempts');
  const ec = new Browser();
  await ec.post('/account/login', { email: 'buyer@example.com', password: PW });
  r = await ec.get(`/account/orders/${A}`);
  ok(r.text.includes('data-buy-again='), 'an order of in-stock products offers Buy again');
  const pairs = (r.text.match(/data-buy-again="([^"]+)"/) || [])[1] || '';
  const againLines = JSON.parse(pairs.replace(/&quot;/g, '"'));
  ok(againLines.length > 0 && againLines.every((x) => /^[a-z0-9:-]+$/.test(x.slug) && x.quantity >= 1 && x.max >= x.quantity), 'its lines are items and quantities', pairs);
  ok((await ec.get('/account?show=open')).text.includes(A) && !(await ec.get('/account?show=done')).text.includes(A), 'a shipped, undelivered order is In progress');
  sql(`UPDATE cms_order_meta SET delivered_at = 1 WHERE order_id = '${A}'`);
  ok((await ec.get('/account?show=done')).text.includes(A) && !(await ec.get('/account?show=open')).text.includes(A), 'once delivered it moves to Delivered & closed');
  sql(`UPDATE cms_order_meta SET delivered_at = NULL WHERE order_id = '${A}'`);
  ok((await ec.get('/account?page=2')).text.includes('No orders here'), 'a page past the end is empty, not an error');
  ok((await ec.get('/account?show=bogus')).status === 200, 'an unknown filter falls back to All');

  r = await ec.post('/account/email', { email: 'buyer2@example.com', current: 'wrong-password-1' });
  ok(one('SELECT COUNT(*) n FROM cms_email_change').n === 0, 'a wrong password starts nothing');
  r = await ec.post('/account/email', { email: 'not-an-email', current: PW });
  ok(one('SELECT COUNT(*) n FROM cms_email_change').n === 0, 'an invalid address starts nothing');
  r = await ec.post('/account/email', { email: 'buyer@example.com', current: PW });
  ok(one('SELECT COUNT(*) n FROM cms_email_change').n === 0, 'the same address is refused');
  r = await ec.post('/account/email', { email: 'Buyer2@Example.com', current: PW });
  const link = lastLink('http://localhost:8787/account/email/confirm\\?t=[\\w-]+');
  ok(!!link && one('SELECT COUNT(*) n FROM cms_email_change').n === 1, 'the link goes to the new address');
  ok(/to=buyer2@example\.com subject="Confirm your new/.test(fs.readFileSync(LOG, 'utf8')) && /to=buyer@example\.com subject="Security change/.test(fs.readFileSync(LOG, 'utf8')), 'the new address gets the link and the old one a notice');
  ok(!one(`SELECT pii p FROM cms_email_change`).p.includes('buyer2'), 'the pending address is sealed at rest');
  ok(one(`SELECT COUNT(*) n FROM cms_customers WHERE email = '${idx('buyer@example.com')}'`).n === 1, 'nothing changed yet');
  r = await new Browser().get(pathOf(link));
  ok(r.loc?.startsWith('/account/login'), 'the link asks a signed-out visitor to sign in first');
  const other = new Browser();
  await other.post('/account/register', { email: 'other@example.com', password: 'other-long-password-1' });
  const ov = lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+');
  await other.post('/account/verify', { t: new URL(ov).searchParams.get('t'), password: 'other-long-password-1' });
  r = await other.get(pathOf(link));
  ok(r.loc === '/account/profile', 'another signed-in account cannot use the link');
  r = await ec.get(pathOf(link));
  ok(r.status === 200 && r.text.includes('buyer2@example.com') && r.text.includes('Confirm change'), 'GET only asks; it changes nothing (mail scanners)');
  ok(one(`SELECT COUNT(*) n FROM cms_customers WHERE email = '${idx('buyer@example.com')}'`).n === 1, '…still the old address');
  // An address that gets registered in the meantime cannot be taken.
  const t = new URL(link).searchParams.get('t');
  r = await ec.post('/account/email/confirm', { t });
  ok(r.loc === '/account/profile' && one(`SELECT COUNT(*) n FROM cms_customers WHERE email = '${idx('buyer2@example.com')}'`).n === 1, 'confirming changes the sign-in address');
  ok((await ec.post('/account/email/confirm', { t })).loc === '/account/profile' && one('SELECT COUNT(*) n FROM cms_email_change').n === 0, 'the link is single-use and the pending row is gone');
  const ob = new Browser();
  await ob.post('/account/login', { email: 'buyer2@example.com', password: PW });
  ok(ob.jar.has('bp_sess') && !(await (async () => { const x = new Browser(); await x.post('/account/login', { email: 'buyer@example.com', password: PW }); return x.jar.has('bp_sess'); })()), 'the new address signs in; the old one no longer does');
  ok((await ob.get('/account')).text.includes(A), 'orders placed under the old address stay in the history');
  ok(one(`SELECT email_verified_at e FROM cms_customers WHERE email = '${idx('buyer2@example.com')}'`).e !== null, 'the new address counts as verified (its owner opened the link)');
  // Taken address: same reply as a free one, nothing pending.
  const rf = await ob.follow(await ob.post('/account/email', { email: 'other@example.com', current: PW }));
  const rfree = await ob.follow(await ob.post('/account/email', { email: 'free-one@example.com', current: PW }));
  ok(flashOf(rf.text) && flashOf(rf.text) === flashOf(rfree.text), 'a taken address gets the identical reply as a free one', `${flashOf(rf.text)} | ${flashOf(rfree.text)}`);
  ok(one(`SELECT COUNT(*) n FROM cms_email_change`).n === 1, '…and only the free one is pending');
  // Back to the address the later tests use.
  await ob.post('/account/email', { email: 'buyer@example.com', current: PW });
  const back = lastLink('http://localhost:8787/account/email/confirm\\?t=[\\w-]+');
  await ob.post('/account/email/confirm', { t: new URL(back).searchParams.get('t') });
  sql('DELETE FROM cms_login_attempts');
  await rb.post('/account/login', { email: 'buyer@example.com', password: PW });
  ok((await rb.get('/account')).text.includes(A), 'changed back: the account is as before');
  sql("DELETE FROM cms_email_change");
}

console.log('Shopper data: download, delete, reset replies');
{
  sql('DELETE FROM cms_login_attempts');
  const lv = new Browser();
  const LPW = 'leaver-long-password-1';
  await lv.post('/account/register', { email: 'leaver@example.com', password: LPW, first_name: 'Lea', last_name: 'Ver' });
  const lvLink = lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+');
  await lv.post('/account/verify', { t: new URL(lvLink).searchParams.get('t'), password: LPW });
  await admin.post('/admin/orders/new', { [`qty_${RED}`]: '1', name: 'Lea Ver', email: 'leaver@example.com', country: 'Poland', next: 'paid' });
  await admin.post('/admin/orders/new', { [`qty_${RED}`]: '1', name: 'Lea Ver', email: 'leaver@example.com', country: 'Poland', next: 'paid' });
  const lids = [...new Set(sql(`SELECT id FROM orders WHERE buyer_email_idx = '${idx('leaver@example.com')}' ORDER BY created_at`).map?.((x) => x.id) ?? [])];
  ok(lids.length === 2, 'the shopper has two orders', String(lids.length));
  await admin.post(`/admin/orders/${lids[0]}/close`, { to: 'cancelled', restock: '1' });
  r = await lv.post('/account/data', { current: 'not-the-password-1' });
  ok(!/json/.test(r.headers.get('content-type') || ''), 'the data file needs the password');
  r = await lv.post('/account/data', { current: LPW });
  const dump = JSON.parse(r.text);
  ok(/attachment/.test(r.headers.get('content-disposition') || '') && dump.account.email === 'leaver@example.com' && dump.orders.length === 2 && dump.orders.some((o) => o.shipping_to?.name === 'Lea Ver') && !/password|hash/i.test(Object.keys(dump.account).join(',')), 'the data file holds the account, orders and shipping details, and no credentials');
  r = await lv.post('/account/delete', { current: 'not-the-password-1' });
  ok(one(`SELECT COUNT(*) n FROM cms_customers WHERE email = '${idx('leaver@example.com')}'`).n === 1, 'deleting needs the password');
  await lv.post('/account/delete', { current: LPW });
  ok(one(`SELECT COUNT(*) n FROM cms_customers WHERE email = '${idx('leaver@example.com')}'`).n === 0, 'the account is deleted');
  ok(one(`SELECT buyer_name n FROM orders WHERE id = '${lids[0]}'`).n === '[erased]', 'a finished (cancelled) order loses its buyer details at once');
  ok(one(`SELECT buyer_name n FROM orders WHERE id = '${lids[1]}'`).n !== '[erased]', 'an order still on its way keeps the address until it is delivered');
  // Reset replies: same answer, same work, for a registered and an unknown address.
  const b1 = new Browser(), b2 = new Browser();
  const rk = await b1.follow(await b1.post('/account/reset', { email: 'buyer@example.com' }));
  const ru = await b2.follow(await b2.post('/account/reset', { email: 'nobody-here@example.com' }));
  ok(flashOf(rk.text) === flashOf(ru.text) && one("SELECT COUNT(*) n FROM cms_tokens WHERE kind = 'reset_noop'").n >= 1, 'a reset request looks the same for an unknown address, and does the same work');
}

console.log('Customers admin');
r = await admin.get('/admin/customers');
ok(r.text.includes('late@example.com') && r.text.includes('buyer@example.com'), 'guest buyers + accounts listed');
ok((await admin.get(`/admin/customers/view?k=${idx('buyer@example.com')}`)).text.includes('Active'), 'customer view');

console.log('Newsletter');
const nl = new Browser();
await nl.post('/api/cms/newsletter', { email: 'fan@example.com' }, { headers: { referer: 'http://127.0.0.1:8787/account' } });
ok(one(`SELECT status FROM cms_subscribers WHERE email = '${idx('fan@example.com')}'`).status === 'pending', 'double opt-in');
const confirmUrl = lastLink('http://localhost:8787/account/newsletter/confirm\\?t=[\\w-]+');
await nl.get(pathOf(confirmUrl));
ok(one(`SELECT status FROM cms_subscribers WHERE email = '${idx('fan@example.com')}'`).status === 'pending', 'opening the confirm link alone does not subscribe');
await nl.post('/account/newsletter/confirm', { t: new URL(confirmUrl).searchParams.get('t') });
const sub = one(`SELECT * FROM cms_subscribers WHERE email = '${idx('fan@example.com')}'`);
ok(sub.status === 'subscribed', 'sending the confirm form subscribes');
await admin.post('/admin/newsletter/campaigns/new', { subject: 'Silver restock', body: 'Hi,\n\n**Silver rounds** are back.' });
const camp = one('SELECT * FROM cms_campaigns');
await admin.post(`/admin/newsletter/campaigns/${camp.id}/send`, {});
for (let i = 0; i < 5 && one('SELECT status FROM cms_campaigns').status !== 'sent'; i++) { await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500); }
ok(one('SELECT status FROM cms_campaigns').status === 'sent', 'campaign sent by cron');
r = await new Browser().req('POST', `/account/newsletter/unsubscribe?u=${encodeURIComponent(sub.unsub_token)}`, { form: { 'List-Unsubscribe': 'One-Click' }, origin: null });
ok(r.text === 'unsubscribed', 'one-click unsubscribe');

console.log('Customer segments');
r = await admin.get('/admin/customers/segments');
ok(r.status === 200 && r.text.includes('No segments yet'), 'segments page starts empty');
r = await admin.post('/admin/customers/segments/new', { name: 'Bad range', min_orders: '5', max_orders: '1' });
ok(r.status === 200 && r.text.includes('Minimum orders is above the maximum') && one('SELECT COUNT(*) n FROM customer_segments').n === 0, 'a contradictory segment is refused, not saved');
r = await admin.post('/admin/customers/segments/new', { name: 'Subscribers', newsletter: 'yes', evil: "1'; DROP TABLE orders; --" });
const seg = one('SELECT * FROM customer_segments');
ok(r.loc === `/admin/customers?segment=${seg.id}` && seg.filters === '{"newsletter":"yes"}', 'a segment saves only its known, validated filters', seg.filters);
r = await admin.post('/admin/customers/segments/new', { name: 'Buyers', min_orders: '1', countries: 'de, xx1' });
ok(one("SELECT filters f FROM customer_segments WHERE name = 'Buyers'").f === '{"min_orders":1,"countries":["DE"]}', 'countries are normalised');
r = await admin.get(`/admin/customers?segment=${seg.id}`);
ok(r.status === 200 && r.text.includes('Subscribers') && r.text.includes('subscribed') && !r.text.includes('late@example.com'), 'a segment lists only its people');
ok((await admin.get('/admin/customers?segment=nope')).status === 404, 'an unknown segment is a 404');
r = await admin.get('/admin/customers/segments');
ok(r.text.includes('Subscribers') && r.text.includes('Buyers'), 'segments are listed with their counts');
r = await admin.get(`/admin/customers/export.csv?segment=${seg.id}`);
ok(r.status === 200 && !r.text.includes('late@example.com'), 'a segment exports only its people');
ok(sql('SELECT subject FROM cms_pii_access').some((x) => x.subject.startsWith(`segment ${seg.id}`)), 'opening or exporting a segment is access-logged');
sql("UPDATE cms_subscribers SET status = 'subscribed' WHERE email = '" + idx('fan@example.com') + "'");
sql("INSERT INTO cms_subscribers(email, status, unsub_token, created_at, updated_at) VALUES ('" + 'f'.repeat(64) + "', 'subscribed', 'tok-other', 1, 1)");
await admin.post('/admin/newsletter/campaigns/new', { subject: 'Only buyers', body: 'Hi', segment_id: one("SELECT id FROM customer_segments WHERE name = 'Buyers'").id });
const sc = one("SELECT * FROM cms_campaigns WHERE subject = 'Only buyers'");
ok(sc.segment_id, 'a campaign can target a segment');
r = await admin.post('/admin/customers/segments/' + sc.segment_id + '/delete', {});
ok(r.loc === `/admin/customers/segments/${sc.segment_id}` && one('SELECT COUNT(*) n FROM customer_segments').n === 2, 'a segment a draft uses cannot be deleted');
await admin.post(`/admin/newsletter/campaigns/${sc.id}/send`, {});
const sent = sql(`SELECT email FROM cms_campaign_sends WHERE campaign_id = '${sc.id}'`);
ok(sent.length === 0 || sent.every((x) => x.email !== 'f'.repeat(64)), 'a segment campaign never reaches a subscriber outside the segment');
ok(one(`SELECT segment_name n FROM cms_campaigns WHERE id = '${sc.id}'`).n === 'Buyers', 'the segment name is kept on the campaign');
await admin.post(`/admin/customers/segments/${seg.id}/delete`, {});
ok(one('SELECT COUNT(*) n FROM customer_segments').n === 1, 'an unused segment can be deleted');
const segKeep = one('SELECT id FROM customer_segments').id;

console.log('Encryption at rest');
await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500); // seals rows the test wrote in the clear
const plainOrders = sql("SELECT id FROM orders WHERE buyer_email LIKE '%@%' OR buyer_address IS NOT NULL OR buyer_phone IS NOT NULL OR buyer_city IS NOT NULL");
ok(plainOrders.length === 0, 'no order keeps a readable email, address, phone or city', JSON.stringify(plainOrders));
ok(sql("SELECT id FROM orders WHERE buyer_email NOT IN ('[sealed]', '[erased]')").length === 0, "buyer_email holds only '[sealed]' or '[erased]'");
ok(sql("SELECT id FROM orders WHERE buyer_email = '[sealed]' AND (buyer_pii NOT LIKE 'enc:v1:%' OR length(buyer_email_idx) != 64)").length === 0, 'every sealed order has a blob and a blind index');
ok(sql("SELECT email FROM cms_customers").every((x) => /^[0-9a-f]{64}$/.test(x.email)), 'account emails are stored as blind indexes');
ok(sql("SELECT id FROM cms_customers WHERE first_name != '' OR last_name != '' OR phone != '' OR pii NOT LIKE 'enc:v1:%'").length === 0, 'account names and phones are sealed');
ok(sql("SELECT id FROM cms_addresses WHERE name != '' OR address != '' OR phone != '' OR city != '' OR pii NOT LIKE 'enc:v1:%'").length === 0, 'saved addresses are sealed');
ok(sql("SELECT email FROM cms_subscribers").every((x) => /^[0-9a-f]{64}$/.test(x.email)), 'newsletter emails are stored as blind indexes');
ok(sql("SELECT id FROM cms_order_events WHERE message LIKE '%@%'").length === 0, 'order history lines hold no email');
ok(sql("SELECT key FROM cms_login_attempts WHERE key LIKE '%@%'").length === 0, 'login throttle keys hold no email');
ok(sql("SELECT key FROM cms_login_attempts WHERE key LIKE '%127.0.0.1%' OR key LIKE '%::1%'").length === 0 && sql("SELECT key FROM cms_login_attempts WHERE key LIKE '%:ip:%'").every((x) => /:ip:[0-9a-f]{32}$/.test(x.key)), 'or IP address (keyed hashes)');
r = await admin.get(`/admin/orders/${C}`);
ok(r.status === 200 && r.text.includes('Mina Adler') && r.text.includes('120 Market Street'), 'admin still reads the order (opened in memory)');
ok((await admin.get(`/admin/customers/view?k=${idx('buyer@example.com')}`)).text.includes('buyer@example.com'), 'customer page opens the account email');
ok((await admin.get(`/admin/search?q=${encodeURIComponent('late@example.com')}`)).text.includes('EXM-'), 'search by exact email works through the blind index');
const blobC = one(`SELECT buyer_pii p FROM orders WHERE id = '${C}'`).p;
sql(`UPDATE orders SET buyer_pii = '${blobC}' WHERE id = '${D}'`);
const moved = await admin.get(`/admin/orders/${D}`);
ok(moved.status === 500 && !moved.text.includes('120 Market Street'), "a blob copied onto another order won't open");
sql(`UPDATE orders SET buyer_pii = NULL, buyer_email = '[erased]', buyer_name = '[erased]' WHERE id = '${D}'`);

const pc = JSON.parse((await new Browser().get('/api/cms/pii-check')).text);
ok(/^[0-9a-f]{8}$/.test(pc.seal) && pc.index === idx('example-mint-index-check').slice(0, 12), 'key fingerprints: seal key id + index check, no key material');

console.log('Privacy & retention');
const R = 'EXM-20261121-5a5b5c5d';
siteCheckout(R, 'guest@example.com', [[GREEN, 1, 12900]]);
r = await new Browser().get(guestLinkFor(R));
ok(r.status === 200 && r.text.includes('Austin, United States') && !r.text.includes('120 Market Street') && !r.text.includes('+15125550148')
  && !r.text.includes('guest@example.com') && r.text.includes('g***@e***.com'), 'guest link: city + country and a masked email only');
ok((await rb.get(`/account/orders/${A}`)).text.includes('120 Market Street'), 'signed-in owner sees the full address');
await admin.get(`/admin/orders/${A}`);
await admin.get('/admin/customers/export.csv');
const acts = sql('SELECT action, subject FROM cms_pii_access').map((x) => `${x.action} ${x.subject}`);
ok(acts.includes(`Viewed order ${A}`) && acts.some((a) => a.startsWith('Exported customers CSV')), 'order views and exports are logged');
ok(!acts.some((a) => a.includes('@')), 'access log holds no customer emails');

ok(one(`SELECT password_hash h FROM cms_customers WHERE email = '${idx('buyer@example.com')}'`).h.startsWith('pbkdf2p$'), 'new passwords are peppered');
const salt = crypto.randomBytes(16);
const legacy = `pbkdf2$100000$${salt.toString('hex')}$${crypto.pbkdf2Sync('old-password-123', salt, 100000, 32, 'sha256').toString('hex')}`;
sql(`UPDATE cms_customers SET password_hash = '${legacy}' WHERE email = '${idx('buyer@example.com')}'; DELETE FROM cms_login_attempts`);
ok((await new Browser().post('/account/login', { email: 'buyer@example.com', password: 'old-password-123' })).loc === '/account', 'a pre-pepper hash still logs in');
ok(one(`SELECT password_hash h FROM cms_customers WHERE email = '${idx('buyer@example.com')}'`).h.startsWith('pbkdf2p$'), '…and is re-hashed with the pepper');

const runCron = async () => { await fetch(`${W}/__scheduled?cron=23+*+*+*+*`); await sleep(1500); };
sql(`UPDATE cms_order_meta SET delivered_at = ${Date.now() - 40 * 86400000} WHERE order_id = '${A}'`);
sql(`UPDATE orders SET created_at = '${new Date(Date.now() - 5 * 86400000).toISOString()}' WHERE id = '${R}'`);
const g0 = qty(GREEN);
await runCron();
const a = order(A);
ok(a.buyer_email === '[erased]' && a.buyer_name === '[erased]' && a.buyer_address === null && a.buyer_phone === null, 'delivered 30+ days ago: name, address, phone and email erased');
ok(a.total_cents > 0 && a.buyer_country === 'United States', 'amounts and country stay');
ok(!sql(`SELECT message FROM cms_order_events WHERE order_id = '${A}'`).some((x) => x.message.includes('@')), "the order's history is scrubbed of the email");
ok((await rb.get('/account')).text.includes(A), "the erased order stays in its owner's account history");
const rr = order(R);
const rrMeta = one(`SELECT shipping_erased_at s, pii_erased_at p FROM cms_order_meta WHERE order_id = '${R}'`);
ok(rr.status === 'expired' && rr.buyer_email !== '[erased]' && rrMeta.s && !rrMeta.p && qty(GREEN) === g0 + 1,
  'unpaid requests expire after 48 hours by default; stock returns, shipping details go and the email is kept');
sql(`UPDATE cms_order_meta SET shipping_erased_at = ${Date.now() - 31 * 86400000} WHERE order_id = '${R}'`);
await runCron();
ok(order(R).buyer_email === '[erased]' && order(R).buyer_pii === null, '…and the email is erased 30 days after the order closed');
const R2 = 'EXM-20261121-6a6b6c6d';
siteCheckout(R2, 'hold@example.com', [[GREEN, 1, 12900]]);
sql(`UPDATE orders SET created_at = '${new Date(Date.now() - 5 * 86400000).toISOString()}' WHERE id = '${R2}'`);
await admin.post('/admin/settings/privacy', { reserved_expiry_hours: '0' });
await runCron();
ok(order(R2).status === 'reserved', 'reservation expiry can be turned off');
await admin.post('/admin/settings/privacy', { reserved_expiry_hours: '0', retain_delivered_days: '3650', retain_shipped_days: '0', retain_closed_contact_days: '99999', retain_expired_invoice_days: '7', retain_log_days: '365' });
const keepRows = Object.fromEntries(sql("SELECT key, value FROM cms_settings WHERE key LIKE 'retain_%'").map((x) => [x.key, x.value]));
ok(keepRows.retain_delivered_days === '3650' && keepRows.retain_shipped_days === '0' && keepRows.retain_closed_contact_days === '3650', 'retention periods are saved, clamped to ten years');
const pvPage = (await admin.get('/admin/settings/privacy')).text;
ok(pvPage.includes('3650 days after delivery') && pvPage.includes('kept until you erase them'), 'the privacy page describes the saved periods');
ok(sql("SELECT action FROM cms_pii_access WHERE action = 'Changed retention periods'").length === 1, 'changing them is written to the access log');
await admin.post('/admin/settings/privacy', { reserved_expiry_hours: '0', retain_delivered_days: '30', retain_shipped_days: '60', retain_closed_contact_days: '30', retain_expired_invoice_days: '7', retain_log_days: '365' });
ok(!(await admin.get('/admin/customers')).text.includes('[erased]'), 'erased buyers are not listed as customers');

console.log('Admin passkeys');
ok((await admin.get('/admin/settings/staff')).text.includes('Your passkeys'), 'staff page offers passkeys');
const opts = JSON.parse((await admin.req('POST', '/admin/settings/passkeys/options', { json: {} })).text);
ok(opts.rp?.id === 'localhost' && opts.challenge && opts.authenticatorSelection?.userVerification === 'required', 'registration options: RP = PUBLIC_URL host, user verification required');
const reeseId = one("SELECT id FROM cms_admins WHERE email = 'owner@example.com'").id;
sql(`INSERT INTO cms_admin_passkeys(id, admin_id, public_key, counter, transports, name, created_at) VALUES ('test-cred', '${reeseId}', 'AAAA', 0, '', 'Test key', ${Date.now()})`);
const two = new Browser();
r = await two.post('/admin/login', { email: 'owner@example.com', password: 'correct horse battery' });
ok(r.loc === '/admin/login/passkey' && !two.jar.has('bp_admin'), 'with a passkey registered, the right password alone does not sign in');
ok((await two.get('/admin')).loc === '/admin/login', '…and the admin stays closed');
ok((await two.get('/admin/login/passkey')).status === 200, 'the passkey step is shown');
const ao = JSON.parse((await two.req('POST', '/admin/login/passkey/options', { json: {} })).text);
ok(ao.allowCredentials?.[0]?.id === 'test-cred' && ao.userVerification === 'required', 'sign-in options list only that admin\'s passkeys');
r = await two.req('POST', '/admin/login/passkey/verify', { json: { response: { id: 'test-cred', rawId: 'test-cred', type: 'public-key', response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' }, clientExtensionResults: {} } } });
ok(r.status === 400 && !two.jar.has('bp_admin'), 'a forged assertion is refused');
ok((await new Browser().req('POST', '/admin/login/passkey/options', { json: {} })).status === 401, 'no password step, no passkey challenge');
sql('UPDATE cms_sessions SET confirmed_at = NULL'); // outside the 10-minute window
r = await admin.post('/admin/settings/passkeys/test-cred/delete', {});
ok(one("SELECT COUNT(*) n FROM cms_admin_passkeys WHERE id = 'test-cred'").n === 1, 'removing a passkey needs the password: the session alone is not enough');
r = await admin.post('/admin/settings/passkeys/test-cred/delete', { current: 'wrong password here' });
ok(one("SELECT COUNT(*) n FROM cms_admin_passkeys WHERE id = 'test-cred'").n === 1, '…and the right one');
r = await admin.post('/admin/settings/passkeys/test-cred/delete', { current: 'correct horse battery' });
ok(one("SELECT COUNT(*) n FROM cms_admin_passkeys WHERE id = 'test-cred'").n === 0, 'with the password, the passkey is removed');

console.log('Admin authenticator app');
{
  const PW = 'correct horse battery';

  const card = (await admin.get('/admin/settings/staff')).text;
  ok(card.includes('Authenticator app') && card.includes('/admin/settings/totp/setup'), 'the staff page offers an authenticator app');
  const setup = (await admin.get('/admin/settings/totp/setup')).text;
  const secret = (setup.match(/class="mono qr-key">([A-Z2-7 ]+)</) || [])[1]?.replace(/ /g, '');
  ok(secret?.length === 32 && setup.includes('<svg') && setup.includes('aria-label="Authenticator app setup code"') && !setup.includes('otpauth://'), 'setup shows a QR code and the key to type in, and no link that carries the secret as text');
  ok((await admin.get('/admin/settings/totp/setup')).text.includes(secret.replace(/(.{4})/g, '$1 ').trim()), 'reloading the setup page keeps the same secret');
  ok(one("SELECT secret FROM cms_admin_totp").secret.indexOf(secret) === -1, 'the secret is stored sealed');

  sql('UPDATE cms_sessions SET confirmed_at = NULL');
  r = await admin.post('/admin/settings/totp/enable', { code: codeAt(secret, nowStep()) });
  ok(one("SELECT COUNT(*) n FROM cms_admin_totp WHERE confirmed_at IS NOT NULL").n === 0, 'turning it on needs the password');
  r = await admin.post('/admin/settings/totp/enable', { code: '000000', current: PW });
  ok(one("SELECT COUNT(*) n FROM cms_admin_totp WHERE confirmed_at IS NOT NULL").n === 0, 'a wrong code does not turn it on');
  r = await admin.post('/admin/settings/totp/enable', { code: codeAt(secret, nowStep()), current: PW });
  const codes = [...r.text.matchAll(/<li>([a-z2-7]{5}-[a-z2-7]{5})<\/li>/g)].map((x) => x[1]);
  ok(r.status === 200 && codes.length === 10 && r.headers.get('cache-control') === 'no-store', 'a right code turns it on and shows ten recovery codes once, uncached');
  ok(!(await admin.get('/admin/settings/staff')).text.includes(codes[0]) && one("SELECT COUNT(*) n FROM cms_admin_recovery WHERE owner_id = (SELECT id FROM cms_admins WHERE email = 'owner@example.com')").n === 10, 'the codes are not shown again');

  const login = async () => { const b = new Browser(); const x = await b.post('/admin/login', { email: 'owner@example.com', password: PW }); return { b, x }; };
  let { b: t1, x } = await login();
  ok(x.loc === '/admin/login/code' && !t1.jar.has('bp_admin') && (await t1.get('/admin')).loc === '/admin/login', 'with it on, the right password alone does not sign in');
  ok((await t1.get('/admin/login/code')).text.includes('Enter your code'), 'the code step is shown');
  r = await t1.post('/admin/login/code', { code: '123456' });
  ok(r.loc === '/admin/login/code' && !t1.jar.has('bp_admin'), 'a wrong code is refused');
  const good = codeAt(secret, nowStep() + 1); // the next step, so it was not used while turning it on
  r = await t1.post('/admin/login/code', { code: good });
  ok(r.loc === '/admin' && t1.jar.has('bp_admin'), 'the right code signs in');
  ({ b: t1, x } = await login());
  r = await t1.post('/admin/login/code', { code: good });
  ok(r.loc === '/admin/login/code' && !t1.jar.has('bp_admin'), 'the same code is refused a second time');
  ok((await new Browser().get('/admin/login/code')).loc === '/admin/login', 'the code page is closed without the password step');
  r = await t1.post('/admin/login/code', { code: codes[0] });
  ok(r.loc === '/admin' && t1.jar.has('bp_admin'), 'a recovery code signs in');
  ({ b: t1, x } = await login());
  r = await t1.post('/admin/login/code', { code: codes[0] });
  ok(!t1.jar.has('bp_admin'), 'and works only once');
  r = await t1.post('/admin/login/code', { code: codes[1].toUpperCase() });
  ok(t1.jar.has('bp_admin'), 'recovery codes ignore case');

  sql('UPDATE cms_sessions SET confirmed_at = NULL'); // outside the 10-minute window
  r = await admin.post('/admin/settings/totp/recovery', {});
  ok(!r.text.includes('Your new recovery codes'), 'new recovery codes need the password');
  r = await admin.post('/admin/settings/totp/recovery', { current: PW });
  const fresh = [...r.text.matchAll(/<li>([a-z2-7]{5}-[a-z2-7]{5})<\/li>/g)].map((m) => m[1]);
  ok(fresh.length === 10 && fresh[0] !== codes[2], 'new recovery codes are made with the password');
  ({ b: t1 } = await login());
  await t1.post('/admin/login/code', { code: codes[2] });
  ok(!t1.jar.has('bp_admin'), 'the old codes stop working');

  // Too many wrong codes lock the step.
  ({ b: t1 } = await login());
  for (let i = 0; i < 7; i++) await t1.post('/admin/login/code', { code: '654321' });
  r = await t1.post('/admin/login/code', { code: fresh[3] });
  ok(!t1.jar.has('bp_admin'), 'repeated wrong codes lock the step, even for a right code');
  sql("DELETE FROM cms_login_attempts");

  // With a passkey too, the passkey page offers the code as a choice.
  sql(`INSERT INTO cms_admin_passkeys(id, admin_id, public_key, counter, transports, name, created_at) VALUES ('totp-pk', (SELECT id FROM cms_admins WHERE email = 'owner@example.com'), 'AAAA', 0, '', 'K', ${Date.now()})`);
  ({ b: t1, x } = await login());
  ok(x.loc === '/admin/login/passkey' && (await t1.get('/admin/login/passkey')).text.includes('/admin/login/code') && (await t1.get('/admin/login/code')).text.includes('/admin/login/passkey'), 'with a passkey and a code, each step links to the other');
  sql("DELETE FROM cms_admin_passkeys WHERE id = 'totp-pk'");

  sql('UPDATE cms_sessions SET confirmed_at = NULL'); // outside the 10-minute window
  r = await admin.post('/admin/settings/totp/disable', {});
  ok(one("SELECT COUNT(*) n FROM cms_admin_totp").n === 1, 'turning it off needs the password');
  r = await admin.post('/admin/settings/totp/disable', { current: PW });
  ok(one("SELECT COUNT(*) n FROM cms_admin_totp").n === 0 && one("SELECT COUNT(*) n FROM cms_admin_recovery").n === 0, 'with the password it is off, and the recovery codes are gone');
  ({ x } = await login());
  ok(x.loc === '/admin', 'sign-in is back to the password alone');
  ok(one("SELECT COUNT(*) n FROM cms_pii_access WHERE action LIKE '%authenticator app%'").n === 2, 'turning it on and off is in the access log');
}

console.log('Integration keys in Settings');
{
  const BOT = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
  const page0 = (await admin.get('/admin/settings/notifications')).text;
  ok(page0.includes('Telegram alerts') && page0.includes('name="TELEGRAM_BOT_TOKEN"') && page0.includes('type="password"'), 'the owner sees the key inputs, as secret fields');
  ok(page0.includes('Email</h3>') && page0.includes('Order alerts</h3>') && page0.includes('Parcel tracking and labels</h3>'), 'keys are grouped in three categories: Email, Order alerts, Parcel tracking');
  ok((page0.match(/name="current"/g) ?? []).length === 2 && page0.includes('Confirm with your password') && page0.includes('confirm-box'), 'one password confirmation covers every key (plus the sender form), in a highlighted box');
  sql('UPDATE cms_sessions SET confirmed_at = NULL'); // outside the 10-minute window
  r = await admin.post('/admin/settings/integrations/telegram', { TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: '-1007654321098' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets").n === 0, 'saving needs the password');
  r = await admin.post('/admin/settings/integrations/telegram', { TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: '-1007654321098', current: 'wrong password here' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets").n === 0, '…and the right one');
  r = await admin.post('/admin/settings/integrations/telegram', { TELEGRAM_BOT_TOKEN: 'not-a-token', TELEGRAM_CHAT_ID: '-1007654321098', current: 'correct horse battery' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets").n === 0, 'a malformed key is refused and nothing is stored');
  r = await admin.post('/admin/settings/integrations/telegram', { TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: '-1007654321098', current: 'correct horse battery' });
  const rows = one("SELECT group_concat(name) names, group_concat(value) vals FROM integration_secrets");
  ok(rows.names.split(',').sort().join() === 'TELEGRAM_BOT_TOKEN,TELEGRAM_CHAT_ID' && !rows.vals.includes(BOT) && !rows.vals.includes('1007654321098'), 'saved keys are stored encrypted, not in the clear');
  const page1 = (await admin.get('/admin/settings/notifications')).text;
  ok(!page1.includes(BOT) && !page1.includes('AAHdqTcv') && !page1.includes('1007654321098') && page1.includes('Saved here'), 'no page shows a saved key back');
  ok(/fw-6">Telegram alerts<\/span>[\s\S]{0,120}Connected/.test(page1), 'the integration now shows as connected');
  ok(one("SELECT COUNT(*) n FROM cms_pii_access WHERE action = 'Changed integration keys'").n === 1 && !JSON.stringify(one("SELECT group_concat(subject) s FROM cms_pii_access")).includes(BOT), 'the change is in the access log, without the key');
  r = await admin.post('/admin/settings/integrations/nope', { current: 'correct horse battery' });
  ok(r.status === 403, 'an unknown integration is refused');
  r = await admin.post('/admin/settings/integrations/telegram', { clear_TELEGRAM_BOT_TOKEN: '1', clear_TELEGRAM_CHAT_ID: '1', current: 'correct horse battery' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets").n === 0 && !/fw-6">Telegram alerts<\/span>[\s\S]{0,120}Connected/.test((await admin.get('/admin/settings/notifications')).text), 'removing the saved values disconnects it again');
  r = await admin.post('/admin/settings/integrations/email', { RESEND_API_KEY: 're_testkey1234567890', current: 'correct horse battery' });
  ok(/fw-6">Email \(Resend\)<\/span>[\s\S]{0,120}Connected/.test((await admin.get('/admin/settings/notifications')).text), 'a saved Resend key alone shows Email as connected (the signing secret is optional)');
  await admin.post('/admin/settings/integrations/email', { clear_RESEND_API_KEY: '1', current: 'correct horse battery' });
  ok(page0.includes('name="DHL_API_KEY"') && page0.includes('name="UKRPOSHTA_BEARER"') && page0.includes('name="NP_API_KEY"') && page0.includes('InPost needs no key'), 'each parcel carrier has its own key card, and InPost says it needs none');
  r = await admin.post('/admin/settings/integrations/dhl', { DHL_API_KEY: 'too short', current: 'correct horse battery' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets").n === 0, 'a malformed DHL key is refused');
  await admin.post('/admin/settings/integrations/dhl', { DHL_API_KEY: 'AbCdEf0123456789AbCdEf0123456789', current: 'correct horse battery' });
  ok(one("SELECT group_concat(name) n FROM integration_secrets").n === 'DHL_API_KEY' && !(await admin.get('/admin/settings/notifications')).text.includes('AbCdEf0123456789'), 'a DHL key is saved encrypted and not shown back');
  await admin.post('/admin/settings/integrations/dhl', { clear_DHL_API_KEY: '1', current: 'correct horse battery' });
  // The page posts every key at once, with one password.
  sql('UPDATE cms_sessions SET confirmed_at = NULL'); // outside the 10-minute window
  r = await admin.post('/admin/settings/integrations', { DHL_API_KEY: 'AbCdEf0123456789AbCdEf0123456789', TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: '-1007654321098' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets").n === 0, 'the combined form needs the password too');
  r = await admin.post('/admin/settings/integrations', { DHL_API_KEY: 'AbCdEf0123456789AbCdEf0123456789', TELEGRAM_BOT_TOKEN: 'not-a-token', TELEGRAM_CHAT_ID: '-1007654321098', current: 'correct horse battery' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets").n === 0, 'one bad key in the combined form saves nothing');
  await admin.post('/admin/settings/integrations', { DHL_API_KEY: 'AbCdEf0123456789AbCdEf0123456789', TELEGRAM_BOT_TOKEN: BOT, TELEGRAM_CHAT_ID: '-1007654321098', current: 'correct horse battery' });
  ok(one("SELECT group_concat(name) n FROM integration_secrets").n.split(',').sort().join() === 'DHL_API_KEY,TELEGRAM_BOT_TOKEN,TELEGRAM_CHAT_ID', 'the combined form saves keys from several categories at once');
  await admin.post('/admin/settings/integrations', { clear_DHL_API_KEY: '1', clear_TELEGRAM_BOT_TOKEN: '1', clear_TELEGRAM_CHAT_ID: '1', current: 'correct horse battery' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets").n === 0, 'and removes them together');
}

console.log('Products CSV');
{
  r = await admin.get('/admin/products/export.csv');
  ok(r.status === 200 && /text\/csv/.test(r.headers.get('content-type')) && r.text.startsWith('handle,title,status') && r.text.includes('silver-bar-1oz,Silver Bar 1 oz,active,'), 'the export is a CSV with a row per product');
  ok((await new Browser().get('/admin/products/export.csv')).loc === '/admin/login' && (await new Browser().get('/admin/products/import')).loc === '/admin/login', 'export and import need a staff login');
  const upload = async (text, name = 'p.csv') => { const fd = new FormData(); fd.append('file', new Blob([text], { type: 'text/csv' }), name); return admin.multipart('/admin/products/import', fd); };
  const COLS = 'handle,title,status,description,price,quantity,weight_g,option1_name,option1_value\r\n';
  r = await upload(COLS + 'csv-coin,CSV coin,active,Imported,12.50,7,30,,\r\n' + 'csv-chip,CSV chip,draft,,10.00,3,,Finish,Proof\r\n' + 'csv-chip,,,,11.00,4,,Finish,Matte\r\n');
  ok(r.status === 200 && r.text.includes('Review the import') && r.text.includes('<b>2</b> product') && r.text.includes('csv-coin') && r.text.includes('name="csv"'), 'a valid file shows a review with counts, and saves nothing yet');
  ok(!one("SELECT COUNT(*) n FROM products WHERE slug = 'csv-coin'").n, 'nothing is written by the preview');
  const csvText = r.text.match(/<textarea name="csv"[^>]*>([\s\S]*?)<\/textarea>/)[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  r = await admin.post('/admin/products/import/apply', { csv: csvText });
  ok(r.loc === '/admin/products', 'applying redirects back to the products');
  const cc = one("SELECT slug, name, price_cents, status, weight_g FROM products WHERE slug = 'csv-coin'");
  ok(cc && cc.name === 'CSV coin' && cc.price_cents === 1250 && cc.status === 'active' && cc.weight_g === 30 && one("SELECT qty FROM stock WHERE slug = 'csv-coin'").qty === 7, 'the product is created with its stock');
  ok(one("SELECT COUNT(*) n FROM product_variants WHERE product_slug = 'csv-chip'").n === 2 && one("SELECT SUM(qty) n FROM stock WHERE slug LIKE 'csv-chip:%'").n === 7, 'its variants and their stock are created');
  ok((await new Browser().get('/shop/csv-coin')).status === 200 && (await new Browser().get('/shop/csv-chip')).status === 404, 'an active imported product is in the shop; a draft is not');
  r = await upload(COLS + 'csv-coin,,,,abc,,,,\r\n' + 'Bad Handle,X,,,1.00,,,,\r\n');
  ok(r.status === 200 && r.text.includes('Nothing was imported') && r.text.includes('not a price') && r.text.includes('not a valid handle') && !r.text.includes('name="csv"'), 'a bad file lists its problems by line and offers no way to apply');
  r = await upload('not,really\r\n1,2\r\n');
  ok(r.text.includes('Nothing was imported') && r.text.includes('handle'), 'a file without a handle column is refused');
  r = await upload(new Uint8Array([0xff, 0xfe, 0x00, 0x62]));
  ok(r.text.includes('not UTF-8'), 'a file that is not UTF-8 is refused');
  r = await admin.post('/admin/products/import/apply', { csv: 'handle,title,price\r\nok-new,Ok new,1.00\r\nbad slug,Z,1.00\r\n' });
  ok(r.loc === '/admin/products/import' && !one("SELECT COUNT(*) n FROM products WHERE slug = 'ok-new'").n, 'apply re-checks the file: a tampered or stale one writes nothing');
  r = await admin.get('/admin/products/import-template.csv');
  ok(r.status === 200 && r.text.startsWith('handle,title,status') && r.text.includes('example-chip'), 'a template is offered');
  ok((await admin.get('/admin/products/import')).text.includes('How the file works'), 'the import page explains the format');
}

console.log('Products admin');
r = await admin.get('/admin/products');
ok(r.status === 200 && r.text.includes('Silver Bar 1 oz') && r.text.includes('Add product'), 'products page lists the seeded catalog');
const newProduct = { name: 'Test Coin', slug: 'test-coin', price: '12.50', status: 'draft', sort: '9', mintage: '21', weight: '310', description: 'First paragraph.\n\nSecond paragraph.', specs: 'Metal: Copper\nSize: 30 mm' };
r = await admin.post('/admin/products/new', newProduct);
ok(r.loc === '/admin/products/test-coin', 'creating a product opens its page');
let tc = one("SELECT * FROM products WHERE slug = 'test-coin'");
ok(tc && tc.price_cents === 1250 && tc.status === 'draft' && tc.mintage === 21 && tc.weight_g === 310 && JSON.parse(tc.specs).length === 2, 'price, status, mintage, weight and specs are stored');
ok((await admin.get('/admin/products/test-coin')).text.includes('name="weight" value="310"'), 'the edit form prefills the weight');
ok(one("SELECT qty FROM stock WHERE slug = 'test-coin'")?.qty === 0, 'a new product gets a stock row at 0');
r = await admin.post('/admin/products/new', { ...newProduct, slug: 'checkout' });
ok(r.status === 200 && r.text.includes('reserved') && !one("SELECT slug FROM products WHERE slug = 'checkout'"), 'storefront route names are refused as URL names');
r = await admin.post('/admin/products/new', { ...newProduct, name: 'Dup' });
ok(r.loc === '/admin/products/new' && one("SELECT name FROM products WHERE slug = 'test-coin'").name === 'Test Coin', 'a taken URL name is refused, the existing product is untouched');
{
  // Priced in BTC: stored in sats, shown as BTC in the form and the list, whatever the rate.
  r = await admin.post('/admin/products/new', { ...newProduct, slug: 'btc-coin', name: 'BTC Coin', price: '0.0042', price_unit: 'btc' });
  const bc = one("SELECT price_cents, price_unit FROM products WHERE slug = 'btc-coin'");
  ok(r.loc === '/admin/products/btc-coin' && bc?.price_cents === 420000 && bc?.price_unit === 'btc', 'a product priced in BTC stores its price in sats');
  const bf = await admin.get('/admin/products/btc-coin');
  ok(bf.text.includes('name="price" value="0.0042"') && /<option value="btc" selected/.test(bf.text), 'the edit form shows the BTC price and BTC selected');
  ok((await admin.get('/admin/products')).text.includes('0.0042 BTC'), 'the product list shows the BTC price');
  r = await admin.post('/admin/products/new', { ...newProduct, slug: 'btc-bad', name: 'BTC Bad', price: '0.000000001', price_unit: 'btc' });
  ok(!one("SELECT slug FROM products WHERE slug = 'btc-bad'"), 'a BTC price with more than 8 decimals is refused');
  sql("DELETE FROM stock WHERE slug = 'btc-coin'"); sql("DELETE FROM products WHERE slug = 'btc-coin'");
}
r = await admin.post('/admin/products/new', { ...newProduct, slug: 'bad-price', price: '12,5x' });
ok(r.status === 200 && !one("SELECT slug FROM products WHERE slug = 'bad-price'"), 'a bad price is refused');
ok((await new Browser().get('/shop/test-coin')).status === 404, 'a draft is not in the shop');
ok(!(await new Browser().get('/shop')).text.includes('Test Coin'), 'a draft is not listed');
r = await new Browser().post('/admin/products/new', { ...newProduct, slug: 'anon' });
ok(r.status !== 303 && !one("SELECT slug FROM products WHERE slug = 'anon'"), 'signed-out visitors cannot create products');

const png = fs.readFileSync('public/products/gold-chip.png');
let fd = new FormData();
fd.append('photos', new Blob([png], { type: 'image/png' }), 'coin.png');
fd.append('photos', new Blob([png], { type: 'image/png' }), 'coin-back.png');
r = await admin.multipart('/admin/products/test-coin/images', fd);
let imgs = JSON.parse(one("SELECT images FROM products WHERE slug = 'test-coin'").images);
ok(r.loc === '/admin/products/test-coin' && imgs.length === 2 && imgs.every((x) => /^media:products\/test-coin\/[a-f0-9]{16}\.png$/.test(x)), 'photos upload to R2 as typed references');
let media = await fetch(`${W}/media/${imgs[0].slice(6)}`);
const mediaBytes = Buffer.from(await media.arrayBuffer());
{
  const sized = await fetch(`${W}/media/${imgs[0].slice(6)}?w=640`, { headers: { accept: 'image/webp' } });
  ok(sized.status === 200 && Buffer.from(await sized.arrayBuffer()).equals(png), 'images: a resize request without the IMAGES binding serves the original');
  ok((await fetch(`${W}/media/${imgs[0].slice(6)}?w=abc`)).status === 200, 'images: a bad width is ignored, not an error');
}
ok(media.status === 200 && media.headers.get('content-type') === 'image/png' && /sandbox/.test(media.headers.get('content-security-policy') || '') && mediaBytes.equals(png), 'an upload is served back byte for byte, as an image, sandboxed');
fd = new FormData();
fd.append('photos', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/png' }), 'evil.png');
r = await admin.multipart('/admin/products/test-coin/images', fd);
ok(JSON.parse(one("SELECT images FROM products WHERE slug = 'test-coin'").images).length === 2 && (await admin.follow(r)).text.includes('is not a PNG'), 'an SVG/HTML file renamed .png is refused');
fd = new FormData();
fd.append('photos', new Blob([png, Buffer.alloc(33 * 1024 * 1024)], { type: 'image/png' }), 'huge.png');
r = await admin.multipart('/admin/products/test-coin/images', fd);
ok(JSON.parse(one("SELECT images FROM products WHERE slug = 'test-coin'").images).length === 2 && (await admin.follow(r)).text.includes('32 MB at a time'), 'an upload over 32 MB is refused before it is read');
ok((await fetch(`${W}/media/products/test-coin/..%2F..%2Fsecret`)).status === 404 && (await fetch(`${W}/media/x.png`)).status === 404, 'only well-formed media keys are served');
r = await admin.post('/admin/products/test-coin/images/main', { ref: imgs[1] });
ok(JSON.parse(one("SELECT images FROM products WHERE slug = 'test-coin'").images)[0] === imgs[1], 'any photo can be made the main one');
r = await admin.post('/admin/products/test-coin/images/remove', { ref: imgs[0] });
ok(JSON.parse(one("SELECT images FROM products WHERE slug = 'test-coin'").images).length === 1 && (await fetch(`${W}/media/${imgs[0].slice(6)}`)).status === 404, 'removing a photo deletes it from R2');
r = await admin.post('/admin/products/test-coin', { ...newProduct, price: '13.00', status: 'active' });
ok(one("SELECT price_cents, status FROM products WHERE slug = 'test-coin'").price_cents === 1300, 'edits save (price, status)');
sql("UPDATE stock SET qty = 5 WHERE slug = 'test-coin'");

console.log('Storefront');
const visitor = new Browser();
r = await visitor.get('/shop/test-coin');
ok(r.status === 200 && r.text.includes('€13.00') && r.text.includes('Copper') && r.text.includes('Second paragraph.') && r.text.includes(`/media/products/test-coin/`), 'an active product has its page: price, specs, description, photo');
ok(/srcset="\/media\/products\/test-coin\/[a-f0-9]{16}\.png\?w=320 320w/.test(r.text) && /alt="Test Coin[^"]*"/.test(r.text), 'images: the product page offers several sizes and the main photo has alt text');
ok(!r.headers.get('x-robots-tag'), 'shop pages are indexable');
ok((await admin.get('/admin')).headers.get('x-robots-tag')?.includes('noindex'), 'admin pages are not');
ok((await visitor.get('/shop')).text.includes('Test Coin') && (await visitor.get('/')).text.includes('Test Coin'), 'it is listed on the shop and home pages');
ok((await visitor.get('/sitemap.xml')).text.includes('/shop/test-coin'), 'and in the sitemap');
for (const p of ['/', '/shop', '/shop/silver-bar-1oz', '/shop/cart', '/shop/checkout', '/shop/order/received', '/pay-with-bitcoin', '/robots.txt', '/js/shop.js', '/brand/logo.svg']) {
  const x = await visitor.get(p);
  ok(x.status === 200, `GET ${p}`);
  strictCsp(x, p);
}
cspCheck('storefront pages');
ok((await visitor.get('/shop/no-such-thing')).status === 404, 'unknown product: 404');
{
  const pp = await visitor.get(`/shop/${WHITE}`);
  ok(pp.text.includes('You may also like') && pp.text.includes('href="/shop/silver-round"') && !pp.text.includes(`<a class="p-card" href="/shop/${WHITE}"`), 'product page: related products are offered (similar price here), never the product itself');
  ok(/<section id="s-product-recommendations" class="t-section t-products related[^"]*"[^>]*>\s*<div class="t-wrap">/.test(pp.text), 'product page: related products are a theme section inside the page-width wrapper');
}
r = await visitor.get('/shop/cart');
ok(r.text.includes('Cart status') && r.text.includes('Why shop with us') && r.text.includes('Checked before shipping') && r.text.includes('<span>Total</span>'), 'cart page: status card, summary, and the configured "Why shop with us" items');
ok(r.text.includes('id="cart-code"') && r.text.includes('id="cart-code-apply"') && r.text.includes('id="cart-code-tag"'), 'cart page: has a discount code field');
{
  const vm = await import('node:vm');
  let parsed = true; try { new vm.Script((await visitor.get('/js/shop.js')).text); } catch (e) { parsed = String(e); }
  ok(parsed === true && (await visitor.get('/js/shop.js')).text.includes("'cart-code-apply'"), 'storefront script parses and wires the cart code', String(parsed));
}
r = await visitor.get('/shop/checkout');
ok(r.text.includes('<h1>Checkout</h1>') && !r.text.includes('Send an order request</h1>') && r.text.includes('Check that you are a person') && r.text.includes('Approximate. The invoiced BTC amount') && !r.text.includes('id="f-ack-optional"'), 'checkout page: person check, estimate note, optional ack off unless configured');
// Checkout checks Origin against the request's own host (core/http.ts), as a browser on 127.0.0.1 would send.
const checkout = (json, origin = W) => visitor.req('POST', '/api/cms/orders', { json, origin });

const shopOrder = (over = {}) => ({
  lines: [{ slug: 'test-coin', qty: 2 }],
  buyer: { name: 'Shop Buyer', email: 'shopper@example.com', country: 'Germany', address: '1 Hauptstrasse', city: 'Berlin', postalCode: '10115', phone: '+49 30 1' },
  acks: { payInvoicedAmount: true, readPayPage: true },
  turnstileToken: '', website: '', ...over,
});
r = await checkout(shopOrder({ lines: [{ slug: 'test-coin', qty: 2, priceCents: 1 }], lang: 'fr' }));
const placed = JSON.parse(r.text);
const so = placed.orderId ? order(placed.orderId) : null;
ok(so?.lang === 'fr', 'the order keeps the language of the checkout page', so?.lang);
ok(r.status === 201 && so && so.total_cents === 2600 && so.status === 'awaiting_payment' && so.shipping_cents === 2500 && so.btcpay_invoice_id && placed.checkoutUrl && so.buyer_name === '[sealed]' && so.currency === 'EUR', 'checkout: order priced from the products table, buyer sealed, BTCPay invoice opened', r.text);
ok(qty('test-coin') === 3, 'checkout holds the stock');
r = await visitor.get(`/api/cms/orders/${placed.orderId}/summary?t=${encodeURIComponent(placed.receiptToken)}`);
const summ = JSON.parse(r.text);
ok(r.status === 200 && summ.lines?.[0]?.name === 'Test Coin' && summ.totalCents === 2600 && !r.text.includes('Shop Buyer'), 'the order summary works with the receipt token and shows no buyer data');
ok((await visitor.get(`/api/cms/orders/${placed.orderId}/summary?t=wrong`)).status === 404, 'and refuses a wrong token');
ok((await checkout(shopOrder(), 'https://evil.example')).status === 403, 'checkout refuses another origin');
ok((await checkout(shopOrder({ lines: [{ slug: 'test-coin', qty: 4 }], buyer: { ...shopOrder().buyer, email: 'other@example.com' } }))).status === 409 && qty('test-coin') === 3, 'checkout refuses more than is in stock, holding nothing');
r = await admin.post('/admin/products/test-coin/delete', {});
ok(one("SELECT slug FROM products WHERE slug = 'test-coin'") && (await admin.follow(r)).text.includes('can only be archived'), 'a product with orders cannot be deleted');
await admin.post('/admin/products/test-coin', { ...newProduct, price: '13.00', status: 'archived' });
ok((await visitor.get('/shop/test-coin')).status === 404, 'an archived product leaves the shop');
r = await checkout(shopOrder({ buyer: { ...shopOrder().buyer, email: 'late@example.com' } }));
ok(r.status === 400 && JSON.parse(r.text).field === 'lines.slug', 'and cannot be ordered');
ok((await admin.get(`/admin/orders/${placed.orderId}`)).text.includes('Test Coin'), 'old orders keep the product name');
await admin.post('/admin/products/new', { ...newProduct, slug: 'never-sold', name: 'Never Sold' });
fd = new FormData(); fd.append('photos', new Blob([png], { type: 'image/png' }), 'x.png');
await admin.multipart('/admin/products/never-sold/images', fd);
const nsImg = JSON.parse(one("SELECT images FROM products WHERE slug = 'never-sold'").images)[0];
r = await admin.post('/admin/products/never-sold/delete', {});
ok(!one("SELECT slug FROM products WHERE slug = 'never-sold'") && !one("SELECT slug FROM stock WHERE slug = 'never-sold'") && (await fetch(`${W}/media/${nsImg.slice(6)}`)).status === 404, 'a never-ordered product deletes with its stock row and photos');

console.log('Scheduled products');
{
  const at = (ms) => new Date(ms).toISOString().slice(0, 16); // the test shop runs in UTC
  const drop = { ...newProduct, name: 'New Drop', slug: 'new-drop', status: 'scheduled' };
  r = await admin.post('/admin/products/new', { ...drop, publish_at: '' });
  ok(r.text.includes('Pick the date and time') && !one("SELECT 1 FROM products WHERE slug = 'new-drop'"), 'scheduled: a date is needed');
  r = await admin.post('/admin/products/new', { ...drop, publish_at: at(Date.now() - 86400_000) });
  ok(r.text.includes('must be in the future') && r.text.includes('value="scheduled" selected'), 'scheduled: a date in the past is refused and the form keeps what was typed');
  r = await admin.post('/admin/products/new', { ...drop, publish_at: at(Date.now() + 86400_000) });
  const saved = one("SELECT status, publish_at FROM products WHERE slug = 'new-drop'");
  ok(r.loc === '/admin/products/new-drop' && saved.status === 'draft' && saved.publish_at > Date.now(), 'scheduled: saved as a draft with its date');
  r = await admin.get('/admin/products?status=scheduled');
  ok(r.text.includes('New Drop') && r.text.includes('>Scheduled</span>') && !(await admin.get('/admin/products?status=draft')).text.includes('New Drop'), 'scheduled: its own tab and badge');
  ok((await admin.get('/admin/products/new-drop')).text.includes(`value="${new Date(saved.publish_at).toISOString().slice(0, 16)}"`), 'scheduled: the edit form shows the date');
  sql("UPDATE stock SET qty = 5 WHERE slug = 'new-drop'");
  const early = shopOrder({ lines: [{ slug: 'new-drop', qty: 1 }], buyer: { ...shopOrder().buyer, email: 'early@example.com' } });
  r = await checkout(early);
  ok((await visitor.get('/shop/new-drop')).status === 404 && !(await visitor.get('/shop')).text.includes('New Drop') && !(await visitor.get('/sitemap.xml')).text.includes('new-drop') && r.status === 400, 'scheduled: not in the shop or the sitemap, and can’t be ordered early');
  sql(`UPDATE products SET publish_at = ${Date.now() - 1000} WHERE slug = 'new-drop'`);
  ok((await visitor.get('/shop/new-drop')).status === 200 && (await visitor.get('/shop')).text.includes('New Drop'), 'scheduled: in the shop from its time on, before any job has run');
  await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500);
  ok(one("SELECT status, publish_at FROM products WHERE slug = 'new-drop'").status === 'active' && one("SELECT COUNT(*) n FROM cms_activity WHERE what = 'product went live: new-drop'").n === 1, 'scheduled: the job makes it active and logs it');
  const past = at(Date.now() - 120_000);
  r = await admin.post('/admin/products/new-drop', { ...drop, publish_at: past, publish_was: past, description: 'Edited while it went live.' });
  ok(one("SELECT status, description FROM products WHERE slug = 'new-drop'").status === 'active' && one("SELECT description FROM products WHERE slug = 'new-drop'").description.startsWith('Edited while'), 'scheduled: a form opened before the go-live time still saves after it');
  await admin.post('/admin/products/new-drop', { ...drop, publish_at: at(Date.now() + 86400_000) });
  ok((await visitor.get('/shop/new-drop')).status === 404, 'scheduled: an active product can be taken off sale until a date');
  r = await admin.post('/admin/products/new-drop', { ...drop, status: 'draft', publish_at: at(Date.now() + 86400_000) });
  ok(one("SELECT publish_at FROM products WHERE slug = 'new-drop'").publish_at === null, 'scheduled: any other status drops the date');
  await admin.post('/admin/products/new-drop/delete', {});
}

console.log('Product add-ons');
{
  const RING = 'engraved-ring', page = `/admin/products/${RING}`;
  await admin.post('/admin/products/new', { ...newProduct, name: 'Engraved Ring', slug: RING, price: '50.00', status: 'active' });
  sql(`UPDATE stock SET qty = 9 WHERE slug = '${RING}'`);
  const was = () => one(`SELECT addons FROM products WHERE slug = '${RING}'`).addons;
  const form = (over = {}) => ({ was: was(), name_0: 'Engraving', kind_0: 'text', price_0: '7.50', max_0: '8', required_0: '1', help_0: 'Inside the band', name_1: 'Box', kind_1: 'choice', choices_1: 'Paper\nOak = 12.00', name_2: 'Gift wrap', kind_2: 'check', price_2: '2.00', ...over });
  ok((await admin.get(page)).text.includes('Offer an engraving'), 'add-ons: the product page offers to add one');
  r = await admin.post(`${page}/addons`, form({ price_0: 'seven' }));
  ok(was() === '[]' && (await admin.get(page)).text.includes('enter a price like 5.00'), 'add-ons: a bad price is refused with the add-on named');
  await admin.post(`${page}/addons`, form());
  const [eng, box, wrap] = JSON.parse(was()), oak = box.choices[1];
  ok(eng.price === 750 && oak.price === 1200 && wrap.kind === 'check', 'add-ons: saved with their prices');
  await admin.post(`${page}/addons`, { was: '[]', name_0: 'Other', kind_0: 'text', max_0: '5' });
  ok(JSON.parse(was()).length === 3, 'add-ons: a form from before someone else saved changes nothing');
  r = await visitor.get(`/shop/${RING}`);
  ok(r.text.includes(`data-addon="${eng.id}"`) && r.text.includes('Inside the band') && r.text.includes('Up to 8 characters.') && r.text.includes('Oak (+'), 'add-ons: fields on the product page');
  ok(JSON.parse((await visitor.get(`/api/cms/cart-lines?keys=${RING}`)).text).addons[RING].length === 3, 'add-ons: the cart drawer gets them too');

  const L = (text, qty = 1, more = {}) => ({ slug: RING, qty, addons: { ...(text ? { [eng.id]: text } : {}), ...more } });
  const ask = async (lines, over = {}) => JSON.parse((await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines, ...over }, origin: W })).text);
  let pv = await ask([L('ANNA'), L('BEN', 2, { [box.id]: oak.id })]);
  ok(pv.subtotalCents === 3 * 5000 + 750 + 2 * (750 + 1200) && !pv.lineErrors.length, 'add-ons: the cart is priced by the server', JSON.stringify(pv));
  pv = await ask([L('')]);
  ok(pv.lineErrors[0]?.addon === eng.id && /Engraving/.test(pv.lineErrors[0].message), 'add-ons: a missing required one is named');
  const place = (lines, email) => checkout(shopOrder({ lines, buyer: { ...shopOrder().buyer, email } }));
  r = await place([L('')], 'ring0@example.com');
  ok(r.status === 400 && JSON.parse(r.text).field === 'lines.addons', 'add-ons: checkout refuses a missing required one');
  r = await place([L('MUCH TOO LONG')], 'ring0@example.com');
  ok(r.status === 400 && JSON.parse(r.text).message.includes('at most 8'), 'add-ons: checkout refuses a text that is too long');
  r = await place([{ ...L('ANNA'), addons: { [eng.id]: 'ANNA', ffffffff: true } }], 'ring0@example.com');
  ok(r.status === 400, 'add-ons: checkout refuses one the product does not offer');
  r = await place([L('ANNA'), L('ANNA')], 'ring0@example.com');
  ok(r.status === 400 && JSON.parse(r.text).field === 'lines.slug', 'add-ons: the same line twice is refused');
  r = await place([L('ANNA <b>'), L('BEN', 2, { [box.id]: oak.id })], 'ring@example.com');
  const rid = JSON.parse(r.text).orderId;
  ok(r.status === 201 && one(`SELECT subtotal_cents n FROM orders WHERE id = '${rid}'`).n === 19650 && one(`SELECT quantity n FROM order_lines WHERE order_id = '${rid}'`).n === 3, 'add-ons: one order line, charged with its extras', r.text);
  ok(one(`SELECT qty n FROM stock WHERE slug = '${RING}'`).n === 6, 'add-ons: stock counts the pieces once');
  ok(!JSON.stringify(sql('SELECT * FROM order_line_addons')).includes('ANNA'), 'add-ons: the text is sealed in the database');
  r = await admin.get(`/admin/orders/${rid}`);
  ok(r.text.includes('1 × Engraving: ANNA &lt;b&gt; (+') && r.text.includes('2 × Engraving: BEN'), 'add-ons: on the order page, escaped');
  r = await admin.get(`/admin/orders/print?ids=${rid}&doc=slip`);
  ok(r.status === 200 && r.text.includes('Packing slip') && r.text.includes('2 × Engraving: BEN'), 'add-ons: on the packing slip');
  // Created by staff, twice the same ring with other texts.
  r = await admin.post('/admin/orders/new', { [`qty_${RING}`]: '1', [`ad_${RING}.${eng.id}`]: 'DORA', [`qty_${RING}~1`]: '1', [`ad_${RING}~1.${eng.id}`]: 'EMIL', name: 'T', email: 'staffring@example.com', country: 'Germany', next: 'request' });
  ok(/\/admin\/orders\/[A-Z]+-/.test(r.loc || '') && /DORA[\s\S]*EMIL/.test((await admin.get(r.loc)).text), 'add-ons: staff create an order with two texts', r.loc);
  const sid = r.loc.split('/').pop();
  ok((await admin.get(`/admin/orders/${sid}/edit`)).text.includes(`name="set_${RING}~1"`), 'add-ons: the edit form counts each set by itself');
  await admin.post(`/admin/orders/${sid}/edit`, { [`qty_${RING}`]: '0', [`set_${RING}~1`]: '1', [`set_${RING}~2`]: '0', add_key: RING, add_qty: '1', [`ad.${eng.id}`]: 'CARA', [`ad.${wrap.id}!`]: '1' });
  r = await admin.get(`/admin/orders/${sid}`);
  ok(one(`SELECT subtotal_cents n FROM orders WHERE id = '${sid}'`).n === 2 * 5000 + 750 + 750 + 200 && /DORA[\s\S]*CARA/.test(r.text) && r.text.includes('Gift wrap') && !r.text.includes('EMIL'), 'add-ons: staff drop one set and add another');
  ok(!JSON.stringify(sql('SELECT message FROM cms_order_events')).match(/ANNA|BEN|CARA|DORA|EMIL/), 'add-ons: the timeline never repeats the text');
  await admin.post(`/admin/orders/${sid}/cancel`, {});
  await admin.post(`/admin/orders/${rid}/cancel`, {});
  await admin.post(`${page}/addons`, { was: was(), name_0: 'Engraving', id_0: eng.id, remove_0: '1' });
  ok(was() === '[]' && !(await visitor.get(`/shop/${RING}`)).text.includes('data-addons'), 'add-ons: removed from the page');
  pv = await ask([L('ANNA')]);
  ok(pv.lineErrors[0]?.message.includes('no longer offered'), 'add-ons: a cart from before says one is gone');
}

console.log('Quantity rules');
{
  const CASE = 'case-mug', page = `/admin/products/${CASE}`, form = { ...newProduct, name: 'Case Mug', slug: CASE, price: '4.00', status: 'active' };
  await admin.post('/admin/products/new', { ...form, min_qty: '10', qty_step: '12' });
  ok(!one(`SELECT 1 x FROM products WHERE slug = '${CASE}'`), 'quantity: a minimum that is no multiple of the case is refused');
  await admin.post('/admin/products/new', { ...form, min_qty: '24', qty_step: '12', max_qty: '120' });
  sql(`UPDATE stock SET qty = 100 WHERE slug = '${CASE}'`);
  const saved = () => { const x = one(`SELECT min_qty, qty_step, max_qty FROM products WHERE slug = '${CASE}'`); return x && [x.min_qty, x.qty_step, x.max_qty].join(); };
  ok(saved() === '24,12,120', 'quantity: saved with a new product', saved());
  r = await admin.get(page);
  ok(/name="min_qty"[^>]*value="24"/.test(r.text) && /name="qty_step"[^>]*value="12"/.test(r.text) && /name="max_qty"[^>]*value="120"/.test(r.text), 'quantity: the product form shows it');
  r = await visitor.get(`/shop/${CASE}`);
  ok(r.text.includes('Sold in cases of 12. Minimum order: 24. At most 120 per order.'), 'quantity: the product page says it');
  ok(/id="qty"[^>]*min="24"[^>]*step="12"[^>]*max="96"[^>]*value="24"/.test(r.text), 'quantity: the box starts at the minimum and stops at the last full case in stock');
  ok(r.text.includes('"rule":{"min":24,"step":12,"max":120}'), 'quantity: the cart gets the rule');
  ok(!/"rule"/.test((await visitor.get('/shop/silver-bar-1oz')).text.match(/"silver-bar-1oz":\{[^}]*\}/)?.[0] ?? ''), 'quantity: other products carry none');
  const L = (qty) => [{ slug: CASE, qty }];
  const pv = JSON.parse((await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: L(30) }, origin: W })).text);
  ok(pv.lineErrors[0]?.rule?.step === 12, 'quantity: the cart preview names the line', JSON.stringify(pv.lineErrors));
  const place = (qty, email) => visitor.req('POST', '/api/cms/orders', { json: { ...shopOrder(), lines: L(qty), buyer: { ...shopOrder().buyer, email } }, origin: W });
  r = await place(30, 'case0@example.com');
  ok(r.status === 400 && JSON.parse(r.text).field === 'lines.qty', 'quantity: checkout refuses it', r.text);
  r = await place(36, 'case1@example.com');
  ok(r.status === 201 && one(`SELECT qty n FROM stock WHERE slug = '${CASE}'`).n === 64, 'quantity: full cases are ordered, past the shop’s own limit', r.text);
  sql(`UPDATE stock SET qty = 20 WHERE slug = '${CASE}'`);
  ok((await visitor.get(`/shop/${CASE}`)).text.includes('Sold out. Join the newsletter'), 'quantity: fewer than the smallest order reads as sold out');
  ok((await admin.get('/admin/orders/new')).text.includes('Buyers order at least 24, in cases of 12; you can sell any number.'), 'quantity: the staff order form says what buyers are held to');
  sql(`UPDATE stock SET qty = 100 WHERE slug = '${CASE}'`);
  await admin.post(page, { ...form, min_qty: '', qty_step: '', max_qty: '' });
  ok(saved() === '1,1,', 'quantity: emptied, it is sold as before', saved());
  ok(!(await visitor.get(`/shop/${CASE}`)).text.includes('id="qty-terms"'), 'quantity: and the page says nothing');
  sql(`UPDATE products SET status = 'archived' WHERE slug = '${CASE}'`);
}

console.log('Company accounts');
{
  sql('DELETE FROM cms_login_attempts');
  const PW = 'company-long-password-1';
  const join = async (email, first) => {
    const b = new Browser();
    await b.post('/account/register', { email, password: PW, first_name: first, last_name: 'Example' });
    const v = lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+');
    await b.post('/account/verify', { t: new URL(v).searchParams.get('t'), password: PW });
    return b;
  };
  await admin.post('/admin/companies/new', { name: '' });
  ok(one('SELECT COUNT(*) n FROM companies').n === 0, 'companies: a name is needed');
  r = await admin.post('/admin/companies/new', { name: 'Acme Example GmbH', vat_id: 'DE123456789', phone: '', note: 'Pays on time' });
  const base = r.loc, id = base.split('/').pop();
  ok(/^\/admin\/companies\/co_/.test(base) && !JSON.stringify(sql('SELECT * FROM companies')).includes('Acme'), 'companies: added, with its name sealed', base);
  ok((await admin.get('/admin/companies?q=acme')).text.includes('Acme Example GmbH') && !(await admin.get('/admin/companies?q=zzz')).text.includes('Acme Example GmbH'), 'companies: listed and found by name');
  const boss = await join('boss@example.com', 'Bea');
  r = await admin.post(`${base}/invite`, { email: 'boss@example.com', role: 'manager' });
  ok(/Buy for Acme Example GmbH at/.test(fs.readFileSync(LOG, 'utf8')), 'companies: the invitation is emailed');
  ok((await boss.get('/account/company')).loc === '/account', 'companies: invited is not joined');
  r = await boss.get('/account');
  const inv = (r.text.match(/\/account\/invites\/([\w-]+)/) || [])[1];
  ok(!!inv && r.text.includes('Acme Example GmbH invited you') && r.text.includes('its managers can see them'), 'companies: the account shows the invitation and what it means');
  const eve = await join('eve@example.com', 'Eve');
  await eve.post(`/account/invites/${inv}`, { action: 'accept' });
  ok((await eve.get('/account/company')).loc === '/account', 'companies: nobody else can accept it');
  await boss.post(`/account/invites/${inv}`, { action: 'accept' });
  r = await boss.get('/account/company');
  ok(r.status === 200 && r.text.includes('Company orders') && r.text.includes('Invite by email'), 'companies: a manager sees its orders and people');
  await boss.post('/account/company/addresses', { label: 'Warehouse', name: 'Dock 4', phone: '+49 30 1', address: '4 Lagerweg', city: 'Hamburg', postal_code: '20095', country: 'Germany' });
  await boss.post('/account/company/invite', { email: 'eve@example.com', role: 'buyer' });
  const inv2 = ((await eve.get('/account')).text.match(/\/account\/invites\/([\w-]+)/) || [])[1];
  await eve.post(`/account/invites/${inv2}`, { action: 'accept' });
  r = await eve.get('/account/company');
  ok(r.status === 200 && r.text.includes('4 Lagerweg') && !r.text.includes('Company orders') && !r.text.includes('boss@example.com'), 'companies: a buyer sees the addresses, not the people or orders');
  for (const [path, body] of [['invite', { email: 'x@example.com' }], ['addresses', { name: 'X', phone: '1', address: 'X', city: 'X', postal_code: '1', country: 'Germany' }], [`people/${one(`SELECT customer_id c FROM company_members WHERE role = 'manager'`).c}`, { action: 'remove' }]]) {
    ok((await eve.post(`/account/company/${path}`, body)).status === 404, `companies: a buyer can't post ${path.split('/')[0]}`);
  }
  // Checkout: prefilled from the company, and made out to it whatever the page sends.
  r = await eve.get('/shop/checkout');
  ok(r.text.includes('You are ordering for Acme Example GmbH.') && r.text.includes('id="company-address"') && !r.text.includes('id="f-business"'), 'companies: checkout says who it is for');
  ok(!(await visitor.get('/shop/checkout')).text.includes('company-note'), 'companies: other visitors see nothing of it');
  const me = JSON.parse((await eve.get('/api/cms/me')).text);
  ok(me.companyAddresses?.[0]?.label === 'Warehouse' && me.companyAddresses[0].postalCode === '20095', 'companies: its addresses are offered');
  const place = (b, over = {}) => b.req('POST', '/api/cms/orders', { json: { ...shopOrder(), lines: [{ slug: 'silver-bar-1oz', qty: 1 }], buyer: { ...shopOrder().buyer, name: 'Eve Example', email: 'eve@example.com' }, ...over }, origin: W });
  sql("UPDATE stock SET qty = 20 WHERE slug = 'silver-bar-1oz'");
  r = await place(eve, { business: { company: 'Somebody Else Ltd', vatId: '' } });
  const oid = JSON.parse(r.text).orderId;
  ok(r.status === 201 && order(oid).company_id === id, 'companies: the order is the company’s', r.text);
  ok((await boss.get('/account/company')).text.includes(oid) && (await boss.get(`/account/orders/${oid}`)).text.includes(oid), 'companies: its manager can open it');
  r = await admin.get(`/admin/orders/${oid}`);
  ok(r.text.includes('Acme Example GmbH') && !r.text.includes('Somebody Else') && r.text.includes(`/admin/companies/${id}`), 'companies: the admin order shows the company, linked');
  ok((await admin.get(base)).text.includes(oid), 'companies: and the company page lists it');
  r = await place(boss, { buyer: { ...shopOrder().buyer, name: 'Bea', email: 'boss@example.com' } });
  const own = JSON.parse(r.text).orderId;
  ok((await eve.get(`/account/orders/${own}`)).status === 404, 'companies: a buyer can’t open a colleague’s order');
  // Staff order for the company, from its page.
  r = await admin.get(`/admin/orders/new?company=${id}`);
  ok(r.text.includes('4 Lagerweg') && r.text.includes('name="company_id"'), 'companies: a staff order starts from its address');
  await admin.post('/admin/orders/new', { company_id: id, 'qty_silver-bar-1oz': '1', name: 'Dock 4', email: 'eve@example.com', address: '4 Lagerweg', city: 'Hamburg', postal: '20095', country: 'Germany', next: 'request' });
  ok(one(`SELECT COUNT(*) n FROM orders WHERE company_id = '${id}'`).n === 3, 'companies: and counts as the company’s');
  ok((await admin.get('/admin/orders/export.csv')).text.split('\n')[0].endsWith(',company_id,terms_days,payment_due,po_number,market_id,buyer_currency,buyer_rate,duty_cents,checkout_answers'), 'companies: the orders CSV has the id');
  // Leaving, and deleting the company.
  await boss.post('/account/company/leave', {});
  ok((await boss.get('/account/company')).status === 200, 'companies: the only manager can’t leave the others behind');
  await eve.post('/account/company/leave', {});
  ok((await eve.get('/account/company')).loc === '/account' && (await eve.get(`/account/orders/${oid}`)).status === 200, 'companies: who leaves keeps the orders they placed');
  await admin.post(`${base}/delete`, {});
  ok((await boss.get('/account/company')).loc === '/account' && order(oid).company_id === null && (await admin.get(`/admin/orders/${oid}`)).text.includes('Acme Example GmbH'), 'companies: deleted, its orders stay as they were made out');
}

console.log('Catalogs');
{
  sql('DELETE FROM cms_login_attempts');
  const PW = 'company-long-password-1', BAR = 'silver-bar-1oz', RND = 'silver-round', TRADE = 'trade-pack';
  await admin.post('/admin/products/new', { ...newProduct, name: 'Trade Pack', slug: TRADE, price: '80.00', status: 'active', visible_to: 'companies' });
  sql(`UPDATE stock SET qty = 500 WHERE slug IN ('${TRADE}', '${BAR}', '${RND}')`);
  ok((await visitor.get(`/shop/${TRADE}`)).status === 404 && !(await visitor.get('/shop')).text.includes('Trade Pack') && !(await visitor.get('/sitemap.xml')).text.includes(TRADE) && !(await visitor.get('/search?q=Trade')).text.includes(`/shop/${TRADE}`), 'catalogs: a product for companies only is nowhere in the shop');
  ok(!JSON.parse((await visitor.get(`/api/cms/cart-lines?keys=${TRADE}`)).text).products[TRADE], 'catalogs: nor through the cart');
  r = await visitor.req('POST', '/api/cms/orders', { json: { ...shopOrder(), lines: [{ slug: TRADE, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'trade0@example.com' } }, origin: W });
  ok(r.status === 400 && r.text.includes('lines.slug'), 'catalogs: nor can it be ordered', r.text);
  ok((await admin.get(`/admin/products/${TRADE}`)).text.includes('value="companies" selected'), 'catalogs: the product form shows who sees it');
  await admin.post('/admin/catalogs/new', { title: 'Broken', target_kind: 'products', percent: '10' });
  await admin.post('/admin/catalogs/new', { title: 'Broken', target_kind: 'all', percent: '120' });
  ok(one('SELECT COUNT(*) n FROM catalogs').n === 0, 'catalogs: one without products, or with an odd percentage, is refused');
  r = await admin.post('/admin/catalogs/new', { title: 'Wholesale EU', target_kind: 'products', target_products: [TRADE, BAR], percent: '10', min_order: '200' });
  const cat = r.loc, cid = Number(cat.split('/').pop());
  r = await admin.get(cat);
  ok(r.text.includes('Trade Pack') && r.text.includes(`name="price_${BAR}"`) && !r.text.includes(`name="price_${RND}"`), 'catalogs: its page lists the prices of its products');
  await admin.post(`${cat}/items`, { [`price_${BAR}`]: 'abc' });
  ok(one('SELECT COUNT(*) n FROM catalog_items').n === 0, 'catalogs: a price that isn’t one is refused');
  await admin.post(`${cat}/items`, { [`price_${BAR}`]: '30.00', [`min_${BAR}`]: '10', [`step_${BAR}`]: '5', [`max_${BAR}`]: '', [`price_${TRADE}`]: '', [`min_${TRADE}`]: '', [`step_${TRADE}`]: '', [`max_${TRADE}`]: '' });
  ok(one(`SELECT price p FROM catalog_items WHERE item_key = '${BAR}'`)?.p === 3000 && one('SELECT COUNT(*) n FROM catalog_items').n === 1, 'catalogs: prices and quantities are saved, empty rows are not');

  r = await admin.post('/admin/companies/new', { name: 'Trade Example Ltd', catalog: String(cid) });
  const co = r.loc;
  ok(one('SELECT catalog_id c FROM companies').c === cid, 'catalogs: picked for a company');
  const tina = new Browser();
  await tina.post('/account/register', { email: 'tina@example.com', password: PW, first_name: 'Tina', last_name: 'Example' });
  await tina.post('/account/verify', { t: new URL(lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+')).searchParams.get('t'), password: PW });
  ok((await tina.get(`/shop/${TRADE}`)).status === 404, 'catalogs: signed in is not enough');
  await admin.post(`${co}/invite`, { email: 'tina@example.com', role: 'buyer' });
  await tina.post(`/account/invites/${(await tina.get('/account')).text.match(/\/account\/invites\/([\w-]+)/)[1]}`, { action: 'accept' });
  r = await tina.get('/shop');
  ok(r.text.includes('Trade Pack') && !r.text.includes(`href="/shop/${RND}"`), 'catalogs: its buyer sees its products and no others');
  ok((await tina.get(`/shop/${RND}`)).status === 404, 'catalogs: a product outside it is not found');
  r = await tina.get(`/shop/${BAR}`);
  ok(r.text.includes('€30.00') && r.text.includes('Sold in cases of 5. Minimum order: 10.'), 'catalogs: at its prices and quantities');
  ok((await tina.get(`/shop/${TRADE}`)).text.includes('€72.00'), 'catalogs: and its percentage elsewhere');
  ok(!(await visitor.get(`/shop/${BAR}`)).text.includes('€30.00'), 'catalogs: everyone else sees the normal price');
  const ask = async (lines, over = {}) => JSON.parse((await tina.req('POST', '/api/cms/discounts/preview', { json: { lines, country: 'Germany', ...over }, origin: W })).text);
  let pv = await ask([{ slug: TRADE, qty: 1 }]);
  ok(pv.subtotalCents === 7200 && pv.minOrderCents === 20000, 'catalogs: the cart says the smallest order', JSON.stringify(pv).slice(0, 200));
  const place = (lines) => tina.req('POST', '/api/cms/orders', { json: { ...shopOrder(), lines, buyer: { ...shopOrder().buyer, name: 'Tina', email: 'tina@example.com' } }, origin: W });
  r = await place([{ slug: TRADE, qty: 1 }]);
  ok(r.status === 400 && JSON.parse(r.text).field === 'lines.total', 'catalogs: checkout refuses less', r.text);
  r = await place([{ slug: BAR, qty: 10 }]);
  const oid = JSON.parse(r.text).orderId;
  ok(r.status === 201 && order(oid).subtotal_cents === 30000, 'catalogs: the order is made at its prices', r.text);
  // Its own quantity discount, and staff at the same prices.
  await admin.post('/admin/discounts/price-rules/new', { title: 'Trade volume', segment: `catalog:${cid}`, target_kind: 'all', value_kind: 'percent', tiers: '20 = 10', active: '1' });
  pv = await ask([{ slug: BAR, qty: 20 }]);
  ok(pv.subtotalCents === 60000 && pv.discountCents === 6000, 'catalogs: a price rule for it lowers its price', JSON.stringify(pv).slice(0, 200));
  ok(!(await visitor.get(`/shop/${BAR}`)).text.includes('Trade volume') && (await tina.get(`/shop/${BAR}`)).text.includes('Trade volume'), 'catalogs: and only its buyers see that');
  r = await admin.get(`/admin/orders/new?company=${co.split('/').pop()}`);
  ok(r.text.includes('€30.00'), 'catalogs: a staff order shows its prices');
  await admin.post('/admin/orders/new', { company_id: co.split('/').pop(), [`qty_${RND}`]: '1', name: 'Tina', email: 'tina2@example.com', country: 'Germany', next: 'request' });
  ok(one(`SELECT subtotal_cents n FROM orders WHERE company_id = '${co.split('/').pop()}' ORDER BY created_at DESC LIMIT 1`).n === Math.round(one(`SELECT price_cents n FROM products WHERE slug = '${RND}'`).n * 0.9), 'catalogs: also on a product outside it');
  await admin.post(`${cat}/delete`, {});
  ok(one('SELECT COUNT(*) n FROM catalogs').n === 1, 'catalogs: one in use can’t be deleted');
  await admin.post(`${co}/delete`, {});
  ok((await tina.get(`/shop/${TRADE}`)).status === 404 && (await tina.get(`/shop/${RND}`)).status === 200, 'catalogs: without the company, the shop is as for everyone');
  await admin.post(`${cat}/delete`, {});
  ok(one('SELECT COUNT(*) n FROM catalogs').n === 0 && one("SELECT COUNT(*) n FROM price_rules WHERE title = 'Trade volume'").n === 0, 'catalogs: deleted, with its price rule');
  sql(`UPDATE products SET status = 'archived' WHERE slug = '${TRADE}'`);
}

console.log('Payment terms');
{
  sql('DELETE FROM cms_login_attempts');
  const PW = 'company-long-password-1', BAR = 'silver-bar-1oz';
  const pay = async (id, status = 'Settled') => { await mock(`/_set/${id}`, { status }); await mock(`/_webhook/${id}`, { type: 'InvoiceSettled' }); };
  sql(`UPDATE stock SET qty = 500 WHERE slug = '${BAR}'`);
  r = await admin.post('/admin/companies/new', { name: 'Later Example Ltd', billing_email: 'nope' });
  ok(r.loc === '/admin/companies/new', 'terms: an address for invoices must be one');
  const base = (await admin.post('/admin/companies/new', { name: 'Later Example Ltd', billing_email: 'accounts@example.com' })).loc, cid = base.split('/').pop();
  const lea = new Browser();
  await lea.post('/account/register', { email: 'lea@example.com', password: PW, first_name: 'Lea', last_name: 'Example' });
  await lea.post('/account/verify', { t: new URL(lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+')).searchParams.get('t'), password: PW });
  await admin.post(`${base}/invite`, { email: 'lea@example.com', role: 'manager' });
  await lea.post(`/account/invites/${(await lea.get('/account')).text.match(/\/account\/invites\/([\w-]+)/)[1]}`, { action: 'accept' });
  r = await lea.get('/shop/checkout');
  ok(!r.text.includes('id="terms-box"') && r.text.includes('id="f-po"'), 'terms: a company without terms pays at checkout, and can add its order number');
  ok(!(await visitor.get('/shop/checkout')).text.includes('id="f-po"'), 'terms: other buyers are not asked for one');
  for (const bad of [{ days: '0' }, { days: '400' }, { days: '30', limit: 'lots' }]) await admin.post(`${base}/terms`, bad);
  ok(one(`SELECT terms_days d FROM companies WHERE id = '${cid}'`).d === null, 'terms: odd terms are refused');
  await admin.post(`${base}/terms`, { days: '30', limit: '200', pause: '1' });
  ok((await admin.get(base)).text.includes('Owes nothing now, of at most €200.00.'), 'terms: the company page says what it may owe');
  ok((await lea.get('/shop/checkout')).text.includes('Your company has 30 days to pay.'), 'terms: checkout offers to pay later');

  const ask = async (qty, over = {}) => JSON.parse((await lea.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: BAR, qty }], country: 'Germany', ...over }, origin: W })).text);
  const one1 = await ask(1);
  ok(one1.terms?.ok && one1.terms.days === 30, 'terms: the server says this order may be paid later', JSON.stringify(one1.terms));
  ok((await ask(9)).terms.why === 'limit', 'terms: and that a larger one may not');
  const place = (qty, over = {}) => lea.req('POST', '/api/cms/orders', { json: { ...shopOrder(), lines: [{ slug: BAR, qty }], buyer: { ...shopOrder().buyer, name: 'Lea', email: 'lea@example.com' }, payLater: 30, ...over }, origin: W });
  r = await place(9);
  ok(r.status === 409 && JSON.parse(r.text).error === 'terms_changed', 'terms: above the limit it is refused', r.text);
  ok((await visitor.req('POST', '/api/cms/orders', { json: { ...shopOrder(), lines: [{ slug: BAR, qty: 1 }], payLater: 30 }, origin: W })).status === 409, 'terms: nobody else can pay later');
  r = await place(1, { poNumber: 'PO-2026-17' });
  const id = JSON.parse(r.text).orderId, row = () => one(`SELECT o.status, o.balance_open, o.terms_days, o.owed_less_cents less, m.paid_at, m.invoice_total_cents paid, m.btcpay_invoice_id inv FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id WHERE o.id = '${id}'`);
  ok(r.status === 201 && JSON.parse(r.text).checkoutUrl?.includes(`/account/order/${id}?t=`), 'terms: ordered, and on to the order page', r.text);
  ok(row().status === 'paid' && row().balance_open === 1 && row().terms_days === 30 && !row().paid_at && !row().inv, 'terms: accepted, not a sale yet, and no invoice made', JSON.stringify(row()));
  const mails = () => sql(`SELECT message FROM cms_order_events WHERE order_id = '${id}' AND kind = 'email'`).map((e) => e.message);
  ok(mails().some((m) => m === 'Order accepted emailed to the buyer') && mails().some((m) => m === 'Order accepted emailed to the company’s address for invoices'), 'terms: the buyer and the address for invoices are told', mails().join(' | '));

  const guest = guestLinkFor(id), t = guest.split('?t=')[1], total = one(`SELECT total_cents + shipping_cents n FROM orders o JOIN cms_order_meta m ON m.order_id = o.id WHERE o.id = '${id}'`).n;
  r = await lea.get(`/account/orders/${id}`);
  ok(r.text.includes('data-later') && r.text.includes('Pay now') && r.text.includes('PO-2026-17'), 'terms: the order page says when it is due');
  r = await lea.get('/account/company');
  ok(r.text.includes('data-owed') && r.text.includes(id) && r.text.includes('PO-2026-17'), 'terms: the company page lists what is to pay');
  r = await admin.get(`/admin/orders/${id}`);
  ok(r.text.includes('data-terms') && r.text.includes('Payment due') && r.text.includes(`action="/admin/orders/${id}/ship"`) && !r.text.includes('until the rest'), 'terms: staff can ship it');
  ok((await admin.get('/admin/orders?tab=terms')).text.includes(id) && (await admin.get('/admin/orders?tab=to_ship')).text.includes(id) && !(await admin.get('/admin/orders?tab=balance')).text.includes(id) && !(await admin.get('/admin/orders?tab=overdue')).text.includes(id), 'terms: listed as due and to ship');
  ok((await admin.get('/admin/orders?q=po-2026-17')).text.includes(id), 'terms: found by the buyer’s order number');
  r = await admin.get(`/admin/orders/print?doc=invoice&ids=${id}`);
  ok(r.text.includes('Your reference: <b>PO-2026-17') && r.text.includes('To pay by') && r.text.includes('Not paid yet'), 'terms: the printed invoice says when it is due');
  ok((await ask(2)).terms.ok === false && (await ask(2)).terms.leftCents === 20000 - total, 'terms: what it owes counts towards the limit', JSON.stringify((await ask(2)).terms));
  await admin.post(`/admin/orders/${id}/ship`, { carrier: 'other', tracking: 'LATER1' });
  ok(row().status === 'shipped' && row().balance_open === 1, 'terms: shipped before it is paid', JSON.stringify(row()));
  await admin.post(`${base}/delete`, {});
  ok(one(`SELECT COUNT(*) n FROM companies WHERE id = '${cid}'`).n === 1, 'terms: a company that owes something can’t be deleted');

  sql(`UPDATE order_balances SET due_at = ${Date.now() - 3600_000} WHERE order_id = '${id}'`);
  for (let i = 0; i < 5 && one(`SELECT reminded n FROM order_balances WHERE order_id = '${id}'`).n < 2; i++) { await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500); }
  ok(mails().filter((m) => m.startsWith('Overdue notice emailed')).length === 2, 'terms: overdue, both are told once', mails().join(' | '));
  ok((await admin.get('/admin/orders?tab=overdue')).text.includes(id) && (await admin.get('/admin')).text.includes('payments overdue'), 'terms: the shop sees it is overdue');
  ok((await ask(1)).terms.why === 'late' && (await place(1)).status === 409, 'terms: no new order on terms meanwhile');
  ok((await lea.get(guest)).text.includes('Payment overdue'), 'terms: and so does the buyer');
  await admin.post(`/admin/orders/${id}/terms/due`, { days: '14' });
  { const x = (await ask(1)).terms; ok(x.ok, 'terms: a new date takes the pause away', JSON.stringify(x)); }

  // A return before it is paid lowers what is owed, and the open invoice with the old amount is voided.
  const go = () => lea.post(`/account/order/${id}/pay-rest?t=${t}`, {});
  await go();
  const first = one(`SELECT invoice_id id, amount_cents n FROM order_balance_invoices WHERE order_id = '${id}'`);
  ok(first.n === total, 'terms: Pay now makes an invoice for all of it', `${first.n} ${total}`);
  r = await admin.get(`/admin/orders/${id}/return`);
  ok(r.text.includes('Take off what is owed'), 'terms: a return asks what to take off');
  await admin.post(`/admin/orders/${id}/return`, { [`ret_${BAR}`]: '0', reason: 'damaged', refund: '10.00' });
  await admin.post(`/admin/orders/${id}/terms/less`, { amount: '10.00', note: 'Scratched', email: '1' });
  ok(row().less === 1000 && one(`SELECT status s FROM order_balance_invoices WHERE invoice_id = '${first.id}'`).s === 'Invalid', 'terms: taken off, and the old invoice is void', JSON.stringify(row()));
  r = await go();
  const second = one(`SELECT invoice_id id, amount_cents n FROM order_balance_invoices WHERE order_id = '${id}' AND status = 'New'`);
  ok(second.n === total - 1000 && r.text.includes(`Pay order ${id}`), 'terms: the new one is for what is left', JSON.stringify(second));
  await pay(second.id);
  await mock(`/_webhook/${second.id}`, { type: 'InvoiceSettled' });
  ok(row().balance_open === 0 && row().status === 'shipped' && row().paid_at && row().paid === total, 'terms: paid, a sale once', JSON.stringify(row()));
  ok(sql(`SELECT amount_cents n FROM order_refunds WHERE order_id = '${id}'`).map((x) => x.n).join() === '1000', 'terms: what was taken off is a refund in the books');
  ok(!(await lea.get(guest)).text.includes('Pay now') && (await lea.get('/account/company')).text.includes('Nothing to pay right now.'), 'terms: nothing more is asked');

  // By hand: an order staff made for the company.
  await admin.post('/admin/orders/new', { company_id: cid, [`qty_${BAR}`]: '1', name: 'Lea', email: 'lea@example.com', address: '1 Example St', city: 'Berlin', postal: '10115', country: 'Germany', next: 'request' });
  const mine = one(`SELECT id FROM orders WHERE company_id = '${cid}' AND status = 'reserved'`).id;
  ok((await admin.get(`/admin/orders/${mine}`)).text.includes('data-terms-offer'), 'terms: staff can let the company pay a new order later');
  await admin.post(`/admin/orders/${mine}/terms/accept`, { days: '60', shipping: '7.00', po: 'PO <x>' });
  ok(order(mine).status === 'reserved', 'terms: an odd order number is refused');
  await admin.post(`/admin/orders/${mine}/terms/accept`, { days: '60', shipping: '7.00', po: 'PO 18' });
  ok(order(mine).status === 'paid' && order(mine).terms_days === 60 && order(mine).po_number === 'PO 18' && one(`SELECT shipping_cents n FROM cms_order_meta WHERE order_id = '${mine}'`).n === 700, 'terms: accepted with its own days and shipping');
  await admin.post(`/admin/orders/${mine}/close`, { to: 'cancelled', restock: '1' });
  ok(order(mine).status === 'cancelled' && (await admin.get(base)).text.includes('Owes nothing now'), 'terms: cancelled, it owes nothing');
  await admin.post(`${base}/delete`, {});
  ok(one(`SELECT COUNT(*) n FROM companies WHERE id = '${cid}'`).n === 0, 'terms: settled, the company can go');
}

console.log('Markets');
{
  sql('DELETE FROM cms_login_attempts');
  const BASE = '/admin/settings/markets', JAR = 'market-jar', from = (cc) => ({ headers: { 'cf-ipcountry': cc } });
  await admin.post('/admin/products/new', { ...newProduct, name: 'Market Jar', slug: JAR, price: '49.00', status: 'active' });
  await admin.post('/admin/products/new', { ...newProduct, name: 'Market Lid', slug: 'market-lid', price: '10.00', status: 'active' });
  sql(`UPDATE stock SET qty = 50 WHERE slug IN ('${JAR}', 'market-lid')`);
  const us = new Browser(), page = `/shop/${JAR}`;
  ok(!(await us.get(page, from('US'))).text.includes('market-switch'), 'markets: a shop without any has no country picker');
  r = await admin.get(BASE);
  ok(r.text.includes('Everyone sees your prices in EUR') && one('SELECT COUNT(*) n FROM fx_rates').n === 4, 'markets: opening the page fetches the daily rates', JSON.stringify(sql('SELECT currency FROM fx_rates')));
  const usa = { name: 'United States', active: '1', scope: 'list', countries: ['US'], currency: 'usd', own_rate: '', percent: '', rounding: '' };
  for (const [bad, why] of [[{ countries: [] }, 'Pick at least one country'], [{ currency: 'XXQ' }, 'three letters'], [{ currency: 'UAH' }, 'There is no daily rate for UAH'], [{ own_rate: '-2' }, 'rate as a number'], [{ percent: '900' }, 'whole number from -90']]) {
    r = await admin.post(`${BASE}/new`, { ...usa, ...bad });
    ok(r.status === 200 && r.text.includes(why), `markets: refused, ${why}`);
  }
  ok(one('SELECT COUNT(*) n FROM markets').n === 0, 'markets: none of those was saved');
  const mine = (await admin.post(`${BASE}/new`, usa)).loc;
  r = await admin.post(`${BASE}/new`, usa);
  ok(r.text.includes('already in another market'), 'markets: a country is in one market only');
  r = await us.get(page, from('US'));
  ok(r.text.includes('$52.41') && !r.text.includes('€49.00') && r.text.includes('"priceCurrency":"USD","price":"52.41"'), 'markets: a visitor from there reads the converted price', (r.text.match(/data-price-main[^<]*<?[^<]{0,40}/) || [])[0]);
  ok((await visitor.get(page, from('DE'))).text.includes('€49.00'), 'markets: everyone else reads the shop price');
  ok(/<option value="US" selected>United States · USD<\/option>/.test(r.text) && r.text.includes('Other countries · EUR'), 'markets: the country picker shows where they are');
  await admin.post(`${mine}/items?page=1`, { [`price_${JAR}`]: 'abc' });
  await admin.post(`${mine}/items?page=1`, { [`price_${JAR}`]: '49.00' });
  ok(one(`SELECT price, currency FROM market_items WHERE item_key = '${JAR}'`)?.price === 4900, 'markets: a price of its own, in its currency');
  r = await us.get(page, from('US'));
  ok(r.text.includes('$49.00') && /"market":\{"id":\d+,"currency":"USD","rate":1\.0695/.test(r.text), 'markets: and buyers read exactly that');
  ok((await us.get('/fr' + page, from('US'))).status < 500, 'markets: languages still route');

  // Page caching keeps the markets apart.
  await admin.post('/admin/theme/preferences/caching', { html_cache: '1', html_cache_ttl: '60' });
  const anon = async (cc) => new Browser().get(page, from(cc));
  await anon('US'); await anon('DE');
  const [hitUs, hitDe] = [await anon('US'), await anon('DE')];
  ok(hitUs.headers.get('x-bitpify-cache') === 'hit' && hitUs.text.includes('$49.00') && hitDe.headers.get('x-bitpify-cache') === 'hit' && hitDe.text.includes('€49.00'), 'markets: cached pages are kept per market', `${hitUs.headers.get('x-bitpify-cache')} ${hitDe.headers.get('x-bitpify-cache')}`);
  sql("DELETE FROM cms_settings WHERE key IN ('html_cache', 'html_cache_ttl')");

  // The picker, on any page, without scripts.
  r = await us.post('/market', { country: '*', back: `${page}?variant=1` });
  ok(r.status === 303 && r.loc === `${page}?variant=1`, 'markets: the picker comes back to the page');
  ok((await us.get(page, from('US'))).text.includes('€49.00'), 'markets: a picked country counts more than where they connect from');
  for (const back of ['//evil.example', 'https://evil.example/', '/\\evil.example', '/admin']) ok((await us.post('/market', { country: 'US', back })).loc === '/', `markets: the picker never leaves the shop (${back})`);
  ok((await us.get(page, from('DE'))).text.includes('$49.00'), 'markets: and back');

  // Checkout: the delivery country decides.
  const rate = 1.0695, id = Number(mine.split('/').pop()), seen = { id, rate, currency: 'USD' };
  const L = [{ slug: JAR, qty: 3 }, { slug: 'market-lid', qty: 1 }];
  const ask = async (over = {}) => JSON.parse((await us.req('POST', '/api/cms/discounts/preview', { json: { lines: L, country: 'United States', market: seen, ...over }, origin: W })).text);
  ok((await ask({ market: null })).marketChanged && (await ask({ country: 'Germany' })).marketChanged && (await ask({ market: { ...seen, rate: 1.05 } })).marketChanged, 'markets: a page with other prices is told to load the right ones');
  r = JSON.parse((await us.get(`/api/cms/cart-lines?keys=${JAR}&country=Germany`)).text);
  ok(!r.market && r.products[JAR].priceCents === 4900, 'markets: and gets them by the delivery country', JSON.stringify(r).slice(0, 200));
  r = JSON.parse((await us.get(`/api/cms/cart-lines?keys=${JAR},market-lid&country=United%20States`)).text);
  ok(r.market?.currency === 'USD' && r.products[JAR].priceCents === 4582 && r.market.shown.some((x) => x[0] === 4582 && x[1] === 4900) === (Math.round(4582 * rate) !== 4900), 'markets: in store cents, with what they read as', JSON.stringify(r.market));
  const pv = await ask(), read = (c) => (pv.shown.find((x) => x[0] === c) ?? [0, Math.round(c * rate)])[1];
  ok(pv.subtotalCents === 3 * 4582 + 1000 && read(pv.subtotalCents) === 3 * 4900 + 1070, 'markets: the subtotal reads as the sum of its lines', JSON.stringify([pv.subtotalCents, read(pv.subtotalCents)]));
  ok(read(pv.grandTotalCents) === read(pv.subtotalCents) + read(pv.shippingCents ?? 0) + (pv.tax?.added ? read(pv.tax.vatCents) : 0), 'markets: and the total as the sum of what is above it', JSON.stringify(pv));
  const buy = (over = {}) => checkout(shopOrder({ lines: L, market: seen, buyer: { ...shopOrder().buyer, country: 'United States', email: 'market@example.com' }, ...over }));
  r = await buy({ market: undefined });
  ok(r.status === 409 && JSON.parse(r.text).error === 'market_changed', 'markets: an order from a page that showed other prices is refused', r.text);
  ok((await buy({ market: 'USD' })).status === 400, 'markets: nonsense is refused');
  r = await buy();
  const oid = JSON.parse(r.text).orderId, o = one(`SELECT currency, total_cents, buyer_currency, buyer_rate, buyer_shown, market_id FROM orders WHERE id = '${oid}'`);
  ok(r.status === 201 && o.currency === 'EUR' && o.total_cents === pv.totalCents && o.buyer_currency === 'USD' && o.buyer_rate === rate && o.market_id === id, 'markets: the order is in the store currency and keeps the buyer’s, with its rate', r.text + JSON.stringify(o));
  const usd = (n) => `US$${(n / 100).toFixed(2)}`, eur = (n) => `€${(n / 100).toFixed(2)}`;
  const guest = guestLinkFor(oid);
  r = await visitor.get(guest);
  ok(r.text.includes(usd(3 * 4900)) && r.text.includes(usd(read(pv.grandTotalCents))) && r.text.includes(`Billed as ${eur(pv.grandTotalCents)}`), 'markets: the order page reads in the buyer’s currency and says what is billed', (r.text.match(/US\$[\d.,]+/g) || []).join(' '));
  r = await admin.get(`/admin/orders/${oid}`);
  ok(r.text.includes('data-buyer-money') && r.text.includes(eur(pv.subtotalCents)), 'markets: staff see the store currency, and what the buyer reads');
  ok((await admin.get(`/admin/orders/print?doc=invoice&ids=${oid}`)).text.includes('Shown to the buyer as US$'), 'markets: the printed invoice is in the store currency and says it');
  // A new rate changes no order.
  sql("UPDATE fx_rates SET per_eur = 2 WHERE currency = 'USD'");
  ok((await visitor.get(guest)).text.includes(usd(read(pv.grandTotalCents))), 'markets: a new rate leaves the order as it was');
  r = await us.get(page, from('US'));
  ok(r.text.includes('$49.00') && r.text.includes('"rate":2'), 'markets: a price of its own stays, whatever the rate does');
  sql(`UPDATE fx_rates SET per_eur = ${rate} WHERE currency = 'USD'`);
  // Too old a rate is not used.
  sql("UPDATE fx_rates SET day = '2020-01-01'");
  ok((await us.get('/shop/market-lid', from('US'))).text.includes('€10.00') && (await admin.get(BASE)).text.includes('No exchange rate for United States'), 'markets: without a fresh rate it shows the store currency, and the admin says so');
  await admin.post(mine, { ...usa, currency: 'USD', own_rate: '1.5', percent: '10', rounding: '99' });
  ok((await us.get('/shop/market-lid', from('US'))).text.includes('$16.99'), 'markets: your own rate, a price change and rounding', ((await us.get('/shop/market-lid', from('US'))).text.match(/\$[\d.]+/g) || []).slice(0, 3).join(' '));
  r = await us.get('/shop?min=16&max=17', from('US'));
  ok(r.text.includes('href="/shop/market-lid"') && !r.text.includes(`href="/shop/${JAR}"`), 'markets: the price filter is in the visitor’s currency');
  ok((await visitor.get('/product-feed.xml', from('US'))).text.indexOf('USD') < 0, 'markets: the product feed keeps the store currency');
  await admin.post(`/admin/orders/${oid}/close`, { to: 'cancelled', restock: '1' });
  await admin.post(`${mine}/delete`, {});
  ok(one("SELECT value FROM cms_settings WHERE key = 'markets_on'").value === '0' && !(await us.get(page, from('US'))).text.includes('market-switch'), 'markets: deleted, the shop is as before');
  ok((await visitor.get(guest)).text.includes(usd(read(pv.grandTotalCents))), 'markets: and its orders still read the same');
}

console.log('Purchase orders');
{
  sql('DELETE FROM cms_login_attempts');
  const BASE = '/admin/purchases', JAR = 'bought-jar', LID = 'bought-lid', cost = (slug) => one(`SELECT cost_cents c FROM products WHERE slug = '${slug}'`).c, qty = (slug) => one(`SELECT qty q FROM stock WHERE slug = '${slug}'`).q;
  await admin.post('/admin/products/new', { ...newProduct, name: 'Bought Jar', slug: JAR, price: '49.00', status: 'active' });
  await admin.post('/admin/products/new', { ...newProduct, name: 'Bought Lid', slug: LID, price: '10.00', status: 'active' });
  sql(`UPDATE stock SET qty = 10 WHERE slug = '${JAR}'`); sql(`UPDATE products SET cost_cents = 1000 WHERE slug = '${JAR}'`);
  ok((await admin.get(BASE)).text.includes('No purchase orders yet') && !(await admin.get('/admin/stock')).text.includes('Incoming'), 'purchases: none to start with');
  ok((await admin.get(`${BASE}/new`)).loc === `${BASE}/suppliers/new`, 'purchases: first a supplier');
  for (const [bad, why] of [[{ name: '' }, 'supplier’s name'], [{ email: 'nope' }, 'not an email address'], [{ currency: 'XXQ' }, 'currency code']]) ok((await admin.post(`${BASE}/suppliers/new`, { name: 'Example Mint', currency: 'USD', ...bad })).text.includes(why), `purchases: supplier refused, ${why}`);
  r = await admin.post(`${BASE}/suppliers/new`, { name: 'Example Mint', email: 'mint@example.com', currency: 'usd', address: '1 Example Road\nExampletown', note: 'Net 30' });
  const sid = r.loc.split('=').pop();
  sql("UPDATE fx_rates SET day = date('now')");
  r = await admin.post(`${BASE}/new`, { supplier: sid });
  const po = r.loc, id = po.split('/').pop(), P = () => one(`SELECT * FROM purchase_orders WHERE id = ${id}`);
  ok(P().currency === 'USD' && Math.abs(P().rate - 1 / 1.0695) < 0.0001, 'purchases: a draft in the supplier’s currency, at the daily rate', String(P().rate));
  r = await admin.post(`${po}/add`, { items: [JAR, LID] });
  ok(one(`SELECT COUNT(*) n FROM purchase_lines WHERE po_id = ${id}`).n === 2, 'purchases: items picked');
  ok(!(await admin.get(po)).text.includes(`<option value="${JAR}"`), 'purchases: an item is on an order once');
  await admin.post(`${po}/lines`, { [`qty_${JAR}`]: '10', [`unit_${JAR}`]: '40.00', [`sku_${JAR}`]: 'MINT-1', [`qty_${LID}`]: '20', [`unit_${LID}`]: '5,00' });
  await admin.post(po, { rate: '0.5', freight: '50.00', other: '25.00', expected: '2099-02-01', deliver_to: 'Example Shop\n2 Example Street', message: 'Please pack well', reference: 'Q-77' });
  ok((await admin.post(po, { rate: '0' })).loc === po && P().rate === 0.5 && P().freight_cents === 5000 && P().other_cents === 2500, 'purchases: costs saved, a rate of 0 refused');
  // Goods 500.00 USD = 250.00; 50.00 USD and 25.00 more make 300.00: a fifth on top of each price.
  r = await admin.get(po);
  ok(r.text.includes('€24.00') && r.text.includes('€3.00') && r.text.includes('US$550.00') && r.text.includes('€300.00'), 'purchases: what each item costs, with its share of freight and customs');
  ok((await admin.get(`${po}/receive`)).loc === po, 'purchases: a draft can’t be received');
  const LOGLEN = fs.readFileSync(LOG, 'utf8').length, mailed = () => fs.readFileSync(LOG, 'utf8').slice(LOGLEN);
  r = await admin.post(`${po}/order`, { email: '1' });
  ok(P().status === 'ordered' && P().emailed_at > 0 && /Purchase order PO-0*\d+ from/.test(mailed()) && mailed().includes('mint@example.com'), 'purchases: ordered, and emailed to the supplier');
  r = await admin.get('/admin/stock');
  ok(r.text.includes('Incoming') && /Bought Jar[\s\S]*?<td class="num">10<\/td>/.test(r.text), 'purchases: the inventory shows what is coming');
  r = await admin.get(`${po}/print`);
  ok(r.text.includes('Please pack well') && r.text.includes('MINT-1') && r.text.includes('2 Example Street') && r.text.includes('Q-77') && !r.text.includes('Net 30') && !r.text.includes('€'), 'purchases: on paper, without notes or your own costs');
  r = await admin.get(`${po}/items.csv`);
  ok(r.text.startsWith('item,handle,supplier_item_number') && r.text.includes(`Bought Jar,${JAR},MINT-1,10,40.00,USD,0`), 'purchases: as a file', r.text.slice(0, 200));

  const token = async () => (await admin.get(`${po}/receive`)).text.match(/name="token" value="([^"]+)"/)[1], first = await token();
  await admin.post(`${po}/receive`, { token: first, [`got_${JAR}`]: '5', [`got_${LID}`]: '20', note: 'Rest next week' });
  ok(qty(JAR) === 15 && qty(LID) === 20 && cost(JAR) === 1467 && cost(LID) === 300, 'purchases: received in part, stock and average cost follow', `${qty(JAR)} ${cost(JAR)} ${cost(LID)}`);
  await admin.post(`${po}/receive`, { token: first, [`got_${JAR}`]: '5' });
  ok(qty(JAR) === 15, 'purchases: the same form sent twice counts once');
  ok((await admin.get(po)).text.includes('Partly received') && (await admin.get(po)).text.includes('Rest next week'), 'purchases: it says what arrived');
  await admin.post(`${po}/lines`, { [`qty_${JAR}`]: '2', [`unit_${JAR}`]: '40.00' });
  ok(one(`SELECT qty q FROM purchase_lines WHERE po_id = ${id} AND slug = '${JAR}'`).q === 10, 'purchases: never fewer than already came');
  await admin.post(`${po}/receive`, { token: await token(), [`got_${JAR}`]: '5' });
  ok(P().status === 'closed' && qty(JAR) === 20 && cost(JAR) === 1700, 'purchases: complete, so it closes', `${P().status} ${cost(JAR)}`);
  ok((await admin.get(`${po}/receive`)).loc === po, 'purchases: nothing more to receive');

  // A sale keeps the cost of its day.
  const sale = await visitor.req('POST', '/api/cms/orders', { json: { ...shopOrder(), lines: [{ slug: JAR, qty: 1 }] }, origin: W });
  const oid = JSON.parse(sale.text).orderId;
  await admin.post(`/admin/orders/${oid}/mark-paid`, {});
  ok(one(`SELECT cost_cents c FROM order_lines WHERE order_id = '${oid}'`).c === 1700, 'purchases: a sale remembers what the item cost', JSON.stringify(sql(`SELECT o.status, l.cost_cents FROM orders o JOIN order_lines l ON l.order_id = o.id WHERE o.id = '${oid}'`)));
  sql(`UPDATE products SET cost_cents = 9900 WHERE slug = '${JAR}'`);
  ok(one(`SELECT cost_cents c FROM order_lines WHERE order_id = '${oid}'`).c === 1700, 'purchases: whatever it costs later');

  // What items cost never reaches a buyer or a program: a cost no other number on these pages has.
  await admin.post('/admin/products/new', { ...newProduct, name: 'Secret Tee', slug: 'secret-tee', price: '49.00', status: 'active' });
  await admin.post('/admin/products/secret-tee/options', { name_0: 'Size', values_0: 'S, M' });
  sql("UPDATE product_variants SET cost_cents = 73913 WHERE product_slug = 'secret-tee'"); sql("UPDATE products SET cost_cents = 73914, images = '[\"/img/one.webp\"]' WHERE slug = 'secret-tee'"); sql("UPDATE stock SET qty = 5 WHERE slug LIKE 'secret-tee%'");
  const vk = one("SELECT slug s FROM stock WHERE slug LIKE 'secret-tee:%'").s, hadFeed = one("SELECT value v FROM cms_settings WHERE key = 'product_feed'")?.v ?? null, shows = [];
  sql("INSERT INTO cms_settings (key, value) VALUES ('product_feed', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  for (const p of ['/shop/secret-tee', '/shop', '/search?q=secret', `/api/cms/cart-lines?keys=${encodeURIComponent(vk)}`, '/product-feed.xml', '/sitemap.xml']) { const x = await visitor.get(p); if (x.status !== 200 || !/secret-tee|Secret Tee/.test(x.text)) shows.push(`${p} ${x.status}`); if (/7391[34]|739[.,]1[34]/.test(x.text)) shows.push(`cost in ${p}`); }
  ok(!shows.length, 'purchases: buyers never see what an item costs', shows.join(', '));
  sql(hadFeed === null ? "DELETE FROM cms_settings WHERE key = 'product_feed'" : `UPDATE cms_settings SET value = '${hadFeed}' WHERE key = 'product_feed'`);
  // A page opened before goods arrived: the average they made stays, a cost that was typed counts.
  const st = (await admin.get('/admin/products/secret-tee')).text, vid = vk.split(':')[1], shownCost = st.match(new RegExp(`name="was_cost_${vid}" value="([^"]*)"`))?.[1];
  ok(shownCost === '739.13' && st.includes('name="cost_was" value="739.14"'), 'purchases: the product page remembers the costs it showed', String(shownCost));
  sql(`UPDATE product_variants SET cost_cents = 80000 WHERE product_slug = 'secret-tee' AND id = '${vid}'`); sql("UPDATE products SET cost_cents = 81000 WHERE slug = 'secret-tee'");
  await admin.post('/admin/products/secret-tee/variants', { [`price_${vid}`]: '48.00', [`cost_${vid}`]: '739.13', [`was_cost_${vid}`]: '739.13' });
  await admin.post('/admin/products/secret-tee', { ...newProduct, name: 'Secret Tee', slug: 'secret-tee', price: '49.00', status: 'active', cost: '739.14', cost_was: '739.14' });
  const kept = one(`SELECT v.cost_cents v, v.price_cents r, p.cost_cents p FROM product_variants v JOIN products p ON p.slug = v.product_slug WHERE v.id = '${vid}'`);
  ok(kept.v === 80000 && kept.r === 4800 && kept.p === 81000, 'purchases: an old page does not put an old cost back', JSON.stringify(kept));
  await admin.post('/admin/products/secret-tee/variants', { [`price_${vid}`]: '48.00', [`cost_${vid}`]: '739.13', [`was_cost_${vid}`]: '800.00' });
  await admin.post('/admin/products/secret-tee', { ...newProduct, name: 'Secret Tee', slug: 'secret-tee', price: '49.00', status: 'active', cost: '739.14', cost_was: '810.00' });
  ok(one(`SELECT cost_cents c FROM product_variants WHERE id = '${vid}'`).c === 73913 && one("SELECT cost_cents c FROM products WHERE slug = 'secret-tee'").c === 73914, 'purchases: a new cost does');
  // The next order starts from the last one.
  const next = (await admin.post(`${BASE}/new`, { supplier: sid })).loc, nid = next.split('/').pop();
  await admin.post(`${next}/add`, { items: [JAR] });
  const l = one(`SELECT qty q, unit_cents u, supplier_sku s FROM purchase_lines WHERE po_id = ${nid}`);
  ok(l.q === 10 && l.u === 4000 && l.s === 'MINT-1' && one(`SELECT deliver_to d FROM purchase_orders WHERE id = ${nid}`).d.includes('2 Example Street'), 'purchases: the next one starts from the last');
  await admin.post(`${next}/delete`, {});
  ok(one(`SELECT COUNT(*) n FROM purchase_orders WHERE id = ${nid}`).n === 0, 'purchases: a draft can be deleted');
  await admin.post(`${po}/delete`, {});
  ok(!!P(), 'purchases: an order that was placed can’t');
  await admin.post(`${BASE}/suppliers/${sid}/archive`, {});
  ok(one(`SELECT archived a FROM suppliers WHERE id = ${sid}`).a === 1 && (await admin.get(`${BASE}?tab=closed&supplier=${sid}`)).text.includes('Example Mint'), 'purchases: a supplier with orders is archived, not deleted');
  ok((await new Browser().get(BASE)).loc?.startsWith('/admin/login'), 'purchases: for staff only');
}

console.log('Transfers between locations');
{
  sql('DELETE FROM cms_login_attempts');
  const BASE = '/admin/transfers', JAR = 'moved-jar', at = (name) => one(`SELECT COALESCE((SELECT v.qty FROM stock_levels v JOIN stock_locations l ON l.id = v.location_id WHERE v.slug = '${JAR}' AND l.name = '${name}'), 0) q`).q;
  await admin.post('/admin/products/new', { ...newProduct, name: 'Moved Jar', slug: JAR, price: '49.00', status: 'active' });
  sql(`UPDATE stock SET qty = 20 WHERE slug = '${JAR}'`);
  ok((await admin.get(BASE)).text.includes('Transfers need two locations') && (await admin.get(`${BASE}/new`)).loc === '/admin/settings/locations', 'transfers: they need two locations');
  for (const name of ['Warehouse', 'Stall']) await admin.post('/admin/settings/locations/new', { name, scope: 'rest', active: '1', ...(name === 'Warehouse' ? { online: '1' } : {}) });
  const [w, st] = sql('SELECT id FROM stock_locations ORDER BY id').map((x) => String(x.id));
  ok((await admin.get('/admin/stock')).text.includes('href="/admin/transfers"') && at('Warehouse') === 20, 'transfers: reached from the inventory');
  ok((await admin.post(`${BASE}/new`, { from: w, to: w })).loc === `${BASE}/new`, 'transfers: not to itself');
  const t = (await admin.post(`${BASE}/new`, { from: w, to: st })).loc, S = () => one(`SELECT status s FROM stock_transfers WHERE id = ${t.split('/').pop()}`).s;
  await admin.post(`${t}/add`, { items: [JAR] });
  await admin.post(`${t}/lines`, { [`qty_${JAR}`]: '50' });
  r = await admin.get(t);
  ok(r.text.includes('Too few') && /<button[^>]*disabled[^>]*>Mark as sent/.test(r.text), 'transfers: it says when there are too few');
  await admin.post(`${t}/send`, {});
  ok(S() === 'draft' && at('Warehouse') === 20, 'transfers: and nothing leaves');
  await admin.post(`${t}/lines`, { [`qty_${JAR}`]: '12' });
  await admin.post(t, { tracking: 'TRACK-9', expected: '2020-01-01', note: 'Handle with care' });
  await admin.post(`${t}/send`, {});
  ok(S() === 'sent' && at('Warehouse') === 8 && qty(JAR) === 8 && (await visitor.get(`/shop/${JAR}`)).text.includes('8 '), 'transfers: sent, they left');
  ok((await admin.get('/admin/stock')).text.includes('In transfer') && (await admin.get(`${BASE}?tab=sent`)).text.includes('Late'), 'transfers: the inventory shows them, and one that is late');
  r = await admin.get(`${t}/print`);
  ok(r.text.includes('TRACK-9') && r.text.includes('Handle with care') && r.text.includes('Moved Jar'), 'transfers: a packing list');
  const token = (await admin.get(`${t}/receive`)).text.match(/name="token" value="([^"]+)"/)[1];
  await admin.post(`${t}/receive`, { token, [`got_${JAR}`]: '7' });
  await admin.post(`${t}/receive`, { token, [`got_${JAR}`]: '7' });
  ok(at('Stall') === 7 && (await admin.get(t)).text.includes('Partly received'), 'transfers: received in part, once');
  await admin.post(`${t}/back`, {});
  ok(at('Warehouse') === 13 && S() === 'cancelled' && (await admin.get(t)).text.includes('5 went back'), 'transfers: the rest went back');
  ok((await new Browser().get(BASE)).loc?.startsWith('/admin/login'), 'transfers: for staff only');
  // The other sections test a shop with one count per item.
  for (const table of ['stock_transfer_receipts', 'stock_transfer_lines', 'stock_transfers', 'stock_levels', 'stock_locations']) sql(`DELETE FROM ${table}`);
}

console.log('Local delivery');
{
  sql('DELETE FROM cms_login_attempts');
  const ZONES = '/admin/settings/shipping', JAR = 'near-jar', LOGLEN = fs.readFileSync(LOG, 'utf8').length, mailed = () => fs.readFileSync(LOG, 'utf8').slice(LOGLEN);
  await admin.post('/admin/products/new', { ...newProduct, name: 'Near Jar', slug: JAR, price: '49.00', status: 'active' });
  sql(`UPDATE stock SET qty = 20 WHERE slug = '${JAR}'`);
  const rate = (over = {}) => ({ name: 'Tallinn', scope: 'list', countries: ['EE'], rate_id_0: '', rate_name_0: 'We bring it', rate_price_0: '5', rate_kind_0: 'local', rate_codes_0: '101*, 10900', rate_times_0: 'daily 9-12 max 1\ndaily 17:00-20:00', rate_notice_0: '0', rate_ahead_0: '3', rate_closed_0: '', ...over });
  for (const [bad, why] of [[{ rate_codes_0: '' }, 'postal codes you deliver to'], [{ rate_codes_0: '10 to €' }, 'is not a postal code'], [{ rate_times_0: 'Mon 12-9' }, 'Mon 12-9'], [{ rate_ahead_0: '99' }, 'days ahead'], [{ rate_notice_0: 'x' }, 'whole number of hours'], [{ rate_closed_0: '24.12.' }, 'not a date']]) { r = await admin.post(`${ZONES}/new`, rate(bad)); ok(r.status === 200 && r.text.includes(why), `local delivery: refused, ${why}`, r.loc ?? r.text.match(/flash[^>]*>[^<]*/)?.[0]); }
  r = await admin.post(`${ZONES}/new`, rate());
  const z = one("SELECT id FROM shipping_zones WHERE name = 'Tallinn'").id, R = () => one(`SELECT * FROM shipping_rates WHERE zone_id = ${z}`);
  ok(r.loc === ZONES && R().kind === 'ship' && R().local_codes.includes('101*') && JSON.parse(R().local_windows).length === 2 && R().local_notice_h === 0, 'local delivery: a rate with its area and times', JSON.stringify(R()));
  r = await admin.get(`${ZONES}/${z}`);
  ok(r.text.includes('Every day 09:00-12:00 max 1') && /<option value="local" selected/.test(r.text), 'local delivery: the form shows them again');
  const L = [{ slug: JAR, qty: 1 }], ask = async (postalCode) => JSON.parse((await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: L, country: 'Estonia', ...(postalCode ? { postalCode } : {}) }, origin: W })).text).shipping;
  const none = await ask(), far = await ask('80100'), near = await ask('10117');
  ok(none.asksPostal === true && none.error?.includes('postal code') && !none.rates.length && far.error?.includes('deliver to this postal code'), 'local delivery: the checkout asks for the postal code first', JSON.stringify([none, far]));
  const times = near.rates[0]?.local ?? [], at = times.find((t) => t.from === '09:00' && t !== times[0]);
  ok(times.length >= 5 && near.rates[0].priceCents === 500 && !!at, 'local delivery: near enough, the free times are offered', JSON.stringify(near));
  const rid = near.rates[0].id, buy = (over = {}, postalCode = '10117', email = 'near@example.com') => checkout(shopOrder({ lines: L, buyer: { name: 'Near Buyer', email, country: 'Estonia', address: '1 Example Street', city: 'Tallinn', postalCode, phone: '+372 5 000 000' }, shippingRate: rid, ...over }));
  r = await buy(); ok(r.status === 400 && JSON.parse(r.text).field === 'delivery', 'local delivery: an order needs a time', r.text);
  r = await buy({ delivery: at }, '80100'); ok(r.status === 400, 'local delivery: not outside the area', r.text);
  r = await buy({ delivery: at });
  const id = JSON.parse(r.text).orderId;
  ok(r.status === 201 && order(id).local_delivery === `${at.on} 09:00-12:00` && order(id).shipping_cents === 500, 'local delivery: ordered for that time', r.text);
  r = await buy({ delivery: at }, '10117', 'near2@example.com');
  ok(r.status === 409 && JSON.parse(r.text).error === 'delivery_changed' && !JSON.parse(r.text).times.some((t) => t.on === at.on && t.from === '09:00') && one(`SELECT qty q FROM stock WHERE slug = '${JAR}'`).q === 19, 'local delivery: a time that is full is refused with the ones left', r.text.slice(0, 300));

  ok((await visitor.get('/shop/checkout')).text.includes('delivery-box'), 'local delivery: the checkout has a place for the time');
  r = await admin.get(`/admin/orders/${id}`);
  ok(r.text.includes('09:00–12:00') && !r.text.includes('local-out'), 'local delivery: staff see the time; an unpaid order can’t leave');
  await admin.post(`/admin/orders/${id}/local-out`, {}); ok(order(id).status !== 'shipped', 'local delivery: also not by hand');
  await admin.post(`/admin/orders/${id}/mark-paid`, {});
  await admin.post(`/admin/orders/${id}/delivery-time`, { on: at.on, from: '15:00', to: '14:00' });
  ok(order(id).local_delivery === `${at.on} 09:00-12:00`, 'local delivery: a time ends after it begins');
  await admin.post(`/admin/orders/${id}/delivery-time`, { on: at.on, from: '14:00', to: '15:00', notify: '1' });
  ok(order(id).local_delivery === `${at.on} 14:00-15:00` && mailed().includes(`New delivery time for order ${id}`), 'local delivery: moved, and the buyer is told');
  r = await admin.get('/admin/orders/deliveries');
  ok(r.text.includes(id) && r.text.includes('14:00–15:00') && r.text.includes('Near Buyer') && (await admin.get('/admin/orders')).text.includes('/admin/orders/deliveries'), 'local delivery: the list by day');
  r = await admin.get(`/admin/orders/deliveries/print?day=${at.on}`);
  ok(r.text.includes('1 Example Street') && r.text.includes('Near Jar') && r.headers.get('cache-control') === 'no-store' && (await admin.get('/admin/orders/deliveries/print?day=x')).status === 404, 'local delivery: the route on paper');
  cspCheck('deliveries on paper');
  ok((await admin.get(`/admin/orders/print?doc=slip&ids=${id}`)).text.includes('14:00–15:00'), 'local delivery: the packing slip has the time');
  await admin.post(`/admin/orders/${id}/local-out`, { notify: '1' });
  ok(order(id).status === 'shipped' && mailed().includes(`Order ${id} is out for delivery`) && (await admin.get(`/admin/orders/${id}`)).text.includes('Out for delivery'), 'local delivery: out for delivery, and the buyer is told');
  await admin.post(`/admin/orders/${id}/delivery-time`, { on: at.on, from: '16:00', to: '17:00' });
  ok(order(id).local_delivery.endsWith('14:00-15:00'), 'local delivery: once it left, the time stays');
  await admin.post(`/admin/orders/${id}/delivered`, {});
  ok(!(await admin.get('/admin/orders/deliveries')).text.includes(id), 'local delivery: delivered, so off the list');
  // Turned off again: the zone goes, the order keeps what it was.
  await admin.post(`${ZONES}/${z}/delete`, {});
  ok((await admin.get(`/admin/orders/${id}`)).text.includes('14:00–15:00'), 'local delivery: an order keeps its time when the rate is gone');
  ok((await new Browser().get('/admin/orders/deliveries')).loc?.startsWith('/admin/login'), 'local delivery: for staff only');
}

console.log('Exchange at the counter');
{
  sql('DELETE FROM cms_login_attempts');
  const [OLD, NEW] = ['till-mug', 'till-cup'], qty = (slug) => one(`SELECT qty q FROM stock WHERE slug = '${slug}'`).q, keep = sql("SELECT key, value FROM cms_settings WHERE key LIKE 'pos_%'");
  for (const [slug, name, price] of [[OLD, 'Till Mug', '20.00'], [NEW, 'Till Cup', '20.00']]) await admin.post('/admin/products/new', { ...newProduct, name, slug, price, status: 'active' });
  sql(`UPDATE stock SET qty = 5 WHERE slug IN ('${OLD}', '${NEW}')`);
  await admin.post('/admin/settings/pos', { pos_enabled: '1', pos_country: 'DE' });
  const till = async (path, body) => { const x = await admin.req(body ? 'POST' : 'GET', `/admin/pos${path}`, body ? { json: body, origin: W } : {}); return { status: x.status, text: x.text, json: JSON.parse(x.text) }; };
  ok((await admin.get('/admin/pos')).status === 200 && !(await admin.get('/admin/pos')).text.includes('data-open-exchange'), 'till exchange: off until the owner sets the days');
  ok((await admin.post('/admin/settings/pos', { pos_enabled: '1', pos_country: 'DE', pos_exchange_days: '999' })).loc === '/admin/settings/pos' && !(await admin.get('/admin/pos')).text.includes('data-open-exchange'), 'till exchange: not for more than a year');
  await admin.post('/admin/settings/pos', { pos_enabled: '1', pos_country: 'DE', pos_exchange_days: '30' });
  ok((await admin.get('/admin/pos')).text.includes('data-open-exchange'), 'till exchange: on');
  // An online order, shipped.
  const id = JSON.parse((await checkout(shopOrder({ lines: [{ slug: OLD, qty: 2 }], buyer: { ...shopOrder().buyer, email: 'mug@example.com' } }))).text).orderId;
  ok((await till(`/exchange?order=${id}`)).status === 409, 'till exchange: not before it shipped');
  await admin.post(`/admin/orders/${id}/mark-paid`, {});
  sql(`UPDATE orders SET status = 'shipped' WHERE id = '${id}'`);
  let x = await till(`/exchange?order=${id}`);
  ok(x.status === 200 && x.json.lines[0].left === 2 && !/mug@example|Hauptstr|Shop Buyer/.test(x.text), 'till exchange: found by its number, without the buyer', x.text);
  const body = { lines: [{ slug: NEW, qty: 1 }], codes: [], tip: null, note: null, email: null, location: null, exchange: { order: id, lines: [{ slug: OLD, qty: 1 }], reason: 'changed_mind', restock: true } };
  x = await till('/quote', body);
  ok(x.json.due === 0 && x.json.rows.some((row) => row[0] === 'Returned items'), 'till exchange: an even swap costs nothing', x.text);
  x = await till('/charge', { ...body, key: 'ab'.repeat(16), expect: 0 });
  const nid = x.json.sale?.id;
  ok(x.json.sale?.state === 'paid' && /Keep the returned/.test(x.json.sale.back.text) && order(nid).status === 'shipped' && order(nid).total_cents === 0 && qty(OLD) === 4 && qty(NEW) === 4, 'till exchange: done at once, both counts right', x.text);
  r = await admin.get(`/admin/pos/sales/${nid}/receipt`);
  ok(r.text.includes('Exchange credit') && r.text.includes('<svg') && !r.text.includes('Paid in Bitcoin'), 'till exchange: a receipt with the order number as a code');
  ok((await admin.get(`/admin/orders/${id}`)).text.includes(nid) && !(await admin.get(`/admin/orders/${id}`)).text.includes('Items received</button>'), 'till exchange: on the old order too, already received');
  // A cashier with nothing but the till: a few wrong numbers, then a pause. The owner has none.
  await admin.post('/admin/settings/staff/add', { email: 'cashier@example.com', password: 'cashier password 1', name: 'Cashier', perm: ['pos'] });
  const cashier = new Browser(); await cashier.post('/admin/login', { email: 'cashier@example.com', password: 'cashier password 1' });
  await cashier.post('/admin/settings/staff/password', { current: 'cashier password 1', password: 'my own new password 9' });
  ok((await cashier.get(`/admin/pos/exchange?order=${id}`)).status === 200 && (await cashier.get(`/admin/orders/${id}`)).status === 403, 'till exchange: a cashier can, without opening the order');
  for (let i = 0; i < 6; i++) await cashier.get(`/admin/pos/exchange?order=EXM-20260101-0000000${i}`);
  ok((await cashier.get(`/admin/pos/exchange?order=${id}`)).status === 429 && (await cashier.req('POST', '/admin/pos/quote', { json: body, origin: W })).status === 429 && (await till(`/exchange?order=${id}`)).status !== 429, 'till exchange: order numbers can’t be tried out');
  sql("DELETE FROM cms_login_attempts"); sql("DELETE FROM cms_sessions WHERE subject_id IN (SELECT id FROM cms_admins WHERE email = 'cashier@example.com')"); sql("DELETE FROM cms_admins WHERE email = 'cashier@example.com'");
  ok((await new Browser().get(`/admin/pos/exchange?order=${id}`)).loc?.startsWith('/admin/login'), 'till exchange: for staff only');
  // The lists of the shop are counted further down.
  sql(`UPDATE products SET status = 'archived' WHERE slug IN ('${OLD}', '${NEW}')`);
  sql("DELETE FROM cms_settings WHERE key LIKE 'pos_%'"); for (const k of keep) sql(`INSERT INTO cms_settings (key, value) VALUES ('${k.key}', '${k.value}')`);
}

console.log('Rules');
{
  sql('DELETE FROM cms_login_attempts');
  const HOME = '/admin/settings/rules', JAR = 'rule-jar', LOGLEN = fs.readFileSync(LOG, 'utf8').length, mailed = () => fs.readFileSync(LOG, 'utf8').slice(LOGLEN), cron = () => fetch(`${W}/__scheduled?cron=*+*+*+*+*`);
  await admin.post('/admin/products/new', { ...newProduct, name: 'Rule Jar', slug: JAR, price: '30.00', status: 'active' });
  sql(`UPDATE stock SET qty = 9 WHERE slug = '${JAR}'`);
  ok((await admin.get(HOME)).text.includes('No rules yet') && (await admin.get('/admin/settings')).text.includes(HOME), 'rules: none to start with');
  ok((await admin.get(`${HOME}/new?start=loyal`)).text.includes('value="regular"') && (await admin.get(`${HOME}/new?start=constructor`)).status === 200, 'rules: examples to start from');
  const f = { name: 'Big jar', event: 'order.paid', stock_at: '', products: JAR, min: '70', max: '', code: '', buyer: '', orders: '', spent: '', company: '', countries: 'DE', owner: '1', note: 'Pack it well', order_tags: 'big, jar', customer_tags: 'jar fan' };
  r = await admin.post(`${HOME}/new`, { ...f, min: 'lots' });
  ok(r.status === 200 && r.text.includes('smallest total') && r.text.includes('value="lots"') && r.text.includes('value="big, jar"'), 'rules: a mistake is named and nothing typed is lost');
  r = await admin.post(`${HOME}/new`, f);
  const id = one("SELECT id FROM auto_rules WHERE name = 'Big jar'")?.id;
  r = await admin.get(HOME);
  ok(!!id && r.text.includes('the total is at least €70.00') && r.text.includes('it has Rule Jar') && r.text.includes('tag the customer jar fan'), 'rules: the list says it in words', r.text.match(/When:[\s\S]{0,300}/)?.[0]);
  await admin.post(`${HOME}/new`, { ...f, name: 'Jars low', event: 'stock.low', stock_at: '7', owner: '1' });
  const low = one("SELECT * FROM auto_rules WHERE name = 'Jars low'");
  ok(low.stock_at === 7 && low.conditions === `{"products":["${JAR}"]}`, 'rules: low stock keeps only its own conditions', JSON.stringify(low));
  const place = async (qty) => JSON.parse((await checkout(shopOrder({ lines: [{ slug: JAR, qty }], buyer: { ...shopOrder().buyer, email: 'jar@example.com' } }))).text).orderId;
  const a = await place(1), b = await place(2);
  for (const o of [a, b]) await admin.post(`/admin/orders/${o}/mark-paid`, {});
  ok((await cron()).status === 200, 'rules: the every-minute job runs');
  for (let i = 0; i < 20 && one('SELECT COUNT(*) n FROM rule_events').n; i++) await sleep(500);
  const log = mailed();
  ok(log.includes(`- ${b}: €`) && !log.includes(`- ${a}: €`) && log.includes('Pack it well') && /Rule Jar: 6 left/.test(log), 'rules: the large order and the low item are emailed', log.slice(-900));
  ok(sql(`SELECT tag FROM order_tags WHERE order_id = '${b}'`).length === 2 && !sql(`SELECT tag FROM order_tags WHERE order_id = '${a}'`).length, 'rules: only the one that fits is tagged');
  ok((await admin.get(`/admin/orders/${b}`)).text.includes('Rule “Big jar”: order tagged big, jar; customer tagged jar fan'), 'rules: the timeline says so');
  r = await admin.get(`${HOME}/${id}?try=1`);
  ok(r.text.includes('of your last') && r.text.includes(b) && !r.text.includes(a), 'rules: tried on the last orders, nothing sent');
  await admin.post(`${HOME}/${id}/off`, {}); await admin.post(`${HOME}/${low.id}/delete`, {});
  ok(one(`SELECT enabled e FROM auto_rules WHERE id = ${id}`).e === 0 && one('SELECT COUNT(*) n FROM auto_rules').n === 1, 'rules: turned off, deleted');
  ok((await new Browser().get(HOME)).loc?.startsWith('/admin/login'), 'rules: for the owner only');
  await admin.post(`${HOME}/${id}/delete`, {}); sql(`UPDATE products SET status = 'archived' WHERE slug = '${JAR}'`);
}

console.log('Content types');
{
  sql('DELETE FROM cms_login_attempts');
  const T = '/admin/content/types', JAR = 'content-jar';
  ok((await admin.get(T)).text.includes('No content types yet') && (await admin.get('/admin/pages')).text.includes(`href="${T}"`), 'content types: under Content, with examples to start from');
  for (const k of ['sizes', 'makers', 'materials', 'faq']) ok((await admin.get(`${T}/new?start=${k}`)).status === 200, `content types: the example "${k}" opens`);
  ok((await admin.post(`${T}/new`, { name: 'New', handle: 'new' })).text.includes('URL name: lowercase letters'), 'content types: a reserved name is refused');
  r = await admin.post(`${T}/new`, { name: 'Makers', pages: '1', description: 'The people behind it.', label_0: 'Place', type_0: 'text', label_1: 'Story', type_1: 'markdown' });
  await admin.post(`${T}/new`, { name: 'Size guides', label_0: 'Sizes', type_0: 'table' });
  ok(r.loc === `${T}/makers` && one("SELECT fields v FROM content_types WHERE handle = 'makers'").v === '[{"key":"place","label":"Place","type":"text"},{"key":"story","label":"Story","type":"markdown"}]', 'content types: made, with fields');
  r = await admin.post(`${T}/size-guides/new`, { title: 'Rings', ef_sizes: 'one line' });
  ok(r.text.includes('“Sizes” needs a first line') && r.text.includes('value="Rings"'), 'content types: a wrong value is said, and what was typed stays');
  await admin.post(`${T}/size-guides/new`, { title: 'Rings', ef_sizes: 'Size\tmm\n52\t16.6' });
  r = await admin.post(`${T}/makers/new`, { title: 'Ann Example', ef_place: 'Bonn <b>', ef_story: 'She **casts** <script>alert(1)</script> silver.', seo_description: 'Meet Ann.' });
  ok(r.loc === `${T}/makers/ann-example`, 'content types: an entry', r.loc);
  await admin.post(`${T}/makers/new`, { title: 'Bob Hidden', status: 'hidden' });
  // A product points to them.
  await admin.post('/admin/products/new', { ...newProduct, name: 'Content Jar', slug: JAR, price: '20.00', status: 'active' });
  ok((await admin.get('/admin/settings/custom-fields?content=makers')).text.includes('value="entries:makers" selected'), 'content types: the custom field to add is picked already');
  ok((await admin.post('/admin/settings/custom-fields', { resource: 'product', type: 'entries:nope', label: 'X' })).status === 303 && one("SELECT COUNT(*) n FROM custom_field_defs WHERE label = 'X'").n === 0, 'content types: a field needs a type that exists');
  await admin.post('/admin/settings/custom-fields', { resource: 'product', type: 'entries:makers', label: 'Made by', key: 'maker', show: '1' });
  await admin.post('/admin/settings/custom-fields', { resource: 'product', type: 'entries:size-guides', label: 'Size guide', key: 'sizeguide', show: '1' });
  r = await admin.get(`/admin/products/${JAR}`);
  ok(/<select id="cf-maker"[^>]*multiple/.test(r.text) && r.text.includes('Bob Hidden (hidden)'), 'content types: picked on the product page');
  const { slug: _s, ...edit } = newProduct;
  await admin.post(`/admin/products/${JAR}`, { ...edit, name: 'Content Jar', price: '20.00', status: 'active', cf_maker: ['', 'ann-example', 'bob-hidden'], cf_sizeguide: ['', 'rings'] });
  ok(one(`SELECT value v FROM custom_field_values WHERE entity_id = '${JAR}' AND key = 'maker'`)?.v === 'ann-example,bob-hidden', 'content types: saved on the product', JSON.stringify(one(`SELECT value v FROM custom_field_values WHERE entity_id = '${JAR}' AND key = 'maker'`)));
  r = await visitor.get(`/shop/${JAR}`);
  ok(r.text.includes('<a href="/info/makers/ann-example">Ann Example</a>') && !r.text.includes('Bob Hidden') && /<details class="entry-open"><summary><span>Size guide<\/span>: Rings<\/summary>/.test(r.text) && r.text.includes('<td>16.6</td>'), 'content types: the product links to the maker and holds the size guide');
  r = await visitor.get('/info/makers/ann-example');
  ok(r.status === 200 && r.text.includes('<strong>casts</strong>') && !r.text.includes('<script>alert(1)') && r.text.includes('Bonn &lt;b&gt;') && r.text.includes('content="Meet Ann."') && r.text.includes(`href="/shop/${JAR}"`), 'content types: the maker’s page, safe, with the product');
  cspCheck('content entry page');
  ok((await visitor.get('/info/makers')).text.includes('Ann Example') && (await visitor.get('/info/makers/bob-hidden')).status === 404 && (await visitor.get('/info/size-guides')).status === 404 && (await visitor.get('/info/size-guides/rings')).status === 404, 'content types: a list; nothing for hidden entries or types without pages');
  ok(JSON.parse((await visitor.get('/api/cms/search?q=casts')).text).entries[0]?.url === '/info/makers/ann-example', 'content types: in the search other sites use');
  ok((await visitor.get('/search?q=casts')).text.includes('/info/makers/ann-example') && (await visitor.get('/sitemap.xml')).text.includes('/info/makers/ann-example') && !(await visitor.get('/sitemap.xml')).text.includes('bob-hidden'), 'content types: in search and the sitemap');
  ok((await admin.get('/admin/products/export.csv')).text.includes('"ann-example, bob-hidden"'), 'content types: in the product file');
  // A collection takes several entries too, in the order they were picked.
  await admin.post('/admin/settings/custom-fields', { resource: 'collection', type: 'entries:makers', label: 'Makers here', key: 'makershere', show: '1' });
  await admin.post(`${T}/makers/new`, { title: 'Cat Example' });
  await admin.post('/admin/collections/new', { title: 'By makers', handle: 'by-makers', kind: 'manual', status: 'active', sort: 'manual', cf_makershere: ['', 'cat-example', 'ann-example'] });
  r = await visitor.get('/collections/by-makers');
  ok(one("SELECT value v FROM custom_field_values WHERE resource = 'collection' AND entity_id = 'by-makers'")?.v === 'cat-example,ann-example' && r.text.indexOf('Cat Example') > 0 && r.text.indexOf('Cat Example') < r.text.indexOf('Ann Example'), 'content types: several entries on a collection, in their order');
  await admin.post('/admin/collections/by-makers/delete', {}); await admin.post('/admin/settings/custom-fields/collection/makershere/delete', {}); await admin.post(`${T}/makers/cat-example/delete`, {});
  // The theme section.
  const before = JSON.parse((await admin.get('/admin/theme/editor')).text.match(/id="editor-data">([\s\S]*?)<\/script>/)[1]);
  ok(before.contentTypes.some((x) => x.value === 'makers') && before.links.some((x) => x.url === '/info/makers/ann-example'), 'content types: in the theme editor');
  const theme = structuredClone(before.theme); theme.groups.home.push({ id: 'cmakers', type: 'content-list', settings: { content: 'makers', layout: 'cards' } }, { id: 'csizes', type: 'content-list', settings: { content: 'size-guides', layout: 'cards' } });
  await admin.req('POST', '/admin/theme/draft', { json: theme }); await admin.post('/admin/theme/publish', {});
  r = await visitor.get('/');
  ok(r.text.includes('id="s-cmakers"') && r.text.includes('href="/info/makers/ann-example"') && /id="s-csizes"[\s\S]*<details class="entry-open">/.test(r.text), 'content types: a theme section, as cards or as rows that open');
  // As it was: the theme tests further down start from an untouched theme.
  sql('DELETE FROM theme_history'); sql('DELETE FROM theme');
  // A field that goes, a type in use, and staff without the Content area.
  await admin.post(`${T}/makers/edit`, { name: 'Makers', pages: '1', key_0: 'place', label_0: 'Town', type_0: 'url', key_1: 'story', label_1: 'Story', type_1: 'markdown', gone_1: '1' });
  ok(one("SELECT fields v FROM content_types WHERE handle = 'makers'").v === '[{"key":"place","label":"Town","type":"text"}]' && !(await visitor.get('/info/makers/ann-example')).text.includes('casts'), 'content types: a field is renamed or taken out, and keeps its type');
  ok((await admin.follow(await admin.post(`${T}/makers/delete`, {}))).text.includes('Delete that field first'), 'content types: one in use stays');
  await admin.post(`${T}/makers/ann-example/delete`, {});
  ok(one(`SELECT value v FROM custom_field_values WHERE entity_id = '${JAR}' AND key = 'maker'`)?.v === 'bob-hidden' && (await visitor.get('/info/makers/ann-example')).status === 404, 'content types: a deleted entry leaves its products');
  for (const k of ['maker', 'sizeguide']) await admin.post(`/admin/settings/custom-fields/product/${k}/delete`, {});
  for (const k of ['makers', 'size-guides']) await admin.post(`${T}/${k}/delete`, {});
  ok(one('SELECT (SELECT COUNT(*) FROM content_types) + (SELECT COUNT(*) FROM content_entries) n').n === 0, 'content types: gone with their entries');
  sql(`UPDATE products SET status = 'archived' WHERE slug = '${JAR}'`);
}

console.log('Reports staff build');
{
  sql('DELETE FROM cms_login_attempts');
  const R = '/admin/analytics/reports/custom';
  ok((await admin.get(R)).text.includes('No reports yet') && (await admin.get('/admin/analytics/reports')).text.includes(`href="${R}"`), 'own reports: a tab, and examples to start from');
  for (const k of ['best', 'profit', 'repeat', 'hours', 'delivery']) { r = await admin.get(`${R}/new?start=${k}`); ok(r.status === 200 && r.text.includes('id="preview"') && !r.text.includes('went wrong'), `own reports: the example "${k}" opens with a preview`); }
  cspCheck('own report editor');
  r = await admin.post(`${R}/new`, { name: '', source: 'items', fig: ['units'] });
  ok(r.text.includes('Give the report a name.') && one('SELECT COUNT(*) n FROM custom_reports').n === 0, 'own reports: needs a name');
  r = await admin.post(`${R}/new`, { name: 'Bad', source: 'orders', fig: ['sales'], min: 'abc' });
  ok(r.text.includes('Enter the order total as an amount') && one('SELECT COUNT(*) n FROM custom_reports').n === 0, 'own reports: a wrong amount is said');
  r = await admin.post(`${R}/new`, { name: 'Items by country', source: 'items', by1: 'country', by2: 'product', fig: ['units', 'lineSales', 'profit', 'sales'], period: '12m', f_country: ['Germany', 'Poland'], sort: 'profit', dir: 'desc', compare: '1' });
  const rep = one('SELECT id, spec FROM custom_reports');
  ok(r.status === 303 && r.loc === `${R}/${rep.id}` && JSON.parse(rep.spec).figures.join() === 'units,lineSales,profit' && JSON.parse(rep.spec).filters.country.values.length === 2, 'own reports: saved, without figures that do not fit', rep.spec);
  r = await admin.get(`${R}/${rep.id}`);
  ok(r.text.includes('Items by country') && r.text.includes('<tfoot>') && r.text.includes('Country is Germany or Poland'), 'own reports: shows rows, a total and what it is narrowed to');
  r = await admin.get(`${R}/${rep.id}/edit`);
  ok(/<option value="Germany" selected/.test(r.text) && /<td[^>]*>Germany<\/td>/.test(r.text), 'own reports: narrowed to the country of real orders');
  cspCheck('own report');
  r = await admin.get(`${R}/${rep.id}/export.csv?range=12m`);
  ok(r.text.startsWith('Country,Product,Units,Line sales,Profit,"Profit, period before"') && /items-by-country-\d{4}/.test(r.headers.get('content-disposition') ?? ''), 'own reports: as CSV', r.text.slice(0, 120));
  ok((await admin.get(`${R}/${rep.id}?range=custom&from=2020-01-01&to=2020-01-31`)).text.includes('Nothing to report'), 'own reports: another period, without changing it');
  // Staff with Analytics only: they see and change it, without the costs, and the cost figure stays in it.
  await admin.post('/admin/settings/staff/add', { email: 'figures@example.com', password: 'figures password 1', name: 'Fig', perm: ['analytics'] });
  const fig = new Browser(); await fig.post('/admin/login', { email: 'figures@example.com', password: 'figures password 1' }); await fig.post('/admin/settings/staff/password', { current: 'figures password 1', password: 'figures password 2' });
  r = await fig.get(`${R}/${rep.id}`);
  ok(r.status === 200 && !r.text.includes('Profit') && !r.text.includes('Send it by email') && !(await fig.get(`${R}/${rep.id}/export.csv`)).text.includes('Profit'), 'own reports: no costs without the permission', String(r.status));
  await fig.post(`${R}/${rep.id}/edit`, { name: 'Items by country 2', source: 'items', by1: 'country', fig: ['units', 'profit'], period: '90d' });
  ok(JSON.parse(one('SELECT spec FROM custom_reports').spec).figures.join() === 'units,profit' && JSON.parse(one('SELECT spec FROM custom_reports').spec).sort === 'profit' && one('SELECT name FROM custom_reports').name === 'Items by country 2', 'own reports: their change keeps the cost figures');
  ok((await fig.post(`${R}/${rep.id}/email`, { frequency: 'weekly' })).status === 403 && one('SELECT email FROM custom_reports').email === '', 'own reports: only the owner has it emailed');
  await admin.post(`${R}/${rep.id}/email`, { frequency: 'monthly' });
  ok(one('SELECT email FROM custom_reports').email === 'monthly' && (await admin.get(R)).text.includes('Emailed monthly'), 'own reports: emailed every month');
  await admin.post(`${R}/${rep.id}/copy`, {});
  ok(one("SELECT COUNT(*) n FROM custom_reports WHERE name = 'Items by country 2 (copy)' AND email = ''").n === 1, 'own reports: a copy is not emailed');
  for (const x of JSON.parse(one('SELECT json_group_array(id) v FROM custom_reports').v)) await admin.post(`${R}/${x}/delete`, {});
  ok(one('SELECT COUNT(*) n FROM custom_reports').n === 0 && (await admin.get(`${R}/${rep.id}`)).status === 404, 'own reports: deleted');
  sql("DELETE FROM cms_login_attempts"); sql("DELETE FROM cms_sessions WHERE subject_id IN (SELECT id FROM cms_admins WHERE email = 'figures@example.com')"); sql("DELETE FROM cms_admins WHERE email = 'figures@example.com'");
}

console.log('DHL Parcel Germany');
{
  sql('DELETE FROM cms_login_attempts');
  const HERE = '/admin/settings/shipping/carriers', keep = one("SELECT value v FROM cms_settings WHERE key = 'carrier_settings'")?.v ?? null, JAR = 'dhl-jar';
  await admin.post('/admin/products/new', { ...newProduct, name: 'DHL Jar', slug: JAR, price: '20.00', status: 'active' });
  sql(`UPDATE stock SET qty = 9 WHERE slug = '${JAR}'`);
  const f = { item_weight: '500', length: '20', width: '15', height: '8', from_company: 'Example Shop', from_name: 'Sam Sender', from_phone: '+49301234567', from_line1: 'Beispielweg 1', from_city: 'Bonn', from_post: '53113', from_country: 'DE', dhl_paket_enabled: '1', dhl_paket_test: '1', dhl_paket_format: 'a4' };
  await admin.post(HERE, f);
  const saved = () => JSON.parse(one("SELECT value v FROM cms_settings WHERE key = 'carrier_settings'")?.v || '{}').dhlPaket;
  ok(!saved()?.enabled && (await admin.get(HERE)).text.includes('DHL Parcel Germany API key and secret is missing'), 'dhl parcel: first its keys');
  ok((await admin.get('/admin/settings/notifications')).text.includes('name="DHL_PAKET_KEY"'), 'dhl parcel: its keys can be typed on the notifications page');
  await admin.post('/admin/settings/integrations/dhl_paket', { DHL_PAKET_KEY: 'example-key-123', DHL_PAKET_SECRET: 'example-secret-123', current: 'correct horse battery' });
  await admin.post(HERE, { ...f, from_country: 'FR' });
  ok(!saved()?.enabled, 'dhl parcel: only from an address in Germany');
  await admin.post(HERE, f);
  ok(saved()?.enabled && saved().test && saved().format === 'a4' && saved().part === '01', 'dhl parcel: set up for test mode without a portal user', JSON.stringify(saved()));
  const id = JSON.parse((await checkout(shopOrder({ lines: [{ slug: JAR, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'station@example.com', address: 'Packstation 118, 1234567' } }))).text).orderId;
  await admin.post(`/admin/orders/${id}/mark-paid`, {});
  ok((await admin.get(`/admin/orders/${id}`)).text.includes(`/admin/orders/${id}/labels/new?with=dhl_paket`), 'dhl parcel: offered on the order');
  r = await admin.get(`/admin/orders/${id}/labels/new?with=dhl_paket`);
  ok(r.text.includes('value="Packstation 118"') && r.text.includes('value="Postnummer 1234567"') && r.text.includes('Test mode') && r.text.includes('DHL Kleinpaket') && !/name="phone"[^>]*required/.test(r.text) && /name="email"[^>]*value=""/.test(r.text), 'dhl parcel: the Packstation is filled in, the email is not', r.text.match(/id="street"[^>]*/)?.[0]);
  cspCheck('DHL label form');
  sql(keep === null ? "DELETE FROM cms_settings WHERE key = 'carrier_settings'" : `UPDATE cms_settings SET value = '${keep.replaceAll("'", "''")}' WHERE key = 'carrier_settings'`);
  sql("DELETE FROM integration_secrets WHERE name LIKE 'DHL_PAKET%'"); sql(`UPDATE products SET status = 'archived' WHERE slug = '${JAR}'`);
}

console.log('A market with its own address');
{
  sql('DELETE FROM cms_login_attempts');
  const BASE = '/admin/settings/markets', HOST = 'host.docker.internal', JAR = 'domain-jar';
  await admin.post('/admin/products/new', { ...newProduct, name: 'Domain Jar', slug: JAR, price: '20.00', status: 'active' });
  sql(`UPDATE stock SET qty = 9 WHERE slug = '${JAR}'`);
  const keep = one("SELECT value v FROM cms_settings WHERE key = 'languages'")?.v ?? null;
  sql("INSERT INTO cms_settings (key, value) VALUES ('languages', 'fr') ON CONFLICT(key) DO UPDATE SET value = 'fr'");
  // Another host on the same Worker: fetch can't set Host, so this goes through node:http.
  const at = (path, { method = 'GET', form, headers = {} } = {}) => new Promise((ok, bad) => {
    const q = http.request({ host: '127.0.0.1', port: 8787, path, method, headers: { host: `${HOST}:8787`, connection: 'close', ...(form ? { 'content-type': 'application/x-www-form-urlencoded', origin: `http://${HOST}:8787` } : {}), ...headers } }, (res) => {
      let text = ''; res.on('data', (d) => (text += d)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, text }));
    });
    q.on('error', bad); q.end(form ? new URLSearchParams(form).toString() : undefined);
  });
  const fr = { name: 'France', active: '1', scope: 'list', countries: ['FR', 'MC'], currency: 'USD', own_rate: '2', percent: '', rounding: '', lang: 'fr' };
  for (const [bad, why] of [[{ domain: 'not a host' }, 'host name'], [{ domain: 'localhost.x_y' }, 'host name'], [{ domain: HOST, scope: 'rest' }, 'can’t have an address of its own']]) {
    r = await admin.post(`${BASE}/new`, { ...fr, ...bad });
    ok(r.status === 200 && r.text.includes(why), `addresses: refused, ${why}`);
  }
  const mine = (await admin.post(`${BASE}/new`, { ...fr, domain: `https://${HOST}/` })).loc, id = mine.split('/').pop();
  ok(one(`SELECT domain d, lang l FROM markets WHERE id = ${id}`).d === HOST, 'addresses: saved as a host name');
  ok((await admin.post(`${BASE}/new`, { ...fr, name: 'Two', countries: ['BE'], domain: HOST })).text.includes('Another market has that address'), 'addresses: one market per address');

  r = await at(`/shop/${JAR}`, { headers: { 'cf-ipcountry': 'DE' } });
  ok(r.status === 200 && /40,00\s*\$US/.test(r.text) && r.text.includes('<html lang="fr"'), 'addresses: everyone there sees that market, in its language, without a prefix', (r.text.match(/data-price-main[^<]*<?[^<]{0,40}/) || [])[0]);
  ok(r.text.includes(`<link rel="canonical" href="https://${HOST}/shop/${JAR}"`) && r.text.includes(`hreflang="fr-FR" href="https://${HOST}/shop/${JAR}"`) && r.text.includes(`hreflang="en-MC" href="https://${HOST}/en/shop/${JAR}"`) && r.text.includes('hreflang="x-default" href="http'), 'addresses: canonical and hreflang links say which is which', (r.text.match(/hreflang="[^"]*" href="[^"]*"/g) || []).slice(0, 8).join(' '));
  const main = await visitor.get(`/shop/${JAR}`, { headers: { 'cf-ipcountry': 'DE' } });
  ok(main.text.includes(`hreflang="fr-FR" href="https://${HOST}/shop/${JAR}"`) && main.text.includes('€20.00') && !main.text.includes(`canonical" href="https://${HOST}`), 'addresses: the shop’s own pages point there and keep their prices');
  ok((await at(`/en/shop/${JAR}`)).text.includes('<html lang="en"') && (await at(`/fr/shop/${JAR}`)).status === 301, 'addresses: the other languages have a prefix there');
  for (const p of ['/admin/login', '/admin', '/api/admin/v1', '/ucp/v1', '/.well-known/ucp']) ok((await at(p)).status === 404, `addresses: no ${p} there`);
  ok((await at('/robots.txt')).text.includes(`Sitemap: https://${HOST}/sitemap.xml`) && (await at('/sitemap.xml')).text.includes(`<loc>https://${HOST}/shop/${JAR}</loc>`), 'addresses: its own sitemap');

  // The country picker leads from one to the other, with the page, the language and the cart.
  ok(/form-action 'self' https:\/\/host\.docker\.internal/.test(main.headers.get('content-security-policy')), 'addresses: the page may send its form there');
  const pick = new Browser(), cart = Buffer.from(JSON.stringify([{ slug: JAR, quantity: 2 }])).toString('base64url');
  r = await pick.post('/market', { country: 'FR', back: `/fr/shop/${JAR}?variant=1`, cart });
  ok(r.status === 303 && r.loc === `https://${HOST}/shop/${JAR}?variant=1#cart=${cart}`, 'addresses: to the market’s', r.loc);
  ok((await pick.post('/market', { country: 'FR', back: '//evil.example', cart: '"><x' })).loc === `https://${HOST}/en/`, 'addresses: never elsewhere, and only a cart');
  r = await at('/market', { method: 'POST', form: { country: 'DE', back: '/shop' } });
  ok(r.status === 303 && r.headers.location.endsWith('/fr/shop') && !r.headers.location.includes(HOST), 'addresses: and back to the shop’s', r.headers.location);
  r = await pick.get(`/api/cms/cart-lines?keys=${JAR}&country=France`);
  ok(JSON.parse(r.text).market.currency === 'USD', 'addresses: at checkout on the shop’s own address, the country is enough');

  // Its product feed, and links that show its prices.
  const feedOn = one("SELECT value v FROM cms_settings WHERE key = 'product_feed'")?.v ?? null;
  sql("INSERT INTO cms_settings (key, value) VALUES ('product_feed', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  sql(`UPDATE products SET images = '["/img/one.webp"]' WHERE slug = '${JAR}'`);
  const item = (xml) => (xml.match(new RegExp(`<item>(?:(?!</item>)[\\s\\S])*${JAR}[\\s\\S]*?</item>`)) || [''])[0];
  const [own, plain] = [item((await visitor.get(`/product-feed.xml?market=${id}`)).text), item((await visitor.get('/product-feed.xml')).text)];
  ok(own.includes('<g:price>40.00 USD</g:price>') && own.includes(`<link>https://${HOST}/shop/${JAR}</link>`), 'feeds: a market’s has its currency and address', own.slice(0, 400));
  ok(plain.includes('<g:price>20.00 EUR</g:price>') && plain.includes(`/shop/${JAR}?country=*</link>`), 'feeds: the shop’s keeps the store currency, and so do its links', plain.slice(0, 400));
  ok(item((await at('/product-feed.xml')).text) === own, 'feeds: the same at its own address');
  ok((await visitor.get('/product-feed.xml?market=99999')).status === 404, 'feeds: no such market');
  await admin.post(mine, { ...fr, domain: '', lang: '' });
  const link = item((await visitor.get(`/product-feed.xml?market=${id}`)).text).match(/<link>([^<]*)<\/link>/)?.[1] ?? '';
  ok(link.endsWith(`/shop/${JAR}?country=FR`), 'feeds: without an address, the link names a country', link);
  ok((await visitor.get(`/shop/${JAR}?country=FR`)).text.includes('$40.00') && (await visitor.get(`/shop/${JAR}?country=*`, { headers: { 'cf-ipcountry': 'FR' } })).text.includes('€20.00'), 'feeds: and the page shows the feed’s price, whoever opens it');
  ok((await at('/admin/login')).status !== 404, 'addresses: taken off, the host is the shop’s again');

  await admin.post(`${mine}/delete`, {});
  for (const [k, v] of [['languages', keep], ['product_feed', feedOn]]) sql(v === null ? `DELETE FROM cms_settings WHERE key = '${k}'` : `UPDATE cms_settings SET value = '${v}' WHERE key = '${k}'`);
  sql(`UPDATE products SET status = 'archived' WHERE slug = '${JAR}'`);
}

console.log('Import duties');
{
  sql('DELETE FROM cms_login_attempts');
  const BASE = '/admin/settings/taxes/duties', JAR = 'duty-jar';
  await admin.post('/admin/products/new', { ...newProduct, name: 'Duty Jar', slug: JAR, price: '100.00', status: 'active' });
  await admin.post('/admin/products/new', { ...newProduct, name: 'Duty Lid', slug: 'duty-lid', price: '50.00', status: 'active' });
  sql(`UPDATE stock SET qty = 50 WHERE slug IN ('${JAR}', 'duty-lid')`);
  ok((await admin.get('/admin/settings/taxes')).text.includes('Checkout says nothing about import duties'), 'duties: none until a country is added');
  const uk = { country: 'GB', mode: 'collect', duty: '5', duty_from: '', tax: '20', tax_from: '', hs: '' };
  for (const [bad, why] of [[{ country: 'ZZ' }, 'Pick a country'], [{ duty: '301' }, 'percentages like'], [{ duty_from: 'x' }, 'thresholds as amounts'], [{ hs: 'silver 2' }, 'is not an HS code'], [{ duty: '', tax: '' }, 'percentage to collect']]) {
    r = await admin.post(`${BASE}/new`, { ...uk, ...bad });
    ok(r.status === 200 && r.text.includes(why), `duties: refused, ${why}`);
  }
  r = await admin.follow(await admin.post(`${BASE}/new`, uk));
  ok(r.text.includes('pays €10.00 duty and €46.00 import tax'), 'duties: saved, with an example', (r.text.match(/Saved now[^<]*/) || [])[0]);
  ok((await admin.post(`${BASE}/new`, uk)).text.includes('That country is there already'), 'duties: one rule per country');
  ok((await admin.get(`/admin/products/${JAR}`)).text.includes('name="hs_code"'), 'duties: products can then have an HS code');

  const L = [{ slug: JAR, qty: 1 }];
  const ask = async (over = {}) => JSON.parse((await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: L, country: 'United Kingdom', ...over }, origin: W })).text);
  const pv = await ask(), ship = pv.shippingCents ?? 0, want = 500 + Math.round((10000 + ship + 500) * 0.2);
  ok(pv.duty?.mode === 'collect' && pv.duty.cents === want && pv.totalCents === 10000 + want && pv.grandTotalCents === 10000 + want + ship, 'duties: checkout adds them for that country', JSON.stringify([pv.duty, pv.totalCents, ship]));
  ok(!(await ask({ country: 'Germany' })).duty, 'duties: and nowhere else');
  const buy = (over = {}) => checkout(shopOrder({ lines: L, buyer: { ...shopOrder().buyer, country: 'United Kingdom', email: 'duty@example.com' }, ...over }));
  r = await buy();
  ok(r.status === 409 && JSON.parse(r.text).error === 'duty_changed' && JSON.parse(r.text).dutyCents === want, 'duties: an order from a page that did not show them is refused', r.text);
  r = await buy({ duty: want });
  const id = JSON.parse(r.text).orderId, row = () => one(`SELECT o.duty_cents d, o.total_cents t, o.status s, m.invoice_total_cents i, m.shipping_cents ship FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id WHERE o.id = '${id}'`);
  ok(r.status === 201 && row().d === want && row().t === 10000 + want && row().i === row().t + row().ship, 'duties: ordered and invoiced with them', JSON.stringify(row()));
  const eur = (n) => `€${(n / 100).toFixed(2)}`, guest = guestLinkFor(id);
  r = await visitor.get(guest);
  ok(r.text.includes('Import duties and taxes') && r.text.includes(eur(want)), 'duties: the order page has them as a line');
  ok((await admin.get(`/admin/orders/${id}`)).text.includes('Import duties and taxes') && (await admin.get(`/admin/orders/print?doc=invoice&ids=${id}`)).text.includes(eur(want)), 'duties: so have the admin and the printed invoice');

  // Paid, then changed: what comes off takes its duties with it.
  const inv = one(`SELECT btcpay_invoice_id i FROM cms_order_meta WHERE order_id = '${id}'`).i;
  await mock(`/_set/${inv}`, { status: 'Settled' }); await mock(`/_webhook/${inv}`, { type: 'InvoiceSettled' });
  ok(row().s === 'paid', 'duties: paid');
  const swap = { [`qty_${JAR}`]: '0', key_0: 'duty-lid', add_0: '1' }, next = 250 + Math.round((5000 + ship + 250) * 0.2);
  r = await admin.post(`/admin/orders/${id}/change`, { ...swap, step: 'preview' });
  const got = Object.fromEntries([...r.text.matchAll(/name="(expect_due|expect_owed|expect_value|seen)" value="(\d+)"/g)].map((m) => [m[1], m[2]]));
  ok(got.expect_owed === String(5000 + want - next), 'duties: changing a paid order changes its duties too', JSON.stringify([got, next]));
  await admin.post(`/admin/orders/${id}/change`, { ...swap, ...got, step: 'confirm' });
  ok(row().d === next && row().t === 5000 + next, 'duties: and keeps them on the order', JSON.stringify(row()));
  ok((await admin.get('/admin/analytics/reports')).text.includes('Import duties'), 'duties: the sales report has a column for them');

  // On delivery.
  await admin.post(`${BASE}/GB`, { ...uk, mode: 'notice' });
  const later = await ask();
  ok(later.duty?.mode === 'notice' && later.duty.cents === 0 && later.totalCents === 10000, 'duties: on delivery, nothing is added');
  r = await buy();
  const two = JSON.parse(r.text).orderId;
  ok(r.status === 201 && (await visitor.get(guestLinkFor(two))).text.includes('Import duties and taxes are not included. You pay them to the carrier on delivery.'), 'duties: and the order page says so', r.text);
  await admin.post(`/admin/orders/${two}/close`, { to: 'cancelled', restock: '1' });
  await admin.post(`${BASE}/GB/delete`, {});
  ok(one('SELECT COUNT(*) n FROM duty_rules').n === 0 && !(await ask()).duty, 'duties: removed, checkout is as before');
  sql(`UPDATE products SET status = 'archived' WHERE slug IN ('${JAR}', 'duty-lid')`);
}

console.log('Pre-order deposits');
{
  const CUP = 'preorder-cup', page = `/admin/products/${CUP}`;
  const pay = async (id, status = 'Settled') => { await mock(`/_set/${id}`, { status }); await mock(`/_webhook/${id}`, { type: 'InvoiceSettled' }); };
  await admin.post('/admin/products/new', { ...newProduct, name: 'Pre-order Cup', slug: CUP, price: '40.00', status: 'active', deposit: '25' });
  ok(!one(`SELECT 1 x FROM products WHERE slug = '${CUP}'`), 'deposits: refused on a product that is not a pre-order');
  await admin.post('/admin/products/new', { ...newProduct, name: 'Pre-order Cup', slug: CUP, price: '40.00', status: 'active', preorder: 'Ships in May', deposit: '25' });
  sql(`UPDATE stock SET qty = 9 WHERE slug = '${CUP}'`);
  ok(one(`SELECT deposit_pct n FROM products WHERE slug = '${CUP}'`).n === 25, 'deposits: saved with a new product');
  ok(/name="deposit"[^>]*value="25"/.test((await admin.get(page)).text), 'deposits: the product form shows it');
  ok((await visitor.get(`/shop/${CUP}`)).text.includes('Pay 25% now and the rest when it is ready'), 'deposits: the product page says it');
  ok((await visitor.get('/shop/checkout')).text.includes('id="deposit-box" hidden'), 'deposits: the checkout has the choice, hidden until it applies');

  const L = [{ slug: CUP, qty: 2 }];
  const ask = async (lines, over = {}) => JSON.parse((await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines, country: 'Germany', ...over }, origin: W })).text);
  const pv = await ask(L, { payDeposit: true });
  ok(pv.deposit?.nowCents === 2000 && pv.deposit.laterCents === pv.grandTotalCents - 2000, 'deposits: the server says what is due now and later', JSON.stringify(pv.deposit));
  ok(!(await ask([{ slug: 'silver-bar-1oz', qty: 1 }], { payDeposit: true })).deposit, 'deposits: none for other products');
  const place = (over) => checkout(shopOrder({ lines: L, ...over }));
  r = await place({ deposit: 1999, buyer: { ...shopOrder().buyer, email: 'dep0@example.com' } });
  ok(r.status === 409 && JSON.parse(r.text).error === 'deposit_changed', 'deposits: another amount than the shop asks is refused', r.text);
  ok(one(`SELECT qty n FROM stock WHERE slug = '${CUP}'`).n === 9, 'deposits: a refused order holds no stock');
  r = await place({ deposit: 2000, buyer: { ...shopOrder().buyer, email: 'dep1@example.com' } });
  ok(r.status === 201, 'deposits: ordered with a deposit', r.text);
  const id = JSON.parse(r.text).orderId, row = () => one(`SELECT o.status, o.balance_open, o.deposit_cents, m.paid_at, m.btcpay_invoice_id inv, m.invoice_total_cents paid FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id WHERE o.id = '${id}'`);
  ok(row().inv && row().paid === 2000, 'deposits: the first invoice is for the deposit', JSON.stringify(row()));
  r = await admin.get(`/admin/orders/${id}`);
  ok(r.text.includes('data-balance') && r.text.includes('not paid yet'), 'deposits: the order page tells staff it is paid in two');
  await pay(row().inv);
  ok(row().status === 'paid' && row().balance_open === 1 && !row().paid_at, 'deposits: paid, and not a sale yet', JSON.stringify(row()));

  const guest = guestLinkFor(id), buyer = new Browser(), t = guest.split('?t=')[1];
  r = await buyer.get(guest);
  ok(r.text.includes('Your deposit is paid') && r.text.includes('Pay the rest') && r.text.includes('Deposit paid'), 'deposits: the buyer sees what is left');
  await admin.post(`/admin/orders/${id}/ship`, { carrier: 'other', tracking: 'NOPE1' });
  ok(row().status === 'paid' && (await admin.get(`/admin/orders/${id}`)).text.includes('until the rest'), 'deposits: it can’t be shipped before the rest is paid');
  r = await admin.get(`/admin/orders?tab=balance`);
  ok(r.text.includes(id), 'deposits: listed under Deposit paid');
  await admin.post(`/admin/orders/${id}/balance/ask`, { days: '0' });
  ok(!one(`SELECT requested_at n FROM order_balances WHERE order_id = '${id}'`).n, 'deposits: a deadline of 0 days is refused');
  await admin.post(`/admin/orders/${id}/balance/ask`, { days: '10' });
  ok((await buyer.get(guest)).text.includes('Time to pay the rest'), 'deposits: asked for, the order page says until when');
  ok(sql(`SELECT message FROM cms_order_events WHERE order_id = '${id}'`).some((e) => /^Request for the rest email/.test(e.message)), 'deposits: the buyer is emailed');

  // A browser sends "Origin: null" from a page with no-referrer, and the shop refuses such a form.
  ok((await fetch(W + guest)).headers.get('referrer-policy') === 'same-origin', 'deposits: the order page lets its own form through, and tells no other site its address');
  ok((await buyer.get(`/account/order/${id}/pay-rest?t=${t}`)).loc?.includes(`/account/order/${id}?t=`), 'deposits: opening the payment step again leads back to the order');
  ok((await buyer.post(`/account/order/${id}/pay-rest?t=bad`, {})).status === 404, 'deposits: paying needs the order’s own link');
  r = await buyer.post(`/account/order/${id}/pay-rest?t=${t}`, {});
  const rest = one(`SELECT invoice_id id, amount_cents n FROM order_balance_invoices WHERE order_id = '${id}'`);
  ok(r.status === 200 && r.text.includes(`/i/${rest.id}"`) && r.text.includes('Continue to the payment page'), 'deposits: Pay the rest goes on to the payment page', `${r.status} ${r.loc}`);
  r = await buyer.post(`/account/order/${id}/pay-rest?t=${t}`, {});
  ok(sql(`SELECT 1 FROM order_balance_invoices WHERE order_id = '${id}'`).length === 1, 'deposits: a second click opens the same invoice');
  await pay(rest.id, 'Processing');
  r = await buyer.post(`/account/order/${id}/pay-rest?t=${t}`, {});
  ok(r.loc?.includes('/account/order/') && (await buyer.get(guest)).text.includes('We’ve seen your payment'), 'deposits: a payment on its way is said, not asked twice', r.loc);
  await pay(rest.id);
  await mock(`/_webhook/${rest.id}`, { type: 'InvoiceSettled' });
  ok(row().balance_open === 0 && row().paid_at && row().paid === 2000 + rest.n, 'deposits: the rest makes it paid in full, once', JSON.stringify(row()));
  ok(sql(`SELECT message FROM cms_order_events WHERE order_id = '${id}' AND message LIKE 'The rest of%is paid%'`).length === 1, 'deposits: said once in the timeline');
  ok(!(await buyer.get(guest)).text.includes('Pay the rest'), 'deposits: nothing more is asked');
  r = await admin.get(`/admin/orders/print?ids=${id}&doc=invoice`);
  ok(r.status === 200 && !r.text.includes('Only the deposit'), 'deposits: the printed invoice is for all of it');
  await admin.post(`/admin/orders/${id}/ship`, { carrier: 'other', tracking: 'YES1' });
  ok(row().status === 'shipped', 'deposits: it ships then');

  // Cancelled after the deposit: the open invoice is voided, and only then money goes back.
  r = await place({ deposit: 2000, buyer: { ...shopOrder().buyer, email: 'dep2@example.com' } });
  const two = JSON.parse(r.text).orderId;
  await pay(one(`SELECT btcpay_invoice_id i FROM cms_order_meta WHERE order_id = '${two}'`).i);
  r = await admin.get(`/admin/orders/print?ids=${two}&doc=invoice`);
  ok(r.text.includes('Deposit, paid') && r.text.includes('Only the deposit is paid so far'), 'deposits: the invoice printed before says what is left');
  await buyer.post(`/account/order/${two}/pay-rest?t=${guestLinkFor(two).split('?t=')[1]}`, {});
  await admin.post(`/admin/orders/${two}/refund`, { amount: '20.00' });
  ok(!sql(`SELECT 1 FROM order_refunds WHERE order_id = '${two}'`).length, 'deposits: no refund while the rest can still be paid');
  await admin.post(`/admin/orders/${two}/close`, { to: 'cancelled', restock: '1' });
  ok(one(`SELECT status s FROM orders WHERE id = '${two}'`).s === 'cancelled' && one(`SELECT status s FROM order_balance_invoices WHERE order_id = '${two}'`).s === 'Invalid', 'deposits: cancelling voids the open invoice');
  await admin.post(`/admin/orders/${two}/refund`, { amount: '20.00' });
  ok(one(`SELECT amount_cents n FROM order_refunds WHERE order_id = '${two}'`)?.n === 2000, 'deposits: then the deposit is refunded');
  // Everything at once stays possible.
  r = await place({ buyer: { ...shopOrder().buyer, email: 'dep3@example.com' } });
  const three = JSON.parse(r.text).orderId;
  ok(one(`SELECT deposit_cents n FROM orders WHERE id = '${three}'`).n === null, 'deposits: the buyer may pay everything at once');
  await admin.post(`/admin/orders/${three}/cancel`, {});
  // Staff orders.
  r = await admin.post('/admin/orders/new', { [`qty_${CUP}`]: '1', deposit: '1', name: 'T', email: 'staffcup@example.com', country: 'Germany', next: 'request' });
  const staff = r.loc.split('/').pop();
  ok(one(`SELECT deposit_cents n FROM orders WHERE id = '${staff}'`)?.n === 1000, 'deposits: staff create an order with a deposit', r.loc);
  await admin.post(`/admin/orders/${staff}/cancel`, {});
}

console.log('Variants');
await admin.post('/admin/products/new', { ...newProduct, name: 'Proof Coin', slug: 'proof-coin', price: '20.00', status: 'active' });
r = await admin.post('/admin/products/proof-coin/options', { name_0: 'Finish', values_0: 'Proof, Matte, proof', name_1: 'Size', values_1: '1 oz, 2 oz', name_2: '', values_2: '' });
let pv = sql("SELECT * FROM product_variants WHERE product_slug = 'proof-coin' ORDER BY position");
ok(pv.length === 4 && pv.map((v) => `${v.option1} / ${v.option2}`).join('|') === 'Proof / 1 oz|Proof / 2 oz|Matte / 1 oz|Matte / 2 oz' && pv.every((v) => v.price_cents === 2000), 'options make one variant per combination, at the product price (duplicate values dropped)');
ok(sql("SELECT slug FROM stock WHERE slug LIKE 'proof-coin:%'").length === 4, 'each variant gets its own stock row');
const big = pv[1];
r = await admin.post('/admin/products/proof-coin/variants', Object.fromEntries(pv.flatMap((v) => [[`price_${v.id}`, v.id === big.id ? '35.00' : '20.00'], [`sku_${v.id}`, v.id === big.id ? 'PC-P2' : ''], [`image_${v.id}`, '']])));
ok(one(`SELECT price_cents, sku FROM product_variants WHERE id = '${big.id}'`).price_cents === 3500 && one(`SELECT sku FROM product_variants WHERE id = '${big.id}'`).sku === 'PC-P2', 'each variant has its own price and SKU');
const bigKey = `proof-coin:${big.id}`;
r = await admin.get('/admin/stock');
ok(r.text.includes(`qty_${bigKey}`) && r.text.includes('Proof / 2 oz'), 'the Stock page lists variants');
await admin.post('/admin/stock', { [`qty_${bigKey}`]: '5' });
ok(qty(bigKey) === 5, 'variant stock is set on the Stock page');
r = await visitor.get('/shop/proof-coin');
ok(r.status === 200 && r.text.includes('name="opt0"') && r.text.includes('value="Matte"') && r.text.includes(`data-slug="${bigKey}"`) && r.text.includes('€35.00'), 'the product page opens on the variant in stock, with option pickers');
ok((await visitor.get(`/shop/proof-coin?variant=${pv[0].id}`)).text.includes(`data-slug="proof-coin:${pv[0].id}"`), '?variant= picks a variant');
{
  // With a BTC rate (CI has network) the card leads with BTC and shows €20.00 below; without one, €20.00 only.
  const t = (await visitor.get('/shop')).text;
  ok(/From (€20\.00|[\d.,]+ BTC)/.test(t) && t.includes('€20.00'), 'product cards show the lowest price');
}
r = await checkout(shopOrder({ lines: [{ slug: bigKey, qty: 2 }], buyer: { ...shopOrder().buyer, email: 'variant@example.com' } }));
const vOrder = JSON.parse(r.text).orderId;
ok(r.status === 201 && order(vOrder).total_cents === 7000 && one(`SELECT variant_title FROM order_lines WHERE order_id = '${vOrder}'`).variant_title === 'Proof / 2 oz' && qty(bigKey) === 3, 'checkout orders a variant at its price and holds its stock');
r = await checkout(shopOrder({ lines: [{ slug: 'proof-coin', qty: 1 }], buyer: { ...shopOrder().buyer, email: 'variant2@example.com' } }));
ok(r.status === 400 && JSON.parse(r.text).field === 'lines.slug', 'a product with variants can only be ordered through one');
r = await checkout(shopOrder({ lines: [{ slug: `proof-coin:${pv[0].id}`, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'variant3@example.com' } }));
ok(r.status === 409 && JSON.parse(r.text).slug === `proof-coin:${pv[0].id}`, 'a sold-out variant is a 409 that names it');
r = await admin.get(`/admin/orders/${vOrder}`);
ok(r.text.includes('Proof Coin — Proof / 2 oz'), 'the order page shows the variant');
r = await visitor.get(`/api/cms/orders/${vOrder}/summary?t=x`);
{
  // Filters on the list: by option and price, and by variant stock. proof-coin: Proof / 2 oz costs €35 and is the only one in stock.
  const main = (html) => html.slice(html.indexOf('<main'), html.indexOf('id="shop-data"'));
  const names = async (q) => { const x = await visitor.get(`/shop?${q}`); return { x, coin: main(x.text).includes('Proof Coin') }; };
  let f = await names('o.Finish=Matte');
  ok(f.x.status === 200 && f.coin && !main(f.x.text).includes('Silver Bar 1 oz') && f.x.text.includes('name="o.Size"') && /noindex/.test(f.x.text), 'filtering by an option lists only products that have it, and is not indexed');
  ok((await names('o.Finish=Proof&o.Size=2+oz&min=30')).coin && !(await names('o.Finish=Matte&o.Size=2+oz&min=30')).coin, 'one variant has to match the options and the price together');
  ok((await names('o.Size=2+oz&available=1')).coin && !(await names('o.Size=1+oz&available=1')).coin, '"In stock only" looks at the chosen variant');
  f = await names('o.Finish=Matte&max=0.01');
  ok(!f.coin && main(f.x.text).includes('No products match these filters') && f.x.text.includes('Clear filters') && f.x.text.includes('value="0.01"'), 'an empty result says so and offers to clear');
  f = await names('o.Finish=%3Cscript%3E&o.Nope=1&min=abc');
  ok(f.x.status === 200 && f.coin && main(f.x.text).includes('Silver Bar 1 oz') && !f.x.text.includes('value="<script>'), 'filters the shop does not have are ignored');
}
await admin.post('/admin/products/proof-coin/options', { name_0: 'Finish', values_0: 'Proof', name_1: 'Size', values_1: '1 oz, 2 oz' });
ok(sql("SELECT id FROM product_variants WHERE product_slug = 'proof-coin'").length === 2 && one(`SELECT price_cents FROM product_variants WHERE id = '${big.id}'`)?.price_cents === 3500, 'removing a value keeps the other variants as they were');
ok(sql("SELECT slug FROM stock WHERE slug LIKE 'proof-coin:%'").length === 2, 'removed variants lose their stock rows when no order uses them');
r = await admin.post('/admin/products/proof-coin/delete', {});
ok(one("SELECT slug FROM products WHERE slug = 'proof-coin'") && (await admin.follow(r)).text.includes('can only be archived'), 'a product whose variants were ordered cannot be deleted');
await admin.post('/admin/products/proof-coin/options', {});
ok(!sql("SELECT id FROM product_variants WHERE product_slug = 'proof-coin'").length && (await visitor.get('/shop/proof-coin')).text.includes('data-slug="proof-coin"'), 'clearing the options sells the product without variants again');
ok(qty(bigKey) === 0 && one(`SELECT slug FROM stock WHERE slug = '${bigKey}'`), 'a variant with orders keeps its stock row, at 0');

console.log('Digital products');
if (!REGTEST) {
  const DG = 'field-guide';
  r = await admin.post('/admin/products/new', { ...newProduct, name: 'Field Guide', slug: DG, price: '9.00', status: 'active', weight: '250', kind: 'digital' });
  let dp = one(`SELECT kind, weight_g, download_days, download_limit, license_keys FROM products WHERE slug = '${DG}'`);
  ok(dp?.kind === 'digital' && dp.weight_g === null && dp.download_days === 30 && dp.download_limit === 5 && dp.license_keys === 0, 'a digital product is created with no weight and the default terms', JSON.stringify(dp));
  r = await admin.get(`/admin/products/${DG}`);
  ok(r.text.includes('Digital delivery') && r.text.includes('data-digital-upload') && r.text.includes('name="download_limit"'), 'its page offers files and download terms');
  await admin.post(`/admin/products/${DG}`, { ...newProduct, name: 'Field Guide', price: '9.00', status: 'active', kind: 'digital', terms_sent: '1', download_days: '7', download_limit: '2', license_keys: '1' });
  dp = one(`SELECT download_days, download_limit, license_keys FROM products WHERE slug = '${DG}'`);
  ok(dp.download_days === 7 && dp.download_limit === 2 && dp.license_keys === 1, 'download terms and license keys save');
  await admin.post('/admin/stock', { [`qty_${DG}`]: '20' });
  // The admin script sends a file as the raw body; the Worker streams it to R2.
  const fileBytes = new TextEncoder().encode('%PDF-1.4 field guide '.repeat(200));
  const up = await fetch(`${W}/admin/products/${DG}/files`, { method: 'POST', body: fileBytes, headers: {
    cookie: [...admin.jar].map(([k, v]) => `${k}=${v}`).join('; '), origin: ORIGIN, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('Field Guide (2026).pdf'), accept: 'application/json' } });
  const upJ = await up.json().catch(() => ({}));
  const pf = one(`SELECT * FROM product_files WHERE product_slug = '${DG}'`);
  ok(up.status === 200 && upJ.ok && pf?.name === 'Field Guide (2026).pdf' && pf.size === fileBytes.length && pf.r2_key === `digital/${DG}/${pf.id}`, 'a file uploads as a stream, privately', JSON.stringify(upJ));
  ok((await fetch(`${W}/media/${pf.r2_key}`)).status === 404, 'the file is not served from /media');
  const cross = await fetch(`${W}/admin/products/${DG}/files`, { method: 'POST', body: 'x', headers: { cookie: [...admin.jar].map(([k, v]) => `${k}=${v}`).join('; '), origin: 'https://evil.example', 'content-type': 'application/octet-stream' } });
  ok(cross.status === 403, 'a cross-origin upload is refused');
  fd = new FormData(); fd.append('file', new Blob(['readme text'], { type: 'text/plain' }), 'README.txt');
  r = await admin.multipart(`/admin/products/${DG}/files`, fd);
  ok(r.status === 303 && sql(`SELECT id FROM product_files WHERE product_slug = '${DG}'`).length === 2, 'without JavaScript the form uploads too');
  const readme = one(`SELECT id FROM product_files WHERE product_slug = '${DG}' AND name = 'README.txt'`).id;
  await admin.post(`/admin/products/${DG}/files/${readme}/delete`, {});
  ok(sql(`SELECT id FROM product_files WHERE product_slug = '${DG}'`).length === 1, 'a file can be removed');
  r = await admin.post(`/admin/products/${DG}/keys`, { keys: 'FG-AAAA-0001\nFG-AAAA-0002\n\nFG-AAAA-0001' });
  ok(one(`SELECT COUNT(*) n FROM license_keys WHERE product_slug = '${DG}'`).n === 2 && !one(`SELECT 1 x FROM license_keys WHERE sealed LIKE '%FG-AAAA%'`), 'license keys are added once each, stored sealed');
  r = await admin.get(`/admin/products/${DG}`);
  ok(r.text.includes('<b>2</b> available') && !r.text.includes('FG-AAAA-0001') && r.text.includes('…0001'), 'staff see the pool count and key ends, never a key');
  r = await visitor.get(`/shop/${DG}`);
  ok(r.text.includes('Digital download.'), 'the product page says it is a download');

  // A cart of only digital products: no address, no shipping.
  r = await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: DG, qty: 2 }], country: 'Germany' }, origin: W });
  let pv = JSON.parse(r.text);
  ok(pv.digitalOnly === true && pv.shipping === null && pv.shippingCents === null, 'the totals preview says the cart is digital-only and quotes no shipping', r.text);
  r = await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: DG, qty: 1 }, { slug: WHITE, qty: 1 }], country: 'Germany' }, origin: W });
  pv = JSON.parse(r.text);
  ok(pv.digitalOnly === false && pv.shipping, 'a mixed cart still gets shipping');
  r = await visitor.get('/shop/checkout');
  ok(r.text.includes('id="ship-fields"') && r.text.includes('id="digital-note"'), 'the checkout can hide the address for downloads');
  const dBuyer = { name: 'Mara Lindqvist', email: 'mara.digital@example.com', country: 'Sweden' };
  r = await checkout({ ...shopOrder(), lines: [{ slug: DG, qty: 1 }, { slug: WHITE, qty: 1 }], buyer: { ...dBuyer, email: 'mixed.digital@example.com' } });
  ok(r.status === 400 && JSON.parse(r.text).field === 'buyer.address', 'a mixed cart still needs the address');
  r = await checkout({ ...shopOrder(), lines: [{ slug: DG, qty: 3 }], buyer: dBuyer });
  const dId = JSON.parse(r.text).orderId;
  let dO = dId ? order(dId) : null;
  ok(r.status === 201 && dO && dO.buyer_address === null && dO.shipping_rate === null && dO.status === 'awaiting_payment' && dO.total_cents === 2700, 'a digital-only order is placed without an address or a shipping rate', r.text);
  const dInv = dO.btcpay_invoice_id;
  ok((await invoice(dInv)).amount === '27.00', 'its invoice has no shipping');
  r = await new Browser().get(guestLinkFor(dId));
  ok(r.text.includes('Downloads') && r.text.includes('open here and arrive by email once the payment confirms') && !r.text.includes('/download/'), 'before payment the order page has no download links');
  const tokenFor = (fileId) => crypto.createHmac('sha256', LINK_SECRET).update(`download:${dId}:${fileId}`).digest('hex').slice(0, 32);
  ok((await fetch(`${W}/download/${dId}/${pf.id}?t=${tokenFor(pf.id)}`)).status === 404, 'an unpaid order cannot download');

  // Paid: downloads open, keys are assigned (two of three: the pool is short), the order is delivered.
  await mock(`/_set/${dInv}`, { status: 'Settled' });
  await mock(`/_webhook/${dInv}`, { type: 'InvoiceSettled' });
  dO = order(dId);
  const dMeta = one(`SELECT delivery, shipped_at, delivered_at FROM cms_order_meta WHERE order_id = '${dId}'`);
  ok(dO.status === 'shipped' && dMeta.delivery === 'digital' && dMeta.delivered_at, 'paid, an order with nothing to ship is delivered at once', JSON.stringify(dMeta));
  const acc = one(`SELECT * FROM order_downloads WHERE order_id = '${dId}'`);
  ok(acc && acc.max_downloads === 2 && acc.downloads === 0 && Math.abs(acc.expires_at - (dO.paid_at + 7 * 86400000)) < 5000, 'access opens with the product terms', JSON.stringify(acc));
  ok(one(`SELECT COUNT(*) n FROM license_keys WHERE order_id = '${dId}'`).n === 2, 'one key per unit, as far as the pool goes');
  const paidMail = fs.readFileSync(LOG, 'utf8').slice(-6000);
  const dlUrl = lastLink(`http://localhost:8787/download/${dId}/${pf.id}\\?t=[a-f0-9]{32}`);
  ok(!!dlUrl && /License key: FG-AAAA-000[12]/.test(paidMail) && paidMail.includes('Your downloads are ready.') && paidMail.includes('1 license key is on the way'), 'the payment email has the download link, the keys, and says one key follows');
  r = await new Browser().get(guestLinkFor(dId));
  ok(r.text.includes('Field Guide (2026).pdf') && r.text.includes('FG-AAAA-000') && r.text.includes('0 of 2 downloads used') && r.text.includes('Downloads ready') && !r.text.includes('Request a return'), 'the order page lists the file and shows the keys');
  r = await new Browser().get(guestLinkFor(dId));
  ok(!r.text.includes('FG-AAAA-000') && r.text.includes('shown once on this page'), 'the guest link shows each key once');

  // Downloading: counted, limited, signed.
  let dl = await fetch(`${W}${pathOf(dlUrl)}`);
  const got = new Uint8Array(await dl.arrayBuffer());
  ok(dl.status === 200 && got.length === fileBytes.length && dl.headers.get('content-type') === 'application/octet-stream' && /attachment; filename="Field Guide \(2026\)\.pdf"/.test(dl.headers.get('content-disposition') ?? '') && /no-store/.test(dl.headers.get('cache-control') ?? ''), 'the signed link downloads the file as an attachment', String(dl.status));
  ok((await fetch(`${W}${pathOf(dlUrl)}`, { method: 'HEAD' })).status === 200 && one(`SELECT downloads FROM order_downloads WHERE order_id = '${dId}'`).downloads === 1, 'HEAD is not counted');
  ok((await fetch(`${W}/download/${dId}/${pf.id}?t=${'0'.repeat(32)}`)).status === 404 && (await fetch(`${W}/download/${A}/${pf.id}?t=${tokenFor(pf.id)}`)).status === 404, 'a wrong token, or the token of another order, is refused');
  await fetch(`${W}${pathOf(dlUrl)}`);
  dl = await fetch(`${W}${pathOf(dlUrl)}`);
  ok(dl.status === 410 && (await dl.text()).includes('used all its downloads') && one(`SELECT downloads FROM order_downloads WHERE order_id = '${dId}'`).downloads === 2, 'the download limit holds');
  r = await admin.get(`/admin/orders/${dId}`);
  ok(r.text.includes('2 of 2 downloads used') && r.text.includes('1 license key waiting') && !r.text.includes('FG-AAAA-0001') && !r.text.includes('Ship this order'), 'staff see use, the owed key and no keys; nothing to ship');
  // Refilling the pool sends the owed key.
  r = await admin.post(`/admin/products/${DG}/keys`, { keys: 'FG-AAAA-0003\nFG-AAAA-0004' });
  ok(one(`SELECT COUNT(*) n FROM license_keys WHERE order_id = '${dId}'`).n === 3 && /License key: FG-AAAA-0003/.test(fs.readFileSync(LOG, 'utf8').slice(-4000)) && (await admin.follow(r)).text.includes('1 waiting order got its keys'), 'new keys go to the waiting order first, by email');
  await admin.post(`/admin/orders/${dId}/digital/reset`, {});
  ok((await fetch(`${W}${pathOf(dlUrl)}`)).status === 200, 'staff can reset access');
  // A refund closes the downloads.
  r = await admin.post(`/admin/orders/${dId}/refund`, { amount: '9.00', note: 'test' });
  ok(one(`SELECT revoked_at FROM order_downloads WHERE order_id = '${dId}'`).revoked_at && (await fetch(`${W}${pathOf(dlUrl)}`)).status === 410, 'a refund revokes the link');
  ok((await new Browser().get(guestLinkFor(dId))).text.includes('Downloads for this order are closed'), 'and the order page says so');
  ok((await admin.get('/admin/products/export.csv')).text.includes(`${DG},Field Guide`), 'export works with a digital product');
  ok(fs.readFileSync(LOG, 'utf8').includes('digital delivery') === false, 'no digital delivery errors in the log');

  console.log('Product reviews');
  // Off by default: nothing on the storefront, no route.
  r = await visitor.get(`/shop/${DG}`);
  ok(!r.text.includes('id="reviews"') && !r.text.includes('aggregateRating') && !r.text.includes('class="stars'), 'reviews are off by default: no section, stars or rating');
  r = await visitor.req('POST', `/shop/${DG}/reviews`, { form: { rating: '5', name: 'X', email: 'x@example.com' } });
  ok(r.status === 404, 'and the review form is closed');
  ok((await admin.get('/admin/products/reviews')).text.includes('Product reviews are off.'), 'the queue says reviews are off');
  r = await admin.post('/admin/settings/reviews', { reviews_enabled: '1', review_request_days: '99' });
  ok(one("SELECT value FROM cms_settings WHERE key = 'reviews_enabled'") === undefined || one("SELECT value FROM cms_settings WHERE key = 'reviews_enabled'").value !== '1', 'out-of-range request days are refused');
  await admin.post('/admin/settings/reviews', { reviews_enabled: '1', review_request_days: '7' });
  ok(one("SELECT value FROM cms_settings WHERE key = 'reviews_enabled'")?.value === '1', 'reviews turn on in Settings → Product reviews');
  r = await visitor.get(`/shop/${DG}`);
  ok(r.text.includes('id="reviews"') && r.text.includes('No reviews yet.') && r.text.includes(`action="/shop/${DG}/reviews"`) && !r.text.includes('aggregateRating'), 'the product page has the reviews section and the form, no rating yet');

  await admin.post('/admin/settings/webhooks/new', { url: 'https://hooks.example.com/reviews', current: 'correct horse battery' });
  // A public review: pending, not verified, nothing shown.
  const rv = (over = {}) => ({ rating: '4', title: 'Clear and useful', body: 'Well written.\n\nThe storage chapter alone was worth it.', name: 'Mara Lindqvist', email: 'reviewer@example.com', website: '', ...over });
  r = await visitor.req('POST', `/shop/${DG}/reviews`, { form: rv() });
  let rvRow = one(`SELECT * FROM product_reviews WHERE product_slug = '${DG}'`);
  ok(r.status === 303 && /review=sent/.test(r.loc ?? '') && rvRow?.status === 'pending' && rvRow.verified === 0 && rvRow.display_name === 'Mara L.' && !JSON.stringify(rvRow).includes('reviewer@example.com'), 'a public review waits for moderation, unverified, as first name and initial', JSON.stringify(rvRow));
  {
    const ev = sql("SELECT payload FROM webhook_deliveries WHERE event = 'review.submitted'");
    const d = ev.length === 1 ? JSON.parse(ev[0].payload).data.review : null;
    ok(d && d.id === rvRow.id && d.product === DG && d.rating === 4 && d.verified === false && d.updated === false, 'webhooks: a new review queues review.submitted (id, product, stars)');
    ok(!/Clear and useful|Well written|Mara|Lindqvist|reviewer@example/.test(ev[0]?.payload ?? 'x'), 'webhooks: and carries no title, text, name or email');
    sql('DELETE FROM webhook_deliveries'); sql('DELETE FROM webhook_endpoints');
  }
  r = await visitor.get(`/shop/${DG}?review=sent`);
  ok(r.text.includes('Your review will appear once the shop has read it') && !r.text.includes('Clear and useful'), 'the shopper is thanked; nothing is shown before approval');
  r = await visitor.req('POST', `/shop/${DG}/reviews`, { form: rv({ rating: '1', title: 'Overwrite' }) });
  ok(r.status === 409 && one(`SELECT rating FROM product_reviews WHERE id = '${rvRow.id}'`).rating === 4, 'the same email cannot review twice or overwrite a review');
  r = await visitor.req('POST', `/shop/${DG}/reviews`, { form: rv({ email: 'bot@example.com', website: 'http://spam.example' }) });
  ok(r.status === 303 && one(`SELECT COUNT(*) n FROM product_reviews WHERE product_slug = '${DG}'`).n === 1, 'the honeypot saves nothing');
  r = await visitor.req('POST', `/shop/${DG}/reviews`, { form: rv({ email: 'six@example.com', rating: '6' }) });
  ok(r.status === 400 && r.text.includes('Choose a rating from 1 to 5 stars.') && r.text.includes('six@example.com'), 'a bad rating is refused, and what was typed stays');
  r = await visitor.req('POST', `/shop/${DG}/reviews`, { form: rv({ email: 'not-an-email' }) });
  ok(r.status === 400, 'the email must be an address');

  // Moderation.
  r = await admin.get('/admin/products/reviews');
  ok(r.text.includes('Clear and useful') && r.text.includes('not verified') && r.text.includes('To review <span class="tab-n">1</span>'), 'staff see it in the queue');
  await admin.post(`/admin/products/reviews/${rvRow.id}/approve`, {});
  await admin.post(`/admin/products/reviews/${rvRow.id}/reply`, { reply: 'Thank you, Mara!' });
  r = await visitor.get(`/shop/${DG}`);
  ok(r.text.includes('Clear and useful') && r.text.includes('Mara L.') && r.text.includes('Reply from') && r.text.includes('Thank you, Mara!') && !r.text.includes('✓ Verified buyer'), 'approved: shown with the reply, no verified badge');
  const ld = [...r.text.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1])).find((x) => x['@type'] === 'Product');
  ok(ld?.aggregateRating?.ratingValue === '4.0' && ld.aggregateRating.reviewCount === 1 && ld.review?.[0]?.author?.name === 'Mara L.', 'the product structured data has the rating', JSON.stringify(ld?.aggregateRating));
  ok(r.text.includes('aria-label="Rated 4.0 out of 5, from 1 review"'), 'stars under the product name');
  ok((await visitor.get('/shop')).text.includes('class="stars sm"'), 'stars on the product card');

  // A buyer's signed link: verified, can rewrite their review.
  const rvTok = crypto.createHmac('sha256', LINK_SECRET).update(`review:${dId}:${DG}`).digest('hex').slice(0, 32);
  ok((await visitor.get(`/reviews/write/${dId}/${DG}?t=${'0'.repeat(32)}`)).status === 404, 'a wrong review link is refused');
  ok((await visitor.get(`/reviews/write/${A}/${DG}?t=${rvTok}`)).status === 404, 'a link for another order is refused');
  r = await visitor.get(`/reviews/write/${dId}/${DG}?t=${rvTok}`);
  ok(r.status === 200 && r.text.includes('Review Field Guide') && r.text.includes('verified-buyer badge') && !r.text.includes('id="rv-email"'), 'the signed link opens the form, with no email field');
  r = await visitor.req('POST', `/reviews/write/${dId}/${DG}?t=${rvTok}`, { form: { rating: '5', title: 'Exactly what I needed', body: '', name: 'Mara', website: '' } });
  const vRow = one(`SELECT * FROM product_reviews WHERE order_id = '${dId}'`);
  ok(r.status === 200 && r.text.includes('Thank you for your review') && vRow?.verified === 1 && vRow.status === 'pending', 'the review is verified, and waits for moderation', JSON.stringify(vRow));
  await admin.post(`/admin/products/reviews/${vRow.id}/approve`, {});
  r = await visitor.get(`/shop/${DG}`);
  ok(r.text.includes('Exactly what I needed') && r.text.includes('✓ Verified buyer') && r.text.includes('aria-label="Rated 4.5 out of 5, from 2 reviews"'), 'verified buyers get the badge; the average counts both');
  r = await visitor.get(`/reviews/write/${dId}/${DG}?t=${rvTok}`);
  ok(r.text.includes('Update review') && r.text.includes('Exactly what I needed'), 'opening the link again edits the same review');
  ok((await new Browser().get(guestLinkFor(dId))).text.includes('Review your items') && (await new Browser().get(guestLinkFor(dId))).text.includes(`/reviews/write/${dId}/${DG}?t=${rvTok}`), 'the delivered order page links to the review form');

  // Hide, then off again.
  await admin.post(`/admin/products/reviews/${rvRow.id}/reject`, {});
  r = await visitor.get(`/shop/${DG}`);
  ok(!r.text.includes('Clear and useful') && r.text.includes('from 1 review"'), 'a hidden review stops showing and counting');
  await admin.post('/admin/settings/reviews', { review_request_days: '7' });
  r = await visitor.get(`/shop/${DG}`);
  ok(!r.text.includes('id="reviews"') && !r.text.includes('aggregateRating') && !r.text.includes('class="stars') && (await visitor.get(`/reviews/write/${dId}/${DG}?t=${rvTok}`)).status === 404, 'turned off: no section, stars, structured data or review links');
  ok(!(await new Browser().get(guestLinkFor(dId))).text.includes('Review your items'), 'and no review links on the order page');
}

console.log('Collections');
const grid = (html) => html.slice(html.indexOf('<main'), html.indexOf('id="shop-data"') > 0 ? html.indexOf('id="shop-data"') : html.indexOf('</main>'));
const prodForm = (slug) => { const p = one(`SELECT * FROM products WHERE slug = '${slug}'`); return { name: p.name, price: (p.price_cents / 100).toFixed(2), status: p.status, sort: String(p.sort_key), mintage: p.mintage ? String(p.mintage) : '', description: p.description, specs: JSON.parse(p.specs).map((x) => `${x.label}: ${x.value}`).join('\n') }; };
await admin.post(`/admin/products/${WHITE}`, { ...prodForm(WHITE), tags: 'Silver, Bars, silver', ptype: 'Bar' });
await admin.post(`/admin/products/${GREEN}`, { ...prodForm(GREEN), tags: 'silver, rounds', ptype: 'Round' });
ok(one(`SELECT tags FROM products WHERE slug = '${WHITE}'`).tags === '["silver","bars"]' && one(`SELECT product_type FROM products WHERE slug = '${GREEN}'`).product_type === 'Round', 'products take tags (lowercased, de-duplicated) and a type');
r = await admin.post('/admin/collections/new', { title: 'Staff picks', handle: '', description: 'Chosen by hand.', kind: 'manual', match: 'all', sort: 'manual', status: 'active', sort_key: '1' });
ok(r.loc === '/admin/collections/staff-picks', 'a manual collection is created, its URL name from the title');
await admin.post('/admin/collections/staff-picks/products', { action: 'add', slug: RED });
await admin.post('/admin/collections/staff-picks/products', { action: 'add', slug: WHITE });
await admin.post('/admin/collections/staff-picks/products', { action: 'up', slug: WHITE });
ok(sql("SELECT product_slug FROM collection_products WHERE handle = 'staff-picks' ORDER BY position").map((x) => x.product_slug).join() === `${WHITE},${RED}`, 'products are added and reordered by hand');
// The product form (Shopify-style): vendor, collections, photos and Markdown on one save.
{
  const pf = await admin.get('/admin/products/new');
  ok(pf.text.includes('name="vendor"') && pf.text.includes('data-dropzone') && pf.text.includes('data-md-for="p-desc"') && pf.text.includes('data-serp') && pf.text.includes('value="staff-picks"'), 'product form: vendor, drop zone, formatting toolbar, search preview and collections are on the Add page');
  const fd = new FormData();
  for (const [k, v] of Object.entries({ name: 'Form Coin', slug: '', price: '12.00', status: 'active', sort: '5', description: 'A **bold** claim.\n\n- one\n- two', vendor: 'Example Mint', ptype: 'Coin', tags: 'form', collections_sent: '1' })) fd.append(k, v);
  fd.append('collections', 'staff-picks');
  fd.append('photos', new Blob([png], { type: 'image/png' }), 'form.png');
  const created = await admin.multipart('/admin/products/new', fd);
  ok(created.loc === '/admin/products/form-coin', 'product form: the URL handle comes from the title', String(created.loc));
  const row = one("SELECT vendor, images FROM products WHERE slug = 'form-coin'");
  ok(row.vendor === 'Example Mint' && JSON.parse(row.images).length === 1, 'product form: vendor and a photo are saved with the product');
  ok(sql("SELECT handle FROM collection_products WHERE product_slug = 'form-coin'").map((x) => x.handle).join() === 'staff-picks', 'product form: the chosen collection is saved');
  const shopPage = await visitor.get('/shop/form-coin');
  ok(shopPage.text.includes('<strong>bold</strong>') && shopPage.text.includes('<li>one</li>') && shopPage.text.includes('Example Mint'), 'product page: the description renders its Markdown and the vendor shows');
  const ep = await admin.get('/admin/products/form-coin');
  ok(ep.text.includes('value="Example Mint"') && /value="staff-picks"[^>]*checked/.test(ep.text), 'product form: the edit page shows the vendor and the ticked collection');
  const fd2 = new FormData();
  for (const [k, v] of Object.entries({ name: 'Form Coin', price: '12.00', status: 'active', sort: '5', description: 'Plain.', vendor: '', ptype: 'Coin', tags: 'form', collections_sent: '1' })) fd2.append(k, v);
  await admin.multipart('/admin/products/form-coin', fd2);
  ok(sql("SELECT handle FROM collection_products WHERE product_slug = 'form-coin'").length === 0 && one("SELECT vendor FROM products WHERE slug = 'form-coin'").vendor === '', 'product form: unticking a collection and clearing the vendor saves');
  ok(JSON.parse(one("SELECT images FROM products WHERE slug = 'form-coin'").images).length === 1, 'product form: saving without new files keeps the photos');
  // Pricing and identifiers: compare-at price, cost per item (admin only) and barcode.
  const fd3 = new FormData();
  for (const [k, v] of Object.entries({ name: 'Form Coin', price: '80.00', compare_at: '100.00', cost: '60.00', barcode: '4006-381 333931', status: 'active', sort: '5', description: 'Plain.', vendor: '', ptype: 'Coin', tags: 'form', collections_sent: '1' })) fd3.append(k, v);
  await admin.multipart('/admin/products/form-coin', fd3);
  const pr = one("SELECT compare_at_cents, cost_cents, barcode FROM products WHERE slug = 'form-coin'");
  ok(pr.compare_at_cents === 10000 && pr.cost_cents === 6000 && pr.barcode === '4006381333931', 'pricing: compare-at, cost and a cleaned barcode are saved');
  const sale = await visitor.get('/shop/form-coin');
  ok(sale.text.includes('price-was') && sale.text.includes('Save 20%') && sale.text.includes('"gtin":"4006381333931"'), 'pricing: the product page shows the struck-through price, the saving and the GTIN');
  ok(!sale.text.includes('60.00') || !/cost/i.test(sale.text), 'pricing: the cost per item never reaches the storefront');
  const ap = await admin.get('/admin/products/form-coin');
  ok(ap.text.includes('data-margin-out') && ap.text.includes('value="60.00"'), 'pricing: the admin page shows cost and the margin readout');
  const bad = new FormData();
  for (const [k, v] of Object.entries({ name: 'Form Coin', price: '80.00', compare_at: '70.00', status: 'active', sort: '5', description: 'Plain.', ptype: 'Coin', tags: 'form', collections_sent: '1' })) bad.append(k, v);
  const badRes = await admin.multipart('/admin/products/form-coin', bad);
  ok(one("SELECT compare_at_cents FROM products WHERE slug = 'form-coin'").compare_at_cents === 10000 && !String(badRes.loc ?? '').includes('saved'), 'pricing: a compare-at price below the price is refused');
}
r = await admin.post('/admin/collections/new', { title: 'Silver', kind: 'automated', match: 'all', sort: 'price-asc', status: 'active', rule_field_0: 'tag', rule_op_0: 'equals', rule_value_0: 'Silver', rule_field_1: 'price', rule_op_1: 'lt', rule_value_1: '100' });
ok(r.loc === '/admin/collections/silver', 'an automated collection is created with conditions');
r = await admin.post('/admin/collections/new', { title: 'Bad', kind: 'automated', match: 'all', sort: 'title', status: 'active', rule_field_0: 'price', rule_op_0: 'contains', rule_value_0: 'x' });
ok(r.status === 200 && r.text.includes('doesn’t fit') && !one("SELECT handle FROM collections WHERE handle = 'bad'"), 'a condition that does not fit is refused');
r = await visitor.get('/collections/silver');
r.text = grid(r.text);
ok(r.status === 200 && r.text.includes('Silver Round') && r.text.includes('Silver Bar 1 oz') && !r.text.includes('Gold Chip') && r.text.indexOf('Silver Round') < r.text.indexOf('Silver Bar 1 oz'), 'an automated collection shows the matching products, sorted by price');
r = await visitor.get('/collections/staff-picks?sort=title');
r.text = grid(r.text);
ok(r.text.indexOf('Gold Chip') < r.text.indexOf('Silver Bar 1 oz') && r.text.includes('Chosen by hand.'), 'shoppers can re-sort a collection');
sql(`UPDATE stock SET qty = 0 WHERE slug = '${RED}'`);
r = await visitor.get('/collections/staff-picks?available=1');
r.text = grid(r.text);
ok(!r.text.includes('Gold Chip') && r.text.includes('Silver Bar 1 oz'), '"In stock only" hides sold-out products');
sql(`UPDATE stock SET qty = 14 WHERE slug = '${RED}'`);
r = await visitor.get('/collections');
r.text = grid(r.text);
ok(r.text.includes('/collections/staff-picks') && r.text.includes('/collections/silver') && r.text.indexOf('>Silver<') < r.text.indexOf('Staff picks'), 'the collections page lists active collections by position');
ok((await visitor.get('/collections/all')).loc === '/shop' && (await visitor.get('/collections/nope')).status === 404, '/collections/all is the shop; unknown collections are 404');
await admin.post('/admin/collections/staff-picks', { title: 'Staff picks', description: 'Chosen by hand.', kind: 'manual', match: 'all', sort: 'manual', status: 'draft', sort_key: '1' });
ok((await visitor.get('/collections/staff-picks')).status === 404 && !(await visitor.get('/collections')).text.includes('staff-picks'), 'a draft collection is hidden');
ok((await visitor.get('/sitemap.xml')).text.includes('/collections/silver') && !(await visitor.get('/sitemap.xml')).text.includes('staff-picks'), 'active collections are in the sitemap');
r = await admin.get('/admin/collections');
ok(r.status === 200 && r.text.includes('Automated · 2 conditions') && r.text.includes('Staff picks'), 'the admin lists collections');
const ced = JSON.parse((await admin.get('/admin/theme/editor')).text.match(/id="editor-data">([\s\S]*?)<\/script>/)[1]);
ok(ced.collections.some((x) => x.handle === 'silver') && ced.links.some((l) => l.url === '/collections/silver'), 'the theme editor offers collections and link suggestions');
const ct = structuredClone(ced.theme);
ct.groups.home = [{ id: 'fp', type: 'featured-products', settings: { heading: 'Silver', collection: 'silver' } }, { id: 'cl', type: 'collection-list', settings: { heading: 'Browse' } }];
r = await admin.req('POST', '/admin/theme/frame?page=home', { json: ct });
const fpHtml = r.text.slice(r.text.indexOf('data-t-section="fp"'), r.text.indexOf('data-t-section="cl"'));
ok(fpHtml.includes('Silver Round') && !fpHtml.includes('Gold Chip') && fpHtml.includes('href="/collections/silver"') && r.text.slice(r.text.indexOf('data-t-section="cl"')).includes('/collections/silver'), 'featured products can show a collection, and the collection list section links to them');
await admin.post('/admin/collections/silver/delete', {});
ok(!one("SELECT handle FROM collections WHERE handle = 'silver'") && one(`SELECT slug FROM products WHERE slug = '${GREEN}'`), 'deleting a collection keeps its products');

console.log('Discounts');
sql(`UPDATE stock SET qty = 50 WHERE slug IN ('${WHITE}', '${GREEN}', '${RED}')`);
const priceOf = (slug) => one(`SELECT price_cents FROM products WHERE slug = '${slug}'`).price_cents;
const gP = priceOf(GREEN), wP = priceOf(WHITE), rP = priceOf(RED);
const preview = (lines, code) => visitor.req('POST', '/api/cms/discounts/preview', { json: { lines, code }, origin: W }).then((x) => ({ status: x.status, ...JSON.parse(x.text) }));
// The combination boxes as the form has them ticked for a new discount: an amount discount with free shipping.
const dForm = (over = {}) => ({ combines_shipping: '1', method: 'code', code: '', title: '', value_kind: 'percent', value: '10', min_kind: 'none', min_value: '', usage_limit: '', starts_at: '', ends_at: '', active: '1', ...over });
// Price rules (quantity breaks): the admin form, the cart preview, the product page.
r = await admin.post('/admin/discounts/price-rules/new', { title: 'Bulk bars', target_kind: 'products', target_products: WHITE, value_kind: 'fixed', tiers: '3 = 50', allow_discounts: '1', active: '1' });
const ruleRow = one("SELECT * FROM price_rules WHERE title = 'Bulk bars'");
ok(ruleRow && r.loc === `/admin/discounts/price-rules/${ruleRow.id}` && JSON.parse(ruleRow.tiers)[0].value === 5000, 'a price rule is saved', `${r.status} ${r.loc} ${JSON.stringify(ruleRow)}`);
ok((await admin.get('/admin/discounts/price-rules')).text.includes('Bulk bars') && (await admin.get(r.loc)).text.includes('3 = 50.00'), 'the rule is listed and editable');
let pb = await preview([{ slug: WHITE, qty: 3 }]);
ok(pb.discounts?.length === 1 && pb.discounts[0].title === 'Bulk bars' && pb.discounts[0].subscription === false && pb.discountCents === 2700, 'the cart preview shows the quantity price', JSON.stringify(pb));
ok((await preview([{ slug: WHITE, qty: 2 }])).discountCents === 0, 'below the quantity nothing changes');
ok((await visitor.req('GET', `/shop/${WHITE}`)).text.includes('3 or more:'), 'the product page lists the break');
ok((await admin.post('/admin/discounts/price-rules/new', { title: 'x', target_kind: 'all', value_kind: 'fixed', tiers: '3 = 50' })).text.includes('exactly one product'), 'a set price needs one product');
await admin.post(`/admin/discounts/price-rules/${ruleRow.id}/delete`, {});
ok(!one('SELECT id FROM price_rules') && (await preview([{ slug: WHITE, qty: 3 }])).discountCents === 0, 'deleting the rule ends it');
r = await admin.get('/admin/discounts/new');
ok(r.status === 200 && r.text.includes('Amount off products') && r.text.includes('Buy X get Y') && r.text.includes('Free shipping'), 'creating a discount starts with the four Shopify types');
{
  const { JSDOM: SBDOM, VirtualConsole: SBVC } = await import('jsdom');
  const pg = await admin.get('/admin/discounts/new?type=products');
  const pd = new SBDOM(pg.text, { url: `${W}/admin/discounts/new`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new SBVC() });
  const pw = pd.window, p$ = pw.document;
  pw.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  pw.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  pw.eval(fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8'));
  const sel = p$.querySelector('select[data-picker="products"]');
  const nOpts = sel ? sel.options.length : 0;
  ok(sel && sel.hidden && p$.querySelector('.picker [data-picker-open]') && nOpts > 1, 'picker: the product list is a Browse button, the <select> stays hidden but is still the field that is submitted');
  p$.querySelector('select[data-picker="products"] + .picker [data-picker-open]').click();
  const dlg = p$.querySelector('dialog.picker-dialog');
  ok(dlg && dlg.hasAttribute('open') && dlg.querySelectorAll('.picker-row').length === nOpts && dlg.querySelector('.picker-search'), 'picker: Browse opens a dialog with a search box and one checkbox row per product');
  const first = dlg.querySelector('.picker-row span').textContent;
  const q = dlg.querySelector('.picker-search'); q.value = first.slice(0, 3).toUpperCase(); q.dispatchEvent(new pw.Event('input', { bubbles: true }));
  ok([...dlg.querySelectorAll('.picker-row')].filter((r) => !r.hidden).every((r) => r.textContent.toLowerCase().includes(first.slice(0, 3).toLowerCase())), 'picker: search filters the list, ignoring case');
  q.value = 'zzzz-no-such-product'; q.dispatchEvent(new pw.Event('input', { bubbles: true }));
  ok(!dlg.querySelector('.picker-none').hidden, 'picker: an empty search says so');
  q.value = ''; q.dispatchEvent(new pw.Event('input', { bubbles: true }));
  dlg.querySelector('.picker-row input').click();
  ok(dlg.querySelector('[data-pk-ok]').textContent === 'Select (1)', 'picker: the Select button counts what is ticked');
  let changed = 0; sel.form.addEventListener('change', () => { changed++; });
  dlg.querySelector('[data-pk-ok]').click();
  ok(!p$.querySelector('dialog.picker-dialog') && sel.selectedOptions.length === 1 && p$.querySelectorAll('.picker-chips .chip').length === 1 && changed >= 1, 'picker: Select applies the choice to the field, shows a chip and tells the save bar');
  ok(p$.querySelector('input[name="target_kind"][value="products"]')?.checked !== false, 'picker: choosing products also picks "Specific products"');
  p$.querySelector('.chip-x').click();
  ok(sel.selectedOptions.length === 0 && !p$.querySelector('.picker-chips .chip'), 'picker: the chip\'s × removes the item');
  p$.querySelector('select[data-picker="products"] + .picker [data-picker-open]').click();
  p$.querySelector('dialog.picker-dialog .picker-row input').click();
  p$.querySelector('dialog.picker-dialog [data-pk-cancel]').click();
  ok(sel.selectedOptions.length === 0, 'picker: Cancel leaves the field alone');
}
r = await admin.post('/admin/discounts/new?type=order', dForm({ code: ' save 10 ', usage_limit: '2', once_per_customer: '1' }));
const save10 = one("SELECT * FROM discounts WHERE code = 'SAVE10'");
ok(r.loc === `/admin/discounts/${save10?.id}` && save10.type === 'order' && save10.value === 10 && save10.usage_limit === 2 && save10.once_per_customer === 1 && save10.title === 'SAVE10', 'a code discount is saved (code upper-cased, spaces dropped, title from the code)', JSON.stringify(save10));
ok((await admin.post('/admin/discounts/new?type=order', dForm({ code: 'SAVE10' }))).text.includes('already in use'), 'codes are unique');
ok((await admin.post('/admin/discounts/new?type=order', dForm({ code: 'BIG', value: '150' }))).text.includes('from 1 to 100') && !one("SELECT id FROM discounts WHERE code = 'BIG'"), 'a percentage over 100 is refused');
ok((await admin.post('/admin/discounts/new?type=order', dForm({ method: 'automatic' }))).text.includes('Give the automatic discount a title'), 'an automatic discount needs a title');
ok((await admin.post('/admin/discounts/new?type=products', dForm({ code: 'PICK', target_kind: 'products' }))).text.includes('Pick at least one product'), 'specific products need a pick');
r = await admin.post('/admin/discounts/new?type=order', dForm({ code: '' }));
ok(/^[A-HJ-NP-Z2-9]{10}$/.test(one('SELECT code FROM discounts ORDER BY id DESC LIMIT 1').code), 'an empty code is generated');
await admin.post(`/admin/discounts/${one('SELECT id FROM discounts ORDER BY id DESC LIMIT 1').id}/delete`, {});

let pr = await preview([{ slug: GREEN, qty: 2 }], 'save10');
ok(pr.status === 200 && pr.code === 'SAVE10' && pr.subtotalCents === 2 * gP && pr.discountCents === Math.floor(2 * gP / 10) && pr.totalCents === 2 * gP - pr.discountCents && pr.title === 'SAVE10', 'the checkout preview prices a code on the server', JSON.stringify(pr));
pr = await preview([{ slug: GREEN, qty: 2 }], 'NOPE-NOPE');
ok(pr.codeError === 'This code isn’t valid.' && pr.discountCents === 0, 'an unknown code is reported');
ok((await preview([{ slug: GREEN, qty: 2, priceCents: 1 }], null)).subtotalCents === 2 * gP, 'prices sent by the browser are ignored');

const dEmail = (n) => ({ ...shopOrder().buyer, email: `disc${n}@example.com` });
r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 2 }], buyer: dEmail(1), discountCode: 'save10' }));
const d1 = JSON.parse(r.text).orderId;
let d1o = d1 ? order(d1) : null;
ok(r.status === 201 && d1o.subtotal_cents === 2 * gP && d1o.discount_cents === Math.floor(2 * gP / 10) && d1o.total_cents === 2 * gP - d1o.discount_cents && d1o.discount_title === 'SAVE10', 'checkout applies the code: subtotal, discount and total are stored', r.text);
ok(one(`SELECT COUNT(*) n FROM discount_redemptions WHERE order_id = '${d1}'`).n === 1, 'and records the use');
r = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: dEmail(1), discountCode: 'SAVE10' }));
ok(r.status === 400 && JSON.parse(r.text).field === 'discountCode' && JSON.parse(r.text).message === 'You’ve already used this discount.', 'one use per customer (by email)', r.text);
ok((await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: dEmail(2), discountCode: 'SAVE10' }))).status === 201, 'a second customer can use it');
r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: dEmail(3), discountCode: 'SAVE10' }));
ok(r.status === 400 && JSON.parse(r.text).message === 'This discount has been used up.', 'the total usage limit holds', r.text);
await admin.post(`/admin/orders/${d1}/close`, { to: 'cancelled' });
ok((await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: dEmail(3), discountCode: 'SAVE10' }))).status === 201, 'a cancelled order gives its use back');
ok((await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: dEmail(4), discountCode: 'BAD CODE!' }))).status === 400, 'a malformed code is refused at checkout');

r = await admin.post('/admin/discounts/new?type=bxgy', dForm({ method: 'automatic', title: 'Buy 2 get 1 free', buy_qty: '2', buy_kind: 'all', get_qty: '1', get_value: '100', max_uses: '1', target_kind: 'products', target_products: GREEN }));
const bx = one("SELECT * FROM discounts WHERE title = 'Buy 2 get 1 free'");
ok(bx && bx.method === 'automatic' && bx.code === null && JSON.parse(bx.targets).ids[0] === GREEN, 'an automatic buy X get Y discount is saved', r.text.slice(0, 300));
pr = await preview([{ slug: WHITE, qty: 2 }, { slug: GREEN, qty: 1 }], null);
ok(pr.discountCents === gP && pr.title === 'Buy 2 get 1 free', 'automatic discounts apply with no code (the cheapest qualifying item is free)', JSON.stringify(pr));
ok((await preview([{ slug: WHITE, qty: 3 }], null)).discountCents === 0, 'only the "get" products are discounted');
r = await admin.post('/admin/discounts/new?type=order', dForm({ code: 'HALF', value: '50' }));
pr = await preview([{ slug: WHITE, qty: 2 }, { slug: GREEN, qty: 1 }], 'HALF');
ok(pr.discountCents === Math.floor((2 * wP + gP) / 2) && pr.title === 'HALF', 'one amount discount per order: the bigger one wins');

await admin.post('/admin/discounts/new?type=shipping', dForm({ method: 'automatic', title: 'Free shipping over 300', min_kind: 'amount', min_value: '300', combines_product: '1', combines_order: '1' }));
ok(!(await preview([{ slug: GREEN, qty: 1 }], null)).freeShipping, 'free shipping waits for its minimum');
pr = await preview([{ slug: RED, qty: 2 }], null);
ok(pr.freeShipping === true && pr.shippingTitle === 'Free shipping over 300' && pr.discountCents === 0, 'free shipping once the minimum is met');
r = await checkout(shopOrder({ lines: [{ slug: RED, qty: 2 }, { slug: WHITE, qty: 2 }, { slug: GREEN, qty: 1 }], buyer: dEmail(5) }));
const { orderId: d5, receiptToken: d5t } = JSON.parse(r.text);
const d5o = order(d5);
ok(r.status === 201 && d5o.free_shipping === 1 && d5o.discount_cents === gP && d5o.total_cents === 2 * rP + 2 * wP && d5o.status === 'awaiting_payment' && d5o.shipping_cents === 0, 'an order gets the automatic amount discount and free shipping together, and checkout invoices it', JSON.stringify(d5o));
r = await admin.get(`/admin/orders/${d5}`);
ok(r.text.includes('Buy 2 get 1 free') && r.text.includes('€0.00'), 'the order page shows the discount and free shipping on the invoice');
await admin.post(`/admin/orders/${d5}/invoice`, { shipping: '0' });
inv = await invoice(order(d5).btcpay_invoice_id);
ok(inv.amount === (d5o.total_cents / 100).toFixed(2), 'the BTCPay invoice charges the discounted total', inv.amount);
const d5s = JSON.parse((await visitor.get(`/api/cms/orders/${d5}/summary?t=${encodeURIComponent(d5t)}`)).text);
ok(d5s.discountCents === gP && d5s.discountTitle === 'Buy 2 get 1 free' && d5s.totalCents === d5o.total_cents, 'the order-received summary shows the discount');

await admin.post(`/admin/discounts/${bx.id}/toggle`, {});
ok((await preview([{ slug: WHITE, qty: 2 }, { slug: GREEN, qty: 1 }], null)).discountCents === 0, 'a disabled discount stops applying');
await admin.post(`/admin/discounts/${save10.id}`, dForm({ code: 'SAVE10', usage_limit: '', starts_at: '2099-01-01T00:00' }));
pr = await preview([{ slug: GREEN, qty: 1 }], 'SAVE10');
ok(pr.codeError === 'This code isn’t valid.' && pr.discountCents === 0, 'a scheduled code does not work yet (and does not reveal that it exists)', JSON.stringify(pr));
r = await admin.get('/admin/discounts');
ok(r.status === 200 && r.text.includes('SAVE10') && r.text.includes('Scheduled') && r.text.includes('Disabled') && r.text.includes('Buy 2, get 1 free'), 'the admin lists discounts with status and summary');
r = await admin.get(`/admin/discounts/${save10.id}`);
ok(r.status === 200 && r.text.includes('Recent orders') && r.text.includes(d1) && r.text.includes('(cancelled)'), 'a discount page shows its uses');
r = await visitor.get('/shop/checkout');
ok(r.text.includes('id="discount-code"') && r.text.includes('id="discount-apply"'), 'the checkout has a discount code field');
// Guessing codes is throttled per IP.
let last;
for (let i = 0; i < 21; i++) last = await preview([{ slug: GREEN, qty: 1 }], `GUESS${i}X`);
ok(last.status === 429, 'guessing codes is throttled', String(last.status));
sql("DELETE FROM cms_login_attempts WHERE key LIKE 'discount:%'");

console.log('Stacking discounts');
{
  // Only the discounts of this block are on; the others are switched back on afterwards.
  const was = sql('SELECT id FROM discounts WHERE active = 1').map((x) => x.id);
  sql('UPDATE discounts SET active = 0');
  r = await admin.get('/admin/discounts/new?type=order');
  ok(r.text.includes('name="combines_product"') && r.text.includes('name="combines_order"') && /name="combines_shipping"[^>]*checked/.test(r.text) && !/name="combines_order"[^>]*checked/.test(r.text), 'the discount form has the combination boxes, ticked as discounts behaved before');
  ok(!(await admin.get('/admin/discounts/new?type=shipping')).text.includes('name="combines_shipping"'), 'free shipping can’t combine with free shipping');
  const stackAll = { combines_product: '1', combines_order: '1', combines_shipping: '1' };
  await admin.post('/admin/discounts/new?type=products', dForm({ ...stackAll, code: 'STACKP', value: '50', target_kind: 'products', target_products: GREEN, usage_limit: '1' }));
  await admin.post('/admin/discounts/new?type=order', dForm({ ...stackAll, code: 'STACKO', value: '10' }));
  await admin.post('/admin/discounts/new?type=order', dForm({ code: 'ALONE', value: '1' }));
  const lines = [{ slug: GREEN, qty: 1 }, { slug: WHITE, qty: 1 }];
  const p50 = Math.floor(gP / 2), o10 = Math.floor((gP + wP - p50) / 10);
  const stacked = (codes) => visitor.req('POST', '/api/cms/discounts/preview', { json: { lines, codes }, origin: W }).then((x) => JSON.parse(x.text));
  let pv = await stacked(['STACKP', 'STACKO', 'ALONE']);
  ok(pv.discountCents === p50 + o10 && pv.discounts.map((d) => d.title).join() === 'STACKP,STACKO' && pv.codes.join() === 'STACKP,STACKO' && pv.codeErrors.length === 1 && pv.codeErrors[0].code === 'ALONE', 'combined codes stack (product first, order on the rest); one that may not is reported', JSON.stringify(pv));
  ok((await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines, codes: ['A01', 'A02', 'A03', 'A04', 'A05', 'A06'] }, origin: W })).status === 400, 'more than five codes are refused');
  sql('DELETE FROM cms_login_attempts');
  const wrongTries = () => sql("SELECT COUNT(*) AS n FROM cms_login_attempts WHERE key LIKE 'discount%'")[0].n;
  await stacked(['STACKP', 'STACKO', 'ALONE']);
  ok(wrongTries() === 0, 'codes that exist are not counted against the visitor, alone or together', String(wrongTries()));
  await stacked(['STACKP', 'NOPE1', 'NOPE2']);
  ok(wrongTries() === 2, 'each unknown code in a request counts as one try', String(wrongTries()));
  r = await checkout(shopOrder({ lines, buyer: dEmail(30), discountCodes: ['STACKP', 'STACKO', 'ALONE'] }));
  ok(r.status === 400 && JSON.parse(r.text).field === 'discountCode' && JSON.parse(r.text).code === 'ALONE', 'checkout names the code it can’t use', r.text);
  r = await checkout(shopOrder({ lines, buyer: dEmail(30), discountCodes: ['STACKP', 'STACKO'] }));
  const { orderId: st, receiptToken: stT } = JSON.parse(r.text);
  const so = order(st);
  ok(r.status === 201 && so.discount_cents === p50 + o10 && so.total_cents === gP + wP - p50 - o10 && so.discount_title === 'STACKP, STACKO' && one(`SELECT COUNT(*) n FROM discount_redemptions WHERE order_id = '${st}'`).n === 2, 'the order gets both and records both uses', r.text);
  const sum = JSON.parse((await visitor.get(`/api/cms/orders/${st}/summary?t=${encodeURIComponent(stT)}`)).text);
  ok(sum.discounts?.length === 2 && sum.discounts[0].amountCents === p50, 'the order-received summary lists each discount', JSON.stringify(sum.discounts));
  r = await admin.get(`/admin/orders/${st}`);
  ok(r.text.includes('Discount (STACKP)') && r.text.includes('Discount (STACKO)'), 'the admin order lists each discount');
  r = await admin.get(`/admin/orders/export.csv?ids=${st}`);
  ok(r.text.includes(`STACKP ${p50}; STACKO ${o10}`), 'the CSV lists each discount', r.text);
  pv = await stacked(['STACKP']);
  ok(pv.discountCents === 0 && pv.codeError === 'This discount has been used up.', 'the usage limit of a stacked code was claimed');
  await admin.post(`/admin/orders/${st}/close`, { to: 'cancelled' });
  ok((await stacked(['STACKP', 'STACKO'])).discountCents === p50 + o10, 'cancelling gives every use back');
  // The storefront script itself, on the real cart and checkout pages.
  const { JSDOM: StackDOM, VirtualConsole: StackVC } = await import('jsdom');
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  for (const [path, input, apply, tags, rows] of [['/shop/cart', '#cart-code', '#cart-code-apply', '#cart-code-tag', '#cart-discount'], ['/shop/checkout', '#discount-code', '#discount-apply', '#discount-tag', '#discount-row']]) {
    sql("DELETE FROM cms_login_attempts WHERE key LIKE 'preview:%'");
    const page = await visitor.get(path);
    const dom = new StackDOM(page.text, { url: `${W}${path}`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new StackVC() });
    const w = dom.window, d = w.document;
    w.fetch = async (u, init = {}) => {
      const url = String(u).replace(W, '');
      const x = init.method === 'POST' ? await visitor.req('POST', url, { json: JSON.parse(init.body), origin: W }) : await visitor.get(url);
      return { ok: x.status === 200, status: x.status, json: async () => JSON.parse(x.text) };
    };
    w.localStorage.setItem('bitpifyCart', JSON.stringify({ lines: [{ slug: GREEN, quantity: 1 }, { slug: WHITE, quantity: 1 }] }));
    w.eval(fs.readFileSync(new URL('../public/js/shop.js', import.meta.url), 'utf8'));
    await wait(500);
    const enter = async (code) => { d.querySelector(input).value = code; d.querySelector(apply).click(); await wait(500); };
    await enter('stackp');
    await enter('stacko');
    await enter('alone');
    ok(d.querySelectorAll(`${tags} .discount-tag`).length === 2 && d.querySelectorAll(`${rows} > div`).length === 2 && w.sessionStorage.getItem('bitpify.discount') === 'STACKP,STACKO', `${path}: two codes are kept and shown with a row each; one that may not combine is not`, d.querySelector(tags).textContent);
    d.querySelector(`${tags} .link-btn`).click();
    await wait(500);
    ok(d.querySelectorAll(`${tags} .discount-tag`).length === 1 && d.querySelectorAll(`${rows} > div`).length === 1 && w.sessionStorage.getItem('bitpify.discount') === 'STACKO', `${path}: each code can be removed on its own`);
    w.close();
  }
  sql("DELETE FROM discounts WHERE code IN ('STACKP', 'STACKO', 'ALONE')");
  if (was.length) sql(`UPDATE discounts SET active = 1 WHERE id IN (${was.join()})`);
}

console.log('Pages, blog and policies');
r = await admin.post('/admin/pages/new', { title: 'About us', handle: '', status: 'published', seo_title: '', seo_description: '',
  body: '# Who we are\n\nWe mint **silver**.\nIn small runs.\n\n<script>alert(1)</script>\n\n- [Shop](/shop)\n- [bad](javascript:alert)\n\n![x](https://tracker.example/p.gif)' });
ok(r.loc === '/admin/pages/about-us', 'a page is created, its URL name from the title');
r = await visitor.get('/pages/about-us');
ok(r.status === 200 && r.text.includes('<h2 id="who-we-are">Who we are</h2>') && r.text.includes('We mint <strong>silver</strong>.<br>In small runs.') && r.text.includes('<a href="/shop">Shop</a>'), 'the page renders its Markdown');
ok(r.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !r.text.includes('javascript:alert') && !r.text.includes('tracker.example'), 'raw HTML is escaped; unsafe links and outside images are dropped');
ok((await admin.post('/admin/pages/new', { title: 'About us', status: 'published', body: '' })).text.includes('already exists'), 'page URLs are unique');
r = await admin.req('POST', '/admin/content/preview', { json: { body: 'Hi **there**' } });
ok(JSON.parse(r.text).html === '<p>Hi <strong>there</strong></p>', 'the editor preview uses the same renderer');
ok((await visitor.req('POST', '/admin/content/preview', { json: { body: 'x' } })).status !== 200, 'and needs a staff login');
await admin.post('/admin/pages/about-us', { title: 'About us', status: 'hidden', body: 'Hidden now.', seo_title: '', seo_description: '' });
ok((await visitor.get('/pages/about-us')).status === 404, 'a hidden page is not found');
await admin.post('/admin/pages/about-us', { title: 'About us', status: 'published', body: 'We mint silver.', seo_title: 'About Example Mint', seo_description: 'A small mint.' });
r = await visitor.get('/pages/about-us');
ok(r.text.includes('<title>About Example Mint') && r.text.includes('content="A small mint."'), 'pages have their own search listing');

r = await admin.post('/admin/blog/new', { title: 'First release!', blog: 'news', body: 'The **first** run.', excerpt: '', author: 'Reese', tags: 'Release, Silver, release', status: 'published', published_at: '', seo_title: '', seo_description: '' });
const postId = r.loc?.match(/\/admin\/blog\/posts\/(\d+)$/)?.[1];
const firstPost = one(`SELECT * FROM articles WHERE id = ${postId}`);
ok(postId && firstPost.handle === 'first-release' && firstPost.tags === '["release","silver"]' && firstPost.published_at > 0, 'a blog post is created (tags lowercased, de-duplicated; published now)', JSON.stringify(firstPost));
await admin.post('/admin/blog/new', { title: 'Coming soon', blog: 'news', body: 'Soon.', tags: 'gold', status: 'published', published_at: '2099-01-01T00:00' });
await admin.post('/admin/blog/new', { title: 'Draft notes', blog: 'news', body: 'Secret.', tags: '', status: 'hidden', published_at: '' });
r = await visitor.get('/blogs/news');
ok(r.status === 200 && r.text.includes('First release!') && r.text.includes('The first run.') && !r.text.includes('Coming soon') && !r.text.includes('Draft notes'), 'the blog lists live posts only, with excerpts');
ok((await visitor.get('/blogs/news/coming-soon')).status === 404 && (await visitor.get('/blogs/news/draft-notes')).status === 404, 'scheduled and hidden posts are not found');
r = await visitor.get('/blogs/news/first-release');
ok(r.status === 200 && r.text.includes('<strong>first</strong>') && r.text.includes('Reese') && r.text.includes('href="/blogs/news?tag=silver"'), 'a post page shows its body, author and tags');
ok((await visitor.get('/blogs/news?tag=silver')).text.includes('First release!') && !(await visitor.get('/blogs/news?tag=gold')).text.includes('Coming soon'), 'posts filter by tag');
r = await visitor.get('/blogs/news/feed.atom');
ok(r.headers.get('content-type').startsWith('application/atom+xml') && r.text.includes('<title>First release!</title>') && !r.text.includes('Coming soon') && r.text.includes('&lt;strong&gt;first&lt;/strong&gt;'), 'the blog has an Atom feed of live posts');
ok((await visitor.get('/blogs/nope')).status === 404, 'unknown blogs are not found');
await admin.post('/admin/blog/blogs/new', { title: 'Guides', handle: '' });
ok(one("SELECT title FROM blogs WHERE handle = 'guides'")?.title === 'Guides', 'more blogs can be added');
await admin.post('/admin/blog/blogs/news/delete', {});
ok(one("SELECT handle FROM blogs WHERE handle = 'news'"), 'a blog with posts cannot be deleted');

r = await admin.get('/admin/settings/policies');
ok(r.status === 200 && r.text.includes('Use this template') && r.text.includes('30 days after delivery') && r.text.includes('shop@example.com'), 'policy templates are filled with the shop\'s retention and contact');
await admin.post('/admin/settings/policies', { policy_refund: '# Returns\n\nWithin 14 days.', policy_privacy: 'We keep little.', policy_terms: '', policy_shipping: '', policy_contact: '' });
r = await visitor.get('/policies/refund-policy');
ok(r.status === 200 && r.text.includes('<h2 id="returns">Returns</h2>') && r.text.includes('Last updated'), 'a policy with text has its page');
ok((await visitor.get('/policies/terms-of-service')).status === 404 && (await visitor.get('/policies/whatever')).status === 404, 'empty or unknown policies are not found');
r = await visitor.get('/shop/checkout');
ok(r.text.includes('class="policy-links"') && r.text.includes('href="/policies/refund-policy"') && r.text.includes('href="/policies/privacy-policy"') && !r.text.includes('/policies/terms-of-service'), 'the checkout links the policies that have text');
ok((await visitor.get('/')).text.includes('class="t-policies"'), 'so does the store footer');
for (const [p, want] of [['/', true], ['/shop', true], ['/account/login', false], ['/admin/login', false]]) {
  const csp = (await new Browser().get(p)).headers.get('content-security-policy') || '';
  ok(csp.includes("require-trusted-types-for 'script'") === want, `${p}: Trusted Types ${want ? 'enforced' : 'not set'}`);
}
r = await visitor.get('/sitemap.xml');
ok(r.text.includes('/pages/about-us') && r.text.includes('/blogs/news/first-release') && r.text.includes('/policies/refund-policy') && !r.text.includes('coming-soon'), 'pages, posts and policies are in the sitemap');
const ced2 = JSON.parse((await admin.get('/admin/theme/editor')).text.match(/id="editor-data">([\s\S]*?)<\/script>/)[1]);
ok(ced2.blogs.some((b) => b.handle === 'news') && ced2.links.some((l) => l.url === '/pages/about-us') && ced2.links.some((l) => l.url === '/policies/refund-policy'), 'the theme editor offers blogs, pages and policies');
const bt = structuredClone(ced2.theme);
bt.groups.home = [{ id: 'bp', type: 'blog-posts', settings: { heading: 'Journal', blog: 'news' } }];
r = await admin.req('POST', '/admin/theme/frame?page=home', { json: bt });
ok(r.text.includes('Journal') && r.text.includes('href="/blogs/news/first-release"') && !r.text.includes('Coming soon'), 'the blog posts section shows live posts on the home page');

console.log('Store search');
r = await visitor.get('/search');
ok(r.status === 200 && r.text.includes('role="search"') && r.text.includes('name="robots" content="noindex'), 'the search page has a form and is kept out of search engines');
ok((await visitor.get('/')).text.includes('href="/search" aria-label="Search"'), 'the header has a search icon');
r = await visitor.get('/search?q=Silver');
ok(r.status === 200 && r.text.includes(`href="/shop/${WHITE}"`) && r.text.includes('href="/pages/about-us"') && r.text.includes('href="/blogs/news/first-release"'), 'one query finds products, pages and posts');
ok(!r.text.includes(`href="/shop/${RED}"`), '…and only what matches');
r = await visitor.get('/search?q=' + encodeURIComponent('test coin'));
ok(!r.text.includes('/shop/test-coin') && r.text.includes('No results'), 'archived products are not found');
r = await visitor.get('/search?q=soon');
ok(!r.text.includes('coming-soon') && !r.text.includes('draft-notes'), 'scheduled and hidden posts are not found');
r = await visitor.get('/search?q=' + encodeURIComponent('<script>alert(1)</script>'));
ok(r.status === 200 && !r.text.includes('<script>alert(1)') && r.text.includes('&lt;script&gt;'), 'the query is escaped where it is shown');
r = await visitor.get('/api/cms/search?q=silver&limit=1');
let sj = JSON.parse(r.text);
ok(r.status === 200 && sj.products.length === 1 && sj.products[0].url.startsWith('/shop/') && typeof sj.products[0].available === 'boolean' && sj.pages.some((x) => x.url === '/pages/about-us'), 'search is also JSON, for a storefront hosted elsewhere');
ok(!JSON.stringify(sj).includes('test-coin') && JSON.parse((await visitor.get('/api/cms/search?q=%20')).text).products.length === 0, 'with the same rules, and an empty query finds nothing');
ok((await visitor.get('/robots.txt')).text.includes('Disallow: /search'), 'robots.txt keeps search results out of indexes');
r = await admin.get('/admin/search?q=' + encodeURIComponent('test coin'));
ok(r.text.includes('href="/admin/products/test-coin"') && r.text.includes('Archived'), 'admin search finds products by name, archived ones included');

console.log('Shipping zones');
r = await admin.get('/admin/settings/shipping');
ok(r.status === 200 && r.text.includes('United States') && r.text.includes('Rest of the world') && r.text.includes('Standard international'), 'the old two amounts became two zones');
const z0 = sql('SELECT id, name, countries FROM shipping_zones ORDER BY id');
ok(z0.length === 2 && z0[0].countries === '["US"]' && z0[1].countries === '["*"]', 'domestic country and the rest of the world', JSON.stringify(z0));
const zRate = (i, name, price, min = '', max = '', id = '', wmin = '', wmax = '') => ({ [`rate_id_${i}`]: id, [`rate_name_${i}`]: name, [`rate_price_${i}`]: price, [`rate_min_${i}`]: min, [`rate_max_${i}`]: max, [`rate_wmin_${i}`]: wmin, [`rate_wmax_${i}`]: wmax });
r = await admin.post('/admin/settings/shipping/new', { name: 'Europe', scope: 'list', countries: ['DE', 'PL', 'US'], ...zRate(0, 'Insured', '25'), ...zRate(1, '', '') });
ok(r.text.includes('United States is already in another zone'), 'a country is in one zone only');
r = await admin.post('/admin/settings/shipping/new', { name: 'Europe', scope: 'rest', ...zRate(0, 'Insured', '25') });
ok(r.text.includes('Another zone already covers the rest of the world'), 'one rest-of-the-world zone');
r = await admin.post('/admin/settings/shipping/new', { name: 'Europe', scope: 'list', countries: ['DE', 'PL'], ...zRate(0, 'Insured', 'abc') });
ok(r.text.includes('enter a price like 12.50'), 'rate prices are checked');
r = await admin.post('/admin/settings/shipping/new', { name: 'Europe', scope: 'list', countries: ['DE', 'PL', 'XX'], ...zRate(0, 'Insured', '25'), ...zRate(1, 'Free over 500', '0', '500'), ...zRate(2, 'Express', '45', '', '999.99'), ...zRate(3, 'Heavy over 500 g', '45', '', '', '', '500') });
const eu = one("SELECT * FROM shipping_zones WHERE name = 'Europe'");
const euRates = sql(`SELECT id, name, price_cents, min_subtotal_cents, max_subtotal_cents, min_weight_g, max_weight_g FROM shipping_rates WHERE zone_id = ${eu?.id} ORDER BY position`);
ok(r.loc === '/admin/settings/shipping' && eu.countries === '["DE","PL"]' && euRates.length === 4 && euRates[1].min_subtotal_cents === 50000 && euRates[2].max_subtotal_cents === 99999 && euRates[3].min_weight_g === 500, 'a zone is saved with its countries (unknown codes dropped) and rates, weight brackets included', JSON.stringify(euRates));
r = await admin.get(`/admin/settings/shipping/${eu.id}`);
ok(r.text.includes('value="Free over 500"') && r.text.includes('name="rate_wmin_3" value="500"'), 'a zone can be edited, weight bracket in its row');

const sPrev = (lines, country, shippingRate) => visitor.req('POST', '/api/cms/discounts/preview', { json: { lines, country, shippingRate }, origin: W }).then((x) => JSON.parse(x.text));
let sp = await sPrev([{ slug: GREEN, qty: 1 }], 'Germany');
ok(sp.shipping.rates.map((x) => x.name).join() === 'Insured,Express' && sp.shippingCents === 2500 && sp.grandTotalCents === gP + 2500, 'the checkout gets the zone’s rates, cheapest first, and a total with shipping', JSON.stringify(sp));
sp = await sPrev([{ slug: GREEN, qty: 1 }], 'Germany', euRates[2].id);
ok(sp.shipping.selected === euRates[2].id && sp.shippingCents === 4500, 'the buyer can pick another rate');
sp = await sPrev([{ slug: RED, qty: 3 }], 'DE');
ok(sp.shipping.rates[0].name === 'Free over 500' && sp.shippingCents === 0, 'a rate limited to bigger orders shows when the order qualifies');
sp = await sPrev([{ slug: GREEN, qty: 1 }], 'Japan');
ok(sp.shipping.rates[0].name === 'Standard international', 'other countries use the rest of the world');
// Weight brackets: give an active product a weight through the admin form.
await admin.post(`/admin/products/${WHITE}`, { ...prodForm(WHITE), weight: '310' });
sp = await sPrev([{ slug: WHITE, qty: 2 }], 'Germany');
ok(sp.shipping.rates.map((x) => x.name).join() === 'Insured,Express,Heavy over 500 g', 'a weighed cart (310 g × 2) gains the heavy rate', JSON.stringify(sp.shipping));
sp = await sPrev([{ slug: WHITE, qty: 1 }], 'Germany');
ok(!sp.shipping.rates.some((x) => x.name === 'Heavy over 500 g'), 'a light cart (310 g) does not see it');
sp = await sPrev([{ slug: GREEN, qty: 1 }], 'Germany');
ok(!sp.shipping.rates.some((x) => x.name === 'Heavy over 500 g'), 'an unweighed product counts as 0 g');
const heavy = (await sPrev([{ slug: WHITE, qty: 2 }], 'Germany')).shipping.rates.find((x) => x.name === 'Heavy over 500 g');
r = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 2 }], buyer: { ...shopOrder().buyer, email: 'heavy@example.com' }, shippingRate: heavy.id }));
const heavyOrder = order(JSON.parse(r.text).orderId);
ok(r.status === 201 && heavyOrder.shipping_rate === 'Heavy over 500 g' && heavyOrder.shipping_cents === 4500, 'the buyer can pick the heavy rate at checkout', JSON.stringify({ rate: heavyOrder.shipping_rate, cents: heavyOrder.shipping_cents }));
await admin.post('/admin/discounts/new?type=shipping', dForm({ code: 'SHIPFREE', combines_product: '1', combines_order: '1' }));
sp = await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: GREEN, qty: 1 }], country: 'Germany', code: 'SHIPFREE' }, origin: W }).then((x) => JSON.parse(x.text));
ok(sp.freeShipping && sp.shippingCents === 0 && sp.shipping.rates.every((x) => x.priceCents === 0), 'a free-shipping code makes the rates free');

r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: dEmail(20), shippingRate: euRates[2].id }));
const s1 = order(JSON.parse(r.text).orderId);
ok(r.status === 201 && s1.shipping_rate === 'Express' && s1.shipping_quote_cents === 4500 && s1.shipping_cents === 4500 && s1.status === 'awaiting_payment', 'the order keeps the rate the buyer picked and invoices it', r.text);
r = await admin.get(`/admin/orders/${s1.id}`);
ok(r.text.includes('Shipping (Express)') && r.text.includes('€45.00'), 'the invoice uses the rate the buyer picked');
r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: dEmail(21), shippingRate: euRates[1].id }));
ok(r.status === 400 && JSON.parse(r.text).field === 'shippingRate', 'a rate the order doesn’t qualify for is refused', r.text);
r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: { ...dEmail(22), country: 'Narnia' } }));
ok(r.status === 201 && order(JSON.parse(r.text).orderId).shipping_rate === 'Standard international', 'with no rate picked, the cheapest is used');

await admin.post(`/admin/settings/shipping/${z0[1].id}/delete`, {});
r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: { ...dEmail(23), country: 'Japan' } }));
ok(r.status === 400 && JSON.parse(r.text).field === 'buyer.country' && JSON.parse(r.text).message === 'We don’t ship to Japan yet.', 'without a rest-of-the-world zone, other countries can’t check out', r.text);
r = await visitor.get('/shop/checkout');
ok(r.text.includes('<select id="f-country"') && r.text.includes('data-code="PL"') && r.text.includes('data-code="US"') && !r.text.includes('data-code="JP"'), 'the checkout lists only the countries you ship to');
// Leave a rest-of-the-world zone for later sections.
await admin.post('/admin/settings/shipping/new', { name: 'Rest of the world', scope: 'rest', ...zRate(0, 'Standard international', '25') });
sql("DELETE FROM discounts WHERE code = 'SHIPFREE'");

console.log('Taxes');
r = await admin.get('/admin/settings');
ok(r.text.includes('Taxes and duties') && r.text.includes('VAT rates by country'), 'Settings lists Taxes and duties');
r = await admin.get('/admin/settings/taxes');
ok(r.status === 200 && r.text.includes('Prices include VAT') && r.text.includes('Add VAT at checkout') && r.text.includes('checked'), 'the Taxes page offers the three modes');
r = await admin.post('/admin/settings/taxes/mode', { mode: 'inclusive' });
r = await admin.get('/admin/settings/taxes');
ok(r.text.includes('No VAT rates yet'), 'the Taxes page starts with no rates');
await admin.post('/admin/settings/taxes/new', { country: 'DE', rate: '19' });
r = await admin.get('/admin/settings/taxes');
ok(r.text.includes('Germany') && r.text.includes('value="19"'), 'a 19% VAT rate for Germany is saved');
r = await admin.follow(await admin.post('/admin/settings/taxes/new', { country: 'DE', rate: '23' }));
ok(r.text.includes('already has a 19% rate'), 'adding a country twice says so instead of quietly "saving"');
r = await admin.get('/admin/settings/taxes');
ok((r.text.split('value="DE"').length - 1) === 1 && r.text.includes('value="19"'), 'the first row is the one that stays');
r = await admin.follow(await admin.post('/admin/settings/taxes', { country: 'DE', rate: '5,5', remove: '1' }));
ok(r.text.includes('removed'), 'the rate can be removed');
await admin.post('/admin/settings/taxes/new', { country: 'DE', rate: '19' });

// Inclusive mode: the preview shows the VAT its total contains.
const taxGp = priceOf(GREEN); // checkout prices from the catalog
const goodsVat = taxGp - Math.round((taxGp * 10000) / 11900);
const shipVat = 2500 - Math.round((2500 * 10000) / 11900); // Insured shipping, Europe zone
const eur = (c) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(c / 100);
pr = await sPrev([{ slug: GREEN, qty: 1 }], 'Germany');
ok(pr.tax && pr.tax.rate === '19%' && !pr.tax.added && pr.tax.vatCents === goodsVat + shipVat, 'the checkout preview shows the VAT its total includes', JSON.stringify(pr.tax));
ok(pr.grandTotalCents === taxGp + 2500, 'inclusive VAT changes no total', JSON.stringify(pr));
pr = await sPrev([{ slug: GREEN, qty: 1 }], 'United States');
ok(pr.tax === null, 'a country without a rate shows no VAT line');
// Checkout: the order keeps the rate, the VAT and the mode it was priced with.
r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'vat@example.com' }, shippingRate: euRates[0].id }));
const vatOrder = JSON.parse(r.text).orderId;
const vatReceipt = JSON.parse(r.text).receiptToken;
let vo = order(vatOrder);
ok(r.status === 201 && vo.vat_rate_bps === 1900 && vo.vat_mode === 'inclusive' && vo.vat_cents === goodsVat + shipVat, 'checkout stamps the rate, the VAT and the mode (goods + picked shipping)', JSON.stringify({ bps: vo.vat_rate_bps, mode: vo.vat_mode, vat: vo.vat_cents }));
r = await visitor.get(`/api/cms/orders/${vatOrder}/summary?t=${encodeURIComponent(vatReceipt)}`);
ok(JSON.parse(r.text).tax?.rate === '19%' && JSON.parse(r.text).tax?.added === false && JSON.parse(r.text).tax?.vatCents === goodsVat + shipVat, 'the order summary carries the VAT');
r = await new Browser().get(guestLinkFor(vatOrder));
ok(r.text.includes('VAT included (19%)') && r.text.includes(eur(goodsVat + shipVat)), 'the buyer’s order page shows the VAT inside the total');
// A staff invoice restamps it with the shipping actually invoiced (this order is priced by hand at €129.00).
const VATREQ = 'EXM-20261123-ca7e1701';
const synVat = 12900 - Math.round((12900 * 10000) / 11900);
siteCheckout(VATREQ, 'vatstaff@example.com', [[GREEN, 1, 12900]], 'Germany');
await admin.post(`/admin/orders/${VATREQ}/invoice`, { shipping: '3.00' });
const restamped = one(`SELECT vat_rate_bps b, vat_cents v FROM orders WHERE id = '${VATREQ}'`);
ok(restamped.b === 1900 && restamped.v === synVat + (300 - Math.round((300 * 10000) / 11900)), 'the invoice restamps the VAT with its own shipping', JSON.stringify(restamped));
r = await admin.get(`/admin/orders/print?doc=invoice&ids=${VATREQ}`);
ok(r.text.includes('VAT included (19%)') && r.text.includes('Net excl. VAT'), 'the printed invoice shows net and VAT lines');
// Staff-created orders are stamped from their lines.
r = await admin.post('/admin/orders/new', { [`qty_${GREEN}`]: '1', name: 'VAT DM', email: 'vatdm@example.com', country: 'Germany', next: 'request' });
const vatDm = (r.loc || '').split('/').pop();
ok(one(`SELECT vat_rate_bps b, vat_cents v FROM orders WHERE id = '${vatDm}'`).v === goodsVat, 'a staff order from a rated country carries the goods VAT');

// Exclusive mode: prices are pre-tax, the invoice adds the buyer's rate on top.
await admin.post('/admin/settings/taxes/mode', { mode: 'exclusive' });
const addedGoods = Math.round((taxGp * 1900) / 10000);
const addedShip = Math.round((2500 * 1900) / 10000);
pr = await sPrev([{ slug: GREEN, qty: 1 }], 'Germany');
ok(pr.tax && pr.tax.added && pr.tax.vatCents === addedGoods + addedShip && pr.grandTotalCents === taxGp + 2500 + addedGoods + addedShip, 'exclusive mode adds the VAT to the grand total at preview', JSON.stringify(pr.tax));
r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'vatx@example.com' }, shippingRate: euRates[0].id }));
const vatX = JSON.parse(r.text).orderId;
const xo = order(vatX);
ok(r.status === 201 && xo.vat_mode === 'exclusive' && xo.vat_cents === addedGoods + addedShip && one(`SELECT m.invoice_total_cents it FROM cms_order_meta m WHERE m.order_id = '${vatX}'`).it === taxGp + 2500 + addedGoods + addedShip, 'exclusive checkout invoices goods + shipping + added VAT', JSON.stringify(xo.vat_cents));
r = await new Browser().get(guestLinkFor(vatX));
ok(r.text.includes('VAT (19%)') && r.text.includes(eur(addedGoods + addedShip)), 'the buyer’s page shows the VAT as an added line');
r = await admin.get(`/admin/orders/print?doc=invoice&ids=${vatX}`);
ok(r.text.includes('VAT (19%), added at checkout'), 'the printed invoice shows the added VAT line');

// Off: not VAT registered — rates are kept but never used.
await admin.post('/admin/settings/taxes/mode', { mode: 'off' });
pr = await sPrev([{ slug: GREEN, qty: 1 }], 'Germany');
ok(pr.tax === null, 'with collection off, no VAT is previewed');
r = await checkout(shopOrder({ lines: [{ slug: GREEN, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'vatoff@example.com' }, shippingRate: euRates[0].id }));
const offOrder = JSON.parse(r.text).orderId;
ok(order(offOrder).vat_rate_bps === 0, 'with collection off, a checkout carries no VAT');
await admin.post('/admin/settings/taxes/mode', { mode: 'inclusive' });
ok(order(vatOrder).vat_rate_bps === 1900, 'switching modes never rewrites orders already priced');

console.log('Analytics');
const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' };
const MUA = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' };
const beacon = (json, headers = UA, origin = W) => visitor.req('POST', '/api/cms/v', { json, origin, headers });
sql('DELETE FROM analytics_hits');
r = await beacon({ k: 'view', p: '/shop?token=secret', r: 'https://news.example/post/1', u: 'Twitter' });
let hits = sql('SELECT * FROM analytics_hits');
ok(r.status === 204 && hits.length === 1 && hits[0].path === '/shop' && hits[0].referrer === 'news.example' && hits[0].source === 'twitter' && /^[0-9a-f]{16}$/.test(hits[0].visitor) && hits[0].device === 'desktop', 'a page view is counted (no query string, referrer host only)', JSON.stringify(hits));
ok(!JSON.stringify(sql('SELECT * FROM analytics_hits')).includes('127.0.0.1') && !JSON.stringify(sql('SELECT * FROM analytics_salts')).includes('127.0.0.1'), 'no IP address is stored');
await beacon({ k: 'view', p: '/' }, UA, 'https://evil.example');
await beacon({ k: 'view', p: '/' }, { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' });
await beacon({ k: 'view', p: '/admin/orders' });
ok((await beacon('not json')).status === 204 && sql('SELECT COUNT(*) n FROM analytics_hits')[0].n === 1, 'cross-site beacons, bots, admin paths and junk are dropped (still 204)');
await beacon({ k: 'view', p: `/shop/${GREEN}`, s: GREEN });
await beacon({ k: 'cart', p: `/shop/${GREEN}`, s: GREEN });
await beacon({ k: 'checkout', p: '/shop/checkout' });
await beacon({ k: 'view', p: `/shop/${GREEN}`, s: GREEN }, MUA);
hits = sql('SELECT DISTINCT visitor FROM analytics_hits');
ok(hits.length === 2, 'a visitor is one hash per day (two browsers, two visitors)');
r = await admin.get('/admin/analytics?range=7d');
ok(r.status === 200 && r.text.includes('Visitors') && r.text.includes('news.example') && r.text.includes('twitter') && r.text.includes('Reached checkout') && r.text.includes('Mobile'), 'the dashboard shows visitors, referrers, campaigns, funnel and devices');
ok(/Added to cart<\/span><div class="funnel-bar"><div style="width:50.0%"><\/div><\/div><b class="num">1<\/b>/.test(r.text), 'the funnel counts visitors per step', r.text.match(/Added to cart[\s\S]{0,160}/)?.[0]);
ok(r.text.includes('Sales') && r.text.includes('role="img"'), 'with visitor and sales charts');
for (const x of ['today', '30d', '90d', '12m']) ok((await admin.get(`/admin/analytics?range=${x}`)).status === 200, `range ${x} renders`);
ok((await visitor.get('/admin/analytics')).status !== 200, 'analytics needs a staff login');
ok((await visitor.get('/')).text.includes('/js/shop.js'), 'the storefront loads the beacon script');

const money2 = (c) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(c / 100);
console.log('Order tools');
sql(`UPDATE stock SET qty = 40 WHERE slug IN ('${WHITE}', '${GREEN}', '${RED}')`);
// A staff order request stays reserved (checkout now opens the BTCPay invoice itself).
r = await admin.post('/admin/orders/new', {
  [`qty_${GREEN}`]: '2', name: 'Shop Buyer', email: 'tools40@example.com', country: 'Germany',
  address: '1 Hauptstrasse', city: 'Berlin', postal: '10115', phone: '+49 30 1', next: 'request',
});
const ot = (r.loc || '').split('/').pop();
r = await admin.get(`/admin/orders/${ot}`);
ok(r.text.includes(`href="/admin/orders/${ot}/edit"`) && r.text.includes('Packing slip'), 'an order request has Edit and print buttons');
r = await admin.get(`/admin/orders/${ot}/edit`);
ok(r.status === 200 && r.text.includes(`name="qty_${GREEN}"`) && r.text.includes('Add a product'), 'the edit page lists the lines and products to add');
r = await admin.post(`/admin/orders/${ot}/edit`, { [`qty_${GREEN}`]: '1', add_key: WHITE, add_qty: '2' });
let ol = sql(`SELECT slug, quantity FROM order_lines WHERE order_id = '${ot}' ORDER BY slug`);
let os = order(ot);
ok(r.loc === `/admin/orders/${ot}` && ol.length === 2 && os.total_cents === gP + 2 * wP && one(`SELECT qty FROM stock WHERE slug = '${GREEN}'`).qty === 39 && one(`SELECT qty FROM stock WHERE slug = '${WHITE}'`).qty === 38, 'editing moves stock and recomputes the total', JSON.stringify({ ol, total: os.total_cents }));
ok((await admin.get(`/admin/orders/${ot}`)).text.includes('Order edited by'), 'the edit is on the timeline');
r = await admin.post(`/admin/orders/${ot}/edit`, { [`qty_${GREEN}`]: '1', [`qty_${WHITE}`]: '90' });
ok(r.loc === `/admin/orders/${ot}/edit` && order(ot).total_cents === gP + 2 * wP, 'more than the stock is refused and nothing changes');
ok((await admin.post(`/admin/orders/${ot}/edit`, { [`qty_${GREEN}`]: '0', [`qty_${WHITE}`]: '0' })).loc === `/admin/orders/${ot}/edit`, 'an order keeps at least one line');

r = await admin.get(`/admin/orders/print?doc=slip&ids=${ot}`);
ok(r.status === 200 && r.text.includes('Packing slip') && r.text.includes('Shop Buyer') && r.text.includes('Hauptstrasse') && !r.text.includes(money2(wP)), 'the packing slip shows the address and pieces, no prices');
r = await admin.get(`/admin/orders/print?doc=invoice&ids=${ot}`);
ok(r.status === 200 && r.text.includes('Invoice') && r.text.includes('Subtotal') && r.text.includes(money2(wP)), 'the invoice document shows prices and totals');
ok((await visitor.get(`/admin/orders/print?doc=slip&ids=${ot}`)).status !== 200, 'printing needs a staff login');
ok(one("SELECT COUNT(*) AS n FROM cms_pii_access WHERE action LIKE 'Printed%'")?.n >= 2, 'printing customer details is logged');

await admin.post(`/admin/orders/${ot}/mark-paid`, {});
ok(order(ot).status === 'paid' && (await admin.get(`/admin/orders/${ot}/edit`)).loc === `/admin/orders/${ot}`, 'a paid order can no longer be edited');
r = await admin.get(`/admin/orders/${ot}/return`);
ok(r.status === 200 && r.text.includes(`name="ret_${WHITE}"`), 'a paid order can record a return');
r = await admin.post(`/admin/orders/${ot}/return`, { [`ret_${WHITE}`]: '1', [`ret_${GREEN}`]: '0', reason: 'damaged', refund: (wP / 100).toFixed(2), note: 'dented corner', restock: '1' });
const ret = one(`SELECT * FROM order_returns WHERE order_id = '${ot}'`);
ok(r.loc === `/admin/orders/${ot}` && ret?.reason === 'damaged' && ret.refund_cents === wP && ret.restocked === 1 && one(`SELECT qty FROM stock WHERE slug = '${WHITE}'`).qty === 39, 'the return is recorded and restocked', JSON.stringify(ret));
r = await admin.get(`/admin/orders/${ot}`);
ok(r.text.includes('Arrived damaged') && r.text.includes('Restocked') && r.text.includes('Return recorded'), 'returns show on the order page and timeline');
await admin.post(`/admin/orders/${ot}/return`, { [`ret_${WHITE}`]: '2', reason: 'other', refund: '0' });
ok(sql(`SELECT id FROM order_returns WHERE order_id = '${ot}'`).length === 1, 'returning more than was left is refused');
ok((await admin.post(`/admin/orders/${ot}/return`, { [`ret_${WHITE}`]: '1', reason: 'other', refund: '99999' })).loc === `/admin/orders/${ot}/return`, 'a refund above the order total is refused');

// Order tags: per order, in the list, filtered and in bulk.
{
  const tid = ot;
  await admin.post(`/admin/orders/${tid}/tags`, { tags: 'Gift, call back, gift' });
  ok(JSON.stringify(sql(`SELECT tag FROM order_tags WHERE order_id = '${tid}' ORDER BY tag`).map((x) => x.tag)) === '["call back","gift"]', 'tags: added, lowercased and de-duplicated');
  let pg = await admin.get(`/admin/orders/${tid}`);
  ok(pg.text.includes('aria-label="Remove tag gift"') && pg.text.includes('Add tags'), 'tags: the order page lists them with remove buttons');
  let lst = await admin.get('/admin/orders?tag=gift');
  ok(lst.text.includes(tid) && lst.text.includes('class="chip"') && lst.text.includes('name="tag"'), 'tags: the list shows chips and filters by tag');
  lst = await admin.get('/admin/orders?tag=no-such-tag');
  ok(!lst.text.includes(`href="/admin/orders/${tid}"`), 'tags: filtering by another tag hides the order');
  await admin.post('/admin/orders/bulk', { ids: [tid], action: 'tag_add', tag: 'vip', back: '/admin/orders' });
  ok(sql(`SELECT tag FROM order_tags WHERE order_id = '${tid}' AND tag = 'vip'`).length === 1, 'tags: bulk add');
  await admin.post('/admin/orders/bulk', { ids: [tid], action: 'tag_remove', tag: 'vip', back: '/admin/orders' });
  ok(sql(`SELECT tag FROM order_tags WHERE order_id = '${tid}' AND tag = 'vip'`).length === 0, 'tags: bulk remove');
  await admin.post(`/admin/orders/${tid}/tags/remove`, { tag: 'gift' });
  ok(sql(`SELECT tag FROM order_tags WHERE order_id = '${tid}' AND tag = 'gift'`).length === 0, 'tags: remove one');
  await admin.post(`/admin/orders/${tid}/tags`, { tags: Array.from({ length: 10 }, (_, i) => `a${i}`).join(',') });
  await admin.post(`/admin/orders/${tid}/tags`, { tags: Array.from({ length: 10 }, (_, i) => `b${i}`).join(',') });
  await admin.post(`/admin/orders/${tid}/tags`, { tags: 'over-the-limit' });
  ok(sql(`SELECT tag FROM order_tags WHERE order_id = '${tid}'`).length === 20, 'tags: an order holds at most 20');
  sql(`DELETE FROM order_tags WHERE order_id = '${tid}'`);
  ok((await visitor.post(`/admin/orders/${tid}/tags`, { tags: 'x' })).status !== 200, 'tags: needs a staff login');
}

// Email templates: reword the order emails.
{
  let pg = await admin.get('/admin/settings/emails');
  ok(pg.status === 200 && pg.text.includes('Payment confirmed') && pg.text.includes('name="paid_subject"') && pg.text.includes('Default'), 'email templates: the page lists the order emails');
  ok((await admin.get('/admin/settings')).text.includes('Email templates'), 'email templates: linked from Settings');
  await admin.post('/admin/settings/emails', { paid_subject: 'Got it {order}', paid_body: 'Thank you {nope}' });
  ok(!one("SELECT value FROM cms_settings WHERE key = 'email_templates'")?.value, 'email templates: an unknown placeholder is refused and nothing is saved');
  await admin.post('/admin/settings/emails', { paid_subject: 'Got it {order}', paid_body: 'Thank you, we have it.' });
  const saved = JSON.parse(one("SELECT value FROM cms_settings WHERE key = 'email_templates'")?.value || '{}');
  ok(saved.paid?.subject === 'Got it {order}' && !saved.refund, 'email templates: a saved template is stored, untouched ones stay default');
  pg = await admin.get('/admin/settings/emails');
  ok(pg.text.includes('Customised') && pg.text.includes('Got it BP-1234'), 'email templates: shows Customised and a preview');
  await admin.post('/admin/settings/emails', {});
  ok(!one("SELECT value FROM cms_settings WHERE key = 'email_templates'")?.value, 'email templates: emptying every box restores the defaults');
}

// Refunds from the admin: BTCPay pull payment, owner only.
{
  sql(`UPDATE cms_order_meta SET btcpay_invoice_id = 'REFUND-INV' WHERE order_id = '${ot}'`);
  let pg = await admin.get(`/admin/orders/${ot}`);
  ok(pg.text.includes('Refund through BTCPay') && pg.text.includes('left to refund'), 'refunds: the owner sees the Refunds card on a paid BTCPay order');
  r = await admin.post(`/admin/orders/${ot}/refund`, { amount: '0.00' });
  ok(sql(`SELECT id FROM order_refunds WHERE order_id = '${ot}'`).length === 0, 'refunds: a zero amount is refused');
  r = await admin.post(`/admin/orders/${ot}/refund`, { amount: '999999.00' });
  ok(sql(`SELECT id FROM order_refunds WHERE order_id = '${ot}'`).length === 0, 'refunds: more than is left is refused');
  r = await admin.post(`/admin/orders/${ot}/refund`, { amount: '1.50', note: 'goodwill' });
  const rf = sql(`SELECT * FROM order_refunds WHERE order_id = '${ot}'`);
  ok(rf.length === 1 && rf[0].amount_cents === 150 && rf[0].view_link.includes('/pull-payments/PP') && rf[0].note === 'goodwill', 'refunds: a refund is created in BTCPay and recorded', JSON.stringify(rf));
  // Only this order's refunds: earlier sections (digital products) refund other invoices on the same mock.
  const sent = (await (await fetch(`${M}/_refunds`)).json()).filter((x) => x.invoice === 'REFUND-INV');
  ok(sent.length === 1 && sent[0].customAmount === '1.50', 'refunds: BTCPay got the invoice id and exact amount', JSON.stringify(sent));
  pg = await admin.get(`/admin/orders/${ot}`);
  ok(pg.text.includes('Claim link') && pg.text.includes('goodwill'), 'refunds: the order page lists it with the claim link');
  ok(sql(`SELECT id FROM cms_order_events WHERE order_id = '${ot}' AND kind = 'refund'`).length === 1, 'refunds: the timeline records it');
  // Payment issues: an overpaid order shows in Orders → Payment issues, and refunding asks BTCPay for only the extra.
  sql(`UPDATE cms_order_meta SET issue = 'overpaid', issue_invoice = 'REFUND-INV', issue_at = ${Date.now()}, issue_resolved_at = NULL, issue_resolution = '' WHERE order_id = '${ot}'`);
  pg = await admin.get('/admin/orders/issues');
  ok(pg.status === 200 && pg.text.includes(ot) && pg.text.includes('Overpaid'), 'payment issues: the open list shows the order and its reason');
  ok((await admin.get('/admin')).text.includes('payment issues to resolve'), 'payment issues: Home shows a task chip');
  pg = await admin.get(`/admin/orders/issues/${ot}`);
  ok(pg.text.includes('Refund the overpaid amount') && pg.text.includes('Mark as resolved') && !pg.text.includes('Accept and mark paid'), 'payment issues: an overpaid order offers a refund of the extra and resolving, not accepting');
  await admin.post(`/admin/orders/issues/${ot}/resolve`, { note: '' });
  ok(!one(`SELECT issue_resolved_at FROM cms_order_meta WHERE order_id = '${ot}'`)?.issue_resolved_at, 'payment issues: resolving without a note is refused');
  const before = (await (await fetch(`${M}/_refunds`)).json()).length;
  await admin.post(`/admin/orders/issues/${ot}/refund`, { note: 'extra back' });
  const after = await (await fetch(`${M}/_refunds`)).json();
  ok(after.length === before + 1 && after.at(-1).refundVariant === 'OverpaidAmount' && after.at(-1).invoice === 'REFUND-INV' && after.at(-1).customAmount === undefined, 'payment issues: BTCPay is asked for only the overpaid amount', JSON.stringify(after.at(-1)));
  const meta = one(`SELECT issue_resolved_at, issue_payout_link, issue_resolution FROM cms_order_meta WHERE order_id = '${ot}'`);
  ok(meta.issue_resolved_at && meta.issue_payout_link.includes('/pull-payments/PP') && meta.issue_resolution.includes('overpaid amount'), 'payment issues: the refund resolves the issue and keeps the claim link', JSON.stringify(meta));
  await admin.post(`/admin/orders/issues/${ot}/refund`, {});
  ok((await (await fetch(`${M}/_refunds`)).json()).length === before + 1, 'payment issues: a second press makes no second refund');
  pg = await admin.get('/admin/orders/issues?status=resolved');
  ok(pg.text.includes(ot) && !(await admin.get('/admin/orders/issues')).text.includes(`>${ot}<`), 'payment issues: it moves to Resolved');
  ok((await visitor.post(`/admin/orders/${ot}/refund`, { amount: '1.00' })).status !== 200, 'refunds: needs a staff login');
}

// Partial fulfilment: ship the order in two parcels.
{
  const order2 = [GREEN, WHITE].sort(); const gi = order2.indexOf(GREEN), wi = order2.indexOf(WHITE);
  let pg = await admin.get(`/admin/orders/${ot}`);
  ok(pg.text.includes('Items in this parcel') && pg.text.includes('name="qty_0"') && pg.text.includes('left to ship'), 'partial: a multi-item order lets you pick the items in a parcel');
  const refused = await admin.post(`/admin/orders/${ot}/ship`, { carrier: 'usps', tracking: 'TOOMANY', [`qty_${gi}`]: '1', [`qty_${wi}`]: '9' });
  ok(sql(`SELECT id FROM order_shipments WHERE order_id = '${ot}'`).length === 0 && order(ot).status === 'paid', 'partial: more than what is left is refused', String(refused.status));
  await admin.post(`/admin/orders/${ot}/ship`, { carrier: 'usps', tracking: 'NOTHING', [`qty_${gi}`]: '0', [`qty_${wi}`]: '0' });
  ok(sql(`SELECT id FROM order_shipments WHERE order_id = '${ot}'`).length === 0, 'partial: an empty parcel is refused');
  await admin.post(`/admin/orders/${ot}/ship`, { carrier: 'usps', tracking: 'PART1', notify: '1', [`qty_${gi}`]: '1', [`qty_${wi}`]: '0' });
  ok(order(ot).status === 'paid' && sql(`SELECT id FROM order_shipments WHERE order_id = '${ot}'`).length === 1, 'partial: a first parcel keeps the order paid and to ship');
  pg = await admin.get(`/admin/orders/${ot}`);
  ok(pg.text.includes('Shipments') && pg.text.includes('PART1') && pg.text.includes('Ship the rest') && pg.text.includes('Part shipped'), 'partial: the page lists the parcel and offers to ship the rest');
  ok(!pg.text.includes(`name="qty_${gi}"`) && pg.text.includes(`name="qty_${wi}"`), 'partial: a line that is fully shipped drops out of the next parcel');
  const lst = await admin.get(`/admin/orders?q=${ot}`);
  ok(lst.text.includes('Partly shipped') && !/badge[^>]*>Unfulfilled/.test(lst.text), 'partial: the order list says Partly shipped, not Unfulfilled', lst.text.slice(0, 0));
  await admin.post(`/admin/orders/${ot}/ship`, { carrier: 'usps', tracking: 'PART2' });
  ok(order(ot).status === 'shipped' && order(ot).tracking_number === 'PART2' && sql(`SELECT id FROM order_shipments WHERE order_id = '${ot}'`).length === 2, 'partial: the last parcel completes the order (the rest ships when no quantities are given)');
  ok(one(`SELECT SUM(quantity) AS n FROM order_shipment_items i JOIN order_shipments s ON s.id = i.shipment_id WHERE s.order_id = '${ot}'`).n === 3, 'partial: the parcels add up to everything that was ordered');
  { const bp = await new Browser().get(guestLinkFor(ot)); ok(bp.text.includes('Shipments (2)') && bp.text.includes('PART1') && bp.text.includes('PART2'), 'partial: the buyer sees the tracking of every parcel'); }
  await admin.post(`/admin/orders/${ot}/unship`, {});
  ok(order(ot).status === 'paid' && sql(`SELECT id FROM order_shipments WHERE order_id = '${ot}'`).length === 0, 'partial: removing shipments puts the order back to unfulfilled');
}

r = await checkout(shopOrder({ lines: [{ slug: RED, qty: 1 }], buyer: dEmail(41) }));
const b1 = JSON.parse(r.text).orderId;
r = await checkout(shopOrder({ lines: [{ slug: RED, qty: 1 }], buyer: dEmail(42) }));
const b2 = JSON.parse(r.text).orderId;
r = await admin.get('/admin/orders?tab=unpaid');
ok(r.text.includes('id="bulk-form"') && r.text.includes(`value="${b1}" form="bulk-form"`), 'the order list has selection checkboxes and bulk actions');
r = await admin.post('/admin/orders/bulk', { ids: [b1, b2], action: 'slips' });
ok(r.loc === `/admin/orders/print?doc=slip&ids=${b1},${b2}`, 'bulk: print packing slips');
r = await admin.get(r.loc);
ok((r.text.match(/class="doc"/g) || []).length === 2, 'one page per order');
strictCsp(r, 'print'); cspCheck('print page');
r = await admin.post('/admin/orders/bulk', { ids: [b1], action: 'export' });
r = await admin.get(r.loc);
ok(r.text.split('\n').length === 2 && r.text.includes(b1), 'bulk: export only the selected orders');
const redBefore = one(`SELECT qty FROM stock WHERE slug = '${RED}'`).qty;
r = await admin.post('/admin/orders/bulk', { ids: [b1, b2, ot], action: 'cancel', back: '/admin/orders?tab=requests' });
ok(r.loc === '/admin/orders?tab=requests' && order(b1).status === 'cancelled' && order(b2).status === 'cancelled' && order(ot).status === 'paid' && one(`SELECT qty FROM stock WHERE slug = '${RED}'`).qty === redBefore + 2, 'bulk: cancel unpaid orders (paid ones are skipped), stock restored');
ok((await admin.post('/admin/orders/bulk', { ids: ['../../etc'], action: 'cancel', back: 'https://evil.example' })).loc === '/admin/orders', 'bulk ignores bad ids and outside redirects');

console.log('Theme editor');
r = await visitor.get('/');
ok(r.text.includes('id="theme-css"') && r.text.includes('class="t-header') && r.text.includes('scheme-scheme-1') && !r.text.includes('data-t-section="'), 'the storefront renders from the default theme, without editor markup');
ok((await fetch(`${W}/fonts/inter/latin.woff2`)).headers.get('content-type')?.includes('font/woff2'), 'library fonts are served from the shop itself');
r = await admin.get('/admin/theme');
ok(r.status === 200 && r.text.includes('Customize') && r.text.includes('Using the default theme'), 'Online store → Themes');
r = await admin.get('/admin/theme/editor');
const ed = JSON.parse(r.text.match(/<script type="application\/json" id="editor-data">([\s\S]*?)<\/script>/)[1]);
ok(r.status === 200 && ed.schema.sections['image-banner'] && ed.theme.groups.home.length === 3 && ed.owner === true, 'the editor gets the draft theme and the schemas');
ok((await visitor.get('/admin/theme/editor')).loc === '/admin/login' && (await visitor.req('POST', '/admin/theme/draft', { json: ed.theme })).loc === '/admin/login', 'the editor needs a staff session');
r = await admin.get('/admin/theme/frame?page=home');
ok(r.status === 200 && /frame-ancestors 'self'/.test(r.headers.get('content-security-policy')) && r.headers.get('x-frame-options') === 'SAMEORIGIN' && r.text.includes('data-t-section="hero"') && r.text.includes('/js/theme-inspector.js'), 'the preview can be framed by the admin only, with editor markup');
ok(/frame-ancestors 'none'/.test((await visitor.get('/')).headers.get('content-security-policy')), 'the live store still refuses framing');
ok((await visitor.get('/', { headers: { 'x-theme-preview': '1' } })).text.includes('data-t-section="') === false, 'no header switches the live site into preview');
const t1 = structuredClone(ed.theme);
t1.groups.home[0].blocks[1].settings.text = '<img src=x onerror=alert(1)> Fresh drop';
t1.groups.header[1].settings.menu.push({ label: 'Evil', url: 'javascript:alert(1)' }, { label: 'Blog', url: '/blog' });
t1.groups.home.push({ id: 'faq', type: 'collapsible-content', settings: { heading: 'FAQ' }, blocks: [{ id: 'q1', type: 'row', settings: { question: 'Lightning?', answer: 'On-chain only.' } }] });
t1.settings.custom_css = 'body{outline:1px solid red}</style><script>alert(1)</script>';
t1.settings.page_scheme = 'scheme-4';
r = await admin.req('POST', '/admin/theme/frame?page=home', { json: t1 });
ok(r.text.includes('&lt;img src=x onerror=alert(1)&gt; Fresh drop') && !r.text.includes('<img src=x') && !r.text.includes('javascript:') && r.text.includes('href="/blog"') && !r.text.includes('</style><script>alert(1)'), 'the preview renders unsaved changes, escaped and filtered');
ok(!(await visitor.get('/')).text.includes('Fresh drop'), '…without touching the live store');
r = await admin.req('POST', '/admin/theme/draft', { json: t1 });
let saved = JSON.parse(r.text).theme;
ok(r.status === 200 && saved.settings.custom_css === 'body{outline:1px solid red}/style>script>alert(1)/script>' && saved.groups.header[1].settings.menu.every((l) => !l.url.startsWith('javascript')), 'the owner saves the draft; values are normalized');
ok(!(await visitor.get('/')).text.includes('Fresh drop') && (await admin.get('/admin/theme')).text.includes('Unpublished changes'), 'a saved draft is not live yet');
r = await admin.post('/admin/theme/publish', {});
r = await visitor.get('/');
ok(r.text.includes('Fresh drop') && r.text.includes('Lightning?') && r.text.includes('class="shop scheme-scheme-4"') && r.text.includes('body{outline:1px solid red}'), 'publishing makes it live');
ok(one('SELECT COUNT(*) n FROM theme_history').n === 1 && !one("SELECT slot FROM theme WHERE slot = 'draft'"), 'publish records the version and clears the draft');
// Staff can edit the theme but not its custom CSS.
await admin.post('/admin/settings/staff/add', { email: 'staff@example.com', password: 'staff password 123', name: 'Sam', perm: ['theme'] });
const staff = new Browser();
await staff.post('/admin/login', { email: 'staff@example.com', password: 'staff password 123' });
// A new staff member must choose their own password before anything else opens.
{
  ok(one("SELECT must_change_password m FROM cms_admins WHERE email = 'staff@example.com'").m === 1, 'a staff member added by the owner starts with a temporary password');
  const blocked = await staff.get('/admin/theme/editor');
  ok(blocked.status === 303 && blocked.loc === '/admin/settings/staff', 'until they change it, other admin pages send them to the password page');
  ok((await staff.req('POST', '/admin/theme/draft', { json: {} })).status === 303, '…including writes');
  const pg = await staff.get('/admin/settings/staff');
  ok(pg.status === 200 && pg.text.includes('Choose your own password'), 'the password page opens and says why');
  r = await staff.post('/admin/settings/staff/password', { current: 'staff password 123', password: 'short' });
  ok(one("SELECT must_change_password m FROM cms_admins WHERE email = 'staff@example.com'").m === 1, 'a too-short new password does not clear it');
  r = await staff.post('/admin/settings/staff/password', { current: 'staff password 123', password: 'my own new password 9' });
  ok(r.status === 303, 'the change-password form works (it used to 404: the staff-id route took "password" for an id)');
  ok(one("SELECT must_change_password m FROM cms_admins WHERE email = 'staff@example.com'").m === 0, 'choosing their own password clears it');
  ok((await staff.get('/admin/theme/editor')).status === 200, 'and the admin opens');
  ok((await new Browser().post('/admin/login', { email: 'staff@example.com', password: 'staff password 123' })).loc === '/admin/login', 'the temporary password no longer works');
}
const t2 = structuredClone(saved);
t2.settings.custom_css = 'body{display:none}';
t2.groups.home[0].blocks[1].settings.text = 'Staff edit';
r = await staff.req('POST', '/admin/theme/draft', { json: t2 });
saved = JSON.parse(r.text).theme;
ok(r.status === 200 && saved.groups.home[0].blocks[1].settings.text === 'Staff edit' && saved.settings.custom_css.startsWith('body{outline'), 'staff can save the draft, but custom CSS stays the owner\'s');
ok(JSON.parse((await staff.get('/admin/theme/editor')).text.match(/id="editor-data">([\s\S]*?)<\/script>/)[1]).owner === false, 'the editor tells staff the CSS field is locked');
await admin.post('/admin/theme/publish', {});
const hist = JSON.parse((await admin.get('/admin/theme/history')).text).history;
r = await admin.req('POST', `/admin/theme/restore/${hist[1].id}`, { headers: { accept: 'application/json' } });
ok(r.status === 200 && JSON.parse(r.text).theme.groups.home[0].blocks[1].settings.text.includes('Fresh drop') && (await visitor.get('/')).text.includes('Staff edit'), 'an older version restores into the draft; the live store keeps the current one');
await admin.post('/admin/theme/discard', {});
ok(!one("SELECT slot FROM theme WHERE slot = 'draft'"), 'the draft can be discarded');
// Uploads: raster images and WOFF2 fonts only.
fd = new FormData(); fd.append('kind', 'image'); fd.append('file', new Blob([png], { type: 'image/png' }), 'hero.png');
r = await admin.multipart('/admin/theme/assets', fd);
const heroRef = JSON.parse(r.text).ref;
ok(r.status === 200 && /^media:theme\/[a-f0-9]{16}\.png$/.test(heroRef) && JSON.parse((await admin.get('/admin/theme/assets')).text).images.includes(heroRef), 'theme images upload to R2 and are listed');
fd = new FormData(); fd.append('kind', 'image'); fd.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/png' }), 'x.png');
ok((await admin.multipart('/admin/theme/assets', fd)).status === 400, 'an SVG is refused');
const woff2 = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(60)]);
fd = new FormData(); fd.append('kind', 'font'); fd.append('file', new Blob([woff2]), 'Brand Sans.woff2');
r = await admin.multipart('/admin/theme/assets', fd);
const font = JSON.parse(r.text).font;
ok(r.status === 200 && /^custom-[a-f0-9]{16}$/.test(font.id) && font.name === 'Brand Sans' && (await fetch(`${W}/media/${font.ref.slice(6)}`)).headers.get('content-type') === 'font/woff2', 'WOFF2 fonts upload and are served as fonts');
fd = new FormData(); fd.append('kind', 'font'); fd.append('file', new Blob(['not a font, really not']), 'x.woff2');
ok((await admin.multipart('/admin/theme/assets', fd)).status === 400, 'a file that isn\'t WOFF2 is refused');
const t3 = structuredClone(saved);
t3.fonts = [font]; t3.settings.heading_font = font.id; t3.settings.logo = heroRef;
await admin.req('POST', '/admin/theme/draft', { json: t3 });
await admin.post('/admin/theme/publish', {});
r = await visitor.get('/');
ok(r.text.includes(`src:url(/media/${font.ref.slice(6)})`) && r.text.includes(`<img src="/media/${heroRef.slice(6)}"`), 'an uploaded font and logo are used on the live store');
ok((await visitor.get('/shop/silver-bar-1oz')).text.includes('class="t-footer'), 'every storefront page uses the theme header and footer');
// Templates: the product, product grid and page layouts are sections too.
const t4 = structuredClone(t3);
t4.groups.product[0].settings = { gallery_position: 'right', show_breadcrumb: false, show_description: true, show_specs: true };
t4.groups.product.push({ id: 'pr1', type: 'rich-text', settings: {}, blocks: [{ id: 'pr1b', type: 'heading', settings: { text: 'About this piece', size: 'medium' } }] },
  { id: 'pr2', type: 'featured-products', settings: { heading: 'More to collect', count: 2 } });
t4.groups.collection[0].settings = { columns: '3', show_description: true, show_image: true, show_filters: true };
t4.groups.page[0].settings = { width: 'wide', alignment: 'left', show_title: true };
t4.pageTemplates = [{ id: 'landing', name: 'Landing' }];
t4.groups['page-landing'] = [{ id: 'lm', type: 'page-content', settings: { alignment: 'center', show_title: false } },
  { id: 'lr', type: 'rich-text', settings: {}, blocks: [{ id: 'lb', type: 'heading', settings: { text: 'Join the drop', size: 'large' } }] }];
r = await admin.req('POST', '/admin/theme/draft', { json: t4 });
ok(r.status === 200 && JSON.parse(r.text).theme.groups['page-landing'].length === 2, 'the draft keeps a custom page template');
await admin.post('/admin/theme/publish', {});
r = await visitor.get('/shop/silver-bar-1oz');
ok(r.status === 200 && r.text.includes('product-grid gallery-right') && !r.text.includes('class="crumbs"') && r.text.includes('About this piece') && r.text.includes('More to collect') && r.text.includes('class="t-main"') && r.text.includes('data-add-to-cart'), 'the product page follows its template: layout settings, extra sections, buying still works');
ok((r.text.match(/<h1[ >]/g) ?? []).length === 1, 'the product page has exactly one h1');
ok(r.text.indexOf('class="t-mainsec"') < r.text.indexOf('About this piece') && r.text.indexOf('About this piece') < r.text.indexOf('More to collect'), 'sections sit after the product, in order');
r = await visitor.get('/shop');
ok(r.status === 200 && r.text.includes('p-grid cols-3') && r.text.includes('class="t-main"'), 'the product grid follows its columns setting');
r = await visitor.get('/pages/about-us');
ok(r.status === 200 && r.text.includes('content-page wide') && !r.text.includes('Join the drop'), 'a page without a template uses the default page template');
r = await admin.post('/admin/pages/about-us', { title: 'About us', status: 'published', body: 'We mint silver.', seo_title: '', seo_description: '', template: 'landing' });
ok(one("SELECT template FROM pages WHERE handle = 'about-us'").template === 'landing', 'a page picks a custom template');
r = await visitor.get('/pages/about-us');
ok(r.status === 200 && r.text.includes('Join the drop') && r.text.includes('al-center') && r.text.includes('We mint silver.') && !r.text.includes('content-page wide'), 'the page renders with its custom template');
ok(/<h1 class="sr-only">About us<\/h1>/.test(r.text), 'a hidden page title stays in the page for screen readers');

console.log('Contact form');
{
  const shopper = new Browser();
  const hi = { name: 'Sam Shopper', email: 'sam@example.com', message: 'Do you ship to <Ireland>?\nThanks' };
  ok((await shopper.post('/contact', hi)).status === 404, 'without a contact form section there is nothing to post to');
  t4.groups['page-landing'].push({ id: 'cf', type: 'contact-form', settings: {} });
  await admin.req('POST', '/admin/theme/draft', { json: t4 });
  await admin.post('/admin/theme/publish', {});
  r = await shopper.get('/pages/about-us');
  ok(r.status === 200 && r.text.includes('action="/contact"') && r.text.includes('name="message"') && r.text.includes('Contact us'), 'a page template with the section shows the form');
  const mails = () => [...fs.readFileSync(LOG, 'utf8').matchAll(/subject="[^"]*new message from the contact form"/g)].length;
  r = await shopper.post('/contact', { ...hi, website: 'http://spam.example' });
  ok(r.status === 303 && mails() === 0, 'a filled honeypot looks sent and sends nothing');
  r = await shopper.post('/contact', { ...hi, email: 'not-an-address' });
  ok(r.status === 400 && r.text.includes('Enter the email address') && r.text.includes('Do you ship to &lt;Ireland&gt;?') && r.text.includes('value="Sam Shopper"') && mails() === 0, 'a bad address keeps what was typed, escaped, and sends nothing');
  r = await shopper.post('/contact', { ...hi, message: '   ' });
  ok(r.status === 400 && r.text.includes('Write a message first') && mails() === 0, 'an empty message is refused');
  r = await shopper.post('/contact', hi, { headers: { referer: `${W}/pages/about-us` } });
  ok(r.status === 303 && r.loc === '/pages/about-us' && mails() === 1 && fs.readFileSync(LOG, 'utf8').includes('From: Sam Shopper <sam@example.com>'), 'a message is emailed to the store and the shopper returns to the page', `${r.status} ${r.loc}`);
  ok((await shopper.follow(r)).text.includes('your message has been sent'), 'and is told it was sent');
  r = await shopper.post('/contact', { ...hi, email: 'nope' }, { headers: { referer: `${W}/pages/about-us` } });
  ok(r.text.includes('name="back" value="/pages/about-us"'), 'the form shown again remembers the page');
  r = await shopper.post('/contact', { ...hi, back: '/pages/about-us' }, { headers: { referer: `${W}/contact` } });
  ok(r.loc === '/pages/about-us', 'sending after a mistake returns to that page', String(r.loc));
  r = await shopper.post('/contact', hi, { headers: { referer: `${W}/contact` } });
  ok(r.loc === '/', 'never back to /contact, which has no page', String(r.loc));
  for (const back of ['//evil.example', '/\\evil.example', '\\\\evil.example', 'https:evil.example', '/\t/evil.example']) {
    sql('DELETE FROM cms_login_attempts');
    r = await shopper.post('/contact', { ...hi, back });
    ok(r.loc === '/', 'a return address leaving the shop is ignored', `${JSON.stringify(back)} ${r.loc}`);
  }
  sql('DELETE FROM cms_login_attempts');
  r = await shopper.post('/contact', hi, { headers: { referer: `${W}/pages/contact` } });
  ok(r.loc === '/pages/contact', 'a page called contact is returned to', String(r.loc));
  r = await shopper.post('/contact', hi, { headers: { referer: 'https://evil.example/x' } });
  ok(r.status === 303 && r.loc === '/', 'a foreign referrer is not followed');
  ok((await shopper.req('POST', '/contact', { form: hi, origin: 'https://evil.example' })).status === 403, 'another site cannot post the form');
  let last = 303;
  for (let i = 0; i < 12 && last === 303; i++) last = (await shopper.post('/contact', hi)).status;
  ok(last === 429, 'repeated messages are rate limited', String(last));
  t4.groups['page-landing'].pop();
  await admin.req('POST', '/admin/theme/draft', { json: t4 });
  await admin.post('/admin/theme/publish', {});
  sql('DELETE FROM cms_login_attempts');
}

// ── Nested header menu ──
{
  const before = structuredClone(t4.groups.header);
  const hd = t4.groups.header.find((n) => n.type === 'header');
  hd.settings.menu = [{ label: 'Shop', url: '/shop', links: [{ label: 'Silver <b>', url: '/shop?sort=new' }, { label: 'Bad', url: 'javascript:alert(1)' }] }, { label: 'Paying', url: '/pay-with-bitcoin' }];
  await admin.req('POST', '/admin/theme/draft', { json: t4 });
  await admin.post('/admin/theme/publish', {});
  r = await visitor.get('/shop');
  ok(r.text.includes('class="t-drop"') && r.text.includes('aria-label="Show the Shop menu"') && r.text.includes('Silver &lt;b&gt;') && !r.text.includes('javascript:alert'), 'a header link shows its sub-links, escaped, with unsafe ones dropped');
  ok((r.text.match(/class="t-drop"/g) ?? []).length === 1 && r.text.includes('class="sub"'), 'only links with sub-links get the arrow; the phone menu lists them indented');
  t4.groups.header = before;
  await admin.req('POST', '/admin/theme/draft', { json: t4 });
  await admin.post('/admin/theme/publish', {});
}

// ── Cart drawer ──
r = await visitor.get('/shop/silver-bar-1oz');
ok(!r.text.includes('data-cart-drawer') && r.text.includes('data-cart-link'), 'by default the cart is a page: no drawer markup, and the header link is ready for one');
t4.settings.cart_type = 'drawer';
await admin.req('POST', '/admin/theme/draft', { json: t4 });
await admin.post('/admin/theme/publish', {});
r = await visitor.get('/shop/silver-bar-1oz');
ok(r.text.includes('data-cart-drawer') && r.text.includes('role="dialog"') && r.text.includes('id="drawer-line-template"'), 'with "Drawer" the storefront pages carry the cart drawer');
ok(!(await visitor.get('/shop/cart')).text.includes('data-cart-drawer') && !(await visitor.get('/shop/checkout')).text.includes('data-cart-drawer'), 'the cart and checkout pages do not');
r = await visitor.get(`/api/cms/cart-lines?keys=${WHITE},test-coin,../x,nope`);
const cl = JSON.parse(r.text);
ok(r.status === 200 && cl.products[WHITE] && !cl.products['test-coin'] && !r.text.includes('nope'), 'cart-lines returns active products only and ignores bad or draft keys', r.text.slice(0, 200));
ok(JSON.parse((await visitor.get('/api/cms/cart-lines?keys=')).text).products && Object.keys(JSON.parse((await visitor.get('/api/cms/cart-lines')).text).products).length === 0, 'no keys, no products');
{
  const lim = new Browser(); let last = 200;
  for (let i = 0; i < 70 && last === 200; i++) last = (await lim.get(`/api/cms/cart-lines?keys=${WHITE}`)).status;
  ok(last === 429, 'cart-lines is rate limited per IP');
}
const { JSDOM: DrawerDOM, VirtualConsole: DrawerVC } = await import('jsdom');
// The drawer's own script, run against the real page (cart drawer is on from the theme test above).
{
  const { readFileSync } = await import('node:fs');
  const page = await visitor.get('/shop/silver-bar-1oz');
  const dom = new DrawerDOM(page.text, { url: `${W}/shop/silver-bar-1oz`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new DrawerVC() });
  const w = dom.window;
  w.fetch = async (u) => { const x = await visitor.get(String(u).replace(W, '')); return { ok: x.status === 200, json: async () => JSON.parse(x.text) }; };
  w.localStorage.setItem('bitpifyCart', JSON.stringify({ lines: [{ slug: GREEN, quantity: 2 }] }));
  w.eval(readFileSync(new URL('../public/js/shop.js', import.meta.url), 'utf8'));
  const d = w.document, drawer = d.querySelector('[data-cart-drawer]');
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  ok(drawer && drawer.hidden, 'drawer: closed on load');
  d.querySelector('[data-cart-link]').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  await wait(400);
  ok(!drawer.hidden && drawer.classList.contains('open') && d.documentElement.classList.contains('cd-lock'), 'drawer: the header cart link opens it instead of navigating');
  ok(d.querySelectorAll('[data-drawer-lines] [data-line]').length === 1 && d.querySelector('[data-line-qty-input]').value === '2', 'drawer: shows a cart line for a product this page does not list (fetched from cart-lines)', drawer.innerHTML.slice(0, 300));
  d.querySelector('[data-line-step="1"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await wait(100);
  ok(JSON.parse(w.localStorage.getItem('bitpifyCart')).lines[0].quantity === 3 || d.querySelector('[data-line-qty-input]').value === '2', 'drawer: the stepper changes the cart (or stops at stock)');
  d.querySelector('[data-line-remove]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await wait(100);
  ok(!d.querySelector('[data-drawer-empty]').hidden && d.querySelector('[data-drawer-foot]').hidden, 'drawer: removing the last line shows the empty state');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(400);
  ok(drawer.hidden && !d.documentElement.classList.contains('cd-lock'), 'drawer: Escape closes it and unlocks the page');
  w.close();
}

// ── Slideshow and video sections ──
{
  const t5 = JSON.parse(JSON.stringify(t4));
  t5.groups.home = [
    { id: 'ssx', type: 'slideshow', settings: { height: 'small', autoplay: true, interval: 3, show_arrows: true, show_dots: true, alt: '' }, blocks: [
      { id: 'sl1', type: 'slide', settings: { heading: 'Spring drop', text: 'Fresh bars.', button_label: 'Shop', button_link: '/shop', alt: '' } },
      { id: 'sl2', type: 'slide', settings: { heading: 'Restock', text: '', button_label: '', button_link: '', alt: '' } },
      { id: 'sl3', type: 'slide', settings: { heading: 'Gift cards', text: '', button_label: '', button_link: '', alt: '' } } ] },
    { id: 'vdy', type: 'video', settings: { heading: 'How we mint', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Minting a bar', ratio: '16-9' } },
    { id: 'vdf', type: 'video', settings: { heading: '', url: 'https://cdn.example.com/mint.mp4', title: 'Mint clip' } },
    { id: 'vdn', type: 'video', settings: { heading: 'Broken', url: 'https://evil.example/page.html' } },
    ...t5.groups.home,
  ];
  r = await admin.req('POST', '/admin/theme/draft', { json: t5 });
  await admin.post('/admin/theme/publish', {});
  r = await visitor.get('/');
  ok(r.status === 200 && r.text.includes('data-slideshow') && r.text.includes('aria-roledescription="carousel"') && (r.text.match(/data-ss-slide/g) ?? []).length === 3 && r.text.includes('data-autoplay="3"') && r.text.includes('data-ss-pause'), 'the slideshow renders its slides, controls and autoplay interval');
  ok((r.text.match(/<h1[ >]/g) ?? []).length === 1 && /<h1[^>]*>Spring drop</.test(r.text), 'a first-section slideshow carries the page h1 on its first slide only');
  ok(r.text.includes('data-video="youtube"') && r.text.includes('data-video-id="dQw4w9WgXcQ"') && !/<iframe/i.test(r.text) && !r.text.includes('youtube-nocookie.com/embed'), 'a YouTube video is a play button: no iframe and no request to YouTube until pressed');
  ok(r.text.includes('<video') && r.text.includes('src="https://cdn.example.com/mint.mp4"') && r.text.includes('preload="none"'), 'a direct file is a native video that does not preload');
  ok(!r.text.includes('evil.example') && !r.text.includes('Broken</h2>'), 'an unsupported link renders nothing on the live page');
  ok(/frame-src[^;]*youtube-nocookie\.com[^;]*player\.vimeo\.com/.test(r.headers.get('content-security-policy') ?? '') && /media-src 'self' https:/.test(r.headers.get('content-security-policy') ?? '') && !/script-src[^;]*youtube/.test(r.headers.get('content-security-policy') ?? ''), 'CSP allows the two embed hosts and https media, and no scripts from them');
  const { JSDOM: SSDOM, VirtualConsole: SSVC } = await import('jsdom');
  const { readFileSync: rf } = await import('node:fs');
  const dom = new SSDOM(r.text, { url: `${W}/`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new SSVC() });
  const w = dom.window, d = w.document;
  w.HTMLElement.prototype.scrollTo = function (o) { this.scrollLeft = o.left; this.dispatchEvent(new w.Event('scroll')); };
  const track = d.querySelector('[data-ss-track]');
  Object.defineProperty(track, 'clientWidth', { value: 100, configurable: true });
  w.eval(rf(new URL('../public/js/shop.js', import.meta.url), 'utf8'));
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  const on = () => [...d.querySelectorAll('[data-ss-dot]')].findIndex((x) => x.getAttribute('aria-current') === 'true');
  await wait(50);
  ok(on() === 0, 'slideshow: the first dot is current');
  d.querySelector('[data-ss-next]').click(); await wait(60);
  ok(track.scrollLeft === 100 && on() === 1, 'slideshow: next moves one slide');
  d.querySelector('[data-ss-prev]').click(); d.querySelector('[data-ss-prev]').click(); await wait(60);
  ok(track.scrollLeft === 200 && on() === 2, 'slideshow: previous wraps to the last slide');
  d.querySelector('[data-ss-dot="1"]').click(); await wait(60);
  ok(on() === 1, 'slideshow: a dot jumps to its slide');
  const pause = d.querySelector('[data-ss-pause]'); pause.click();
  ok(pause.getAttribute('aria-pressed') === 'true' && pause.getAttribute('aria-label') === 'Play slideshow', 'slideshow: the pause button pauses and says so');
  d.querySelector('[data-video-play]').click();
  const fr = d.querySelector('[data-video] iframe');
  ok(fr && fr.src === 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0' && fr.title === 'Minting a bar' && !d.querySelector('[data-video-play]'), 'video: pressing play swaps in the privacy-enhanced player');
  w.close();
  {
    const adom = new SSDOM(r.text, { url: `${W}/`, runScripts: 'outside-only', virtualConsole: new SSVC() });
    adom.window.eval(rf('node_modules/axe-core/axe.min.js', 'utf8'));
    const scan = await adom.window.axe.run(adom.window.document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
    ok(scan.violations.length === 0, 'axe: a home page with a slideshow and videos', scan.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`).join(' ;; '));
    adom.window.close();
  }
  const ed5 = await admin.req('POST', '/admin/theme/frame?page=home', { json: t5 });
  ok(ed5.status === 200 && ed5.text.includes('Broken') && ed5.text.includes('Add a video link'), 'the editor preview shows a hint for an unsupported video link');
}
await admin.post('/admin/pages/about-us', { title: 'About us', status: 'published', body: 'We mint silver.', seo_title: '', seo_description: '', template: 'nope' });
ok(one("SELECT template FROM pages WHERE handle = 'about-us'").template === '', 'a template that does not exist is never stored');
await admin.post('/admin/pages/about-us', { title: 'About us', status: 'published', body: 'We mint silver.', seo_title: '', seo_description: '', template: 'landing' });
r = await admin.req('POST', '/admin/theme/frame?page=page-landing', { json: t4 });
ok(r.status === 200 && r.text.includes('Join the drop') && r.text.includes('data-t-section="lr"') && r.text.includes('data-t-section="lm"'), 'the editor previews a custom template and can select its sections');
r = await admin.req('POST', '/admin/theme/frame?page=page', { json: t4 });
ok(r.status === 200 && !r.text.includes('Join the drop') && r.text.includes('content-page wide'), 'the editor previews the default page template even when the page has another');
ok((await visitor.get('/pages/about-us?template=default')).text.includes('Join the drop'), 'visitors cannot switch templates with ?template=');
r = await admin.get('/admin/theme/preview-items?page=product');
const pitems = JSON.parse(r.text).items;
ok(r.status === 200 && pitems.length >= 2 && pitems.some((x) => x.value === 'silver-bar-1oz'), 'the preview offers every active product to pick from');
ok(JSON.parse((await admin.get('/admin/theme/preview-items?page=home')).text).items.length === 0 && JSON.parse((await admin.get('/admin/theme/preview-items?page=nope')).text).items.length === 0, 'templates with no example list offer nothing');
{
  const other = pitems.find((x) => x.value !== pitems[0].value);
  const first = await admin.req('POST', '/admin/theme/frame?page=product', { json: ed.theme });
  const picked = await admin.req('POST', `/admin/theme/frame?page=product&item=${encodeURIComponent(other.value)}`, { json: ed.theme });
  ok(first.status === 200 && picked.status === 200 && picked.text.includes(other.label) && first.text.includes(pitems[0].label), 'the preview shows the picked product, the first by default');
  ok((await admin.req('POST', '/admin/theme/frame?page=product&item=../../admin', { json: ed.theme })).text.includes(pitems[0].label), 'an unknown example falls back to the first (never an arbitrary path)');
  const at = structuredClone(ed.theme);
  const ban = at.groups.home.find((x) => x.type === 'image-banner');
  ban.settings.image = '/favicon.png'; ban.settings.image_alt = 'A stack of silver bars';
  const iwt = { id: 'iwtalt', type: 'image-with-text', settings: { image: '/favicon.png', image_alt: 'Our mint floor' }, blocks: [] };
  at.groups.home.push(iwt);
  r = await admin.req('POST', '/admin/theme/frame?page=home', { json: at });
  ok(r.text.includes('alt="A stack of silver bars"') && r.text.includes('alt="Our mint floor"'), 'banner and image-with-text images carry the alt text from their settings');
}
const t5 = structuredClone(t4);
t5.pageTemplates = []; delete t5.groups['page-landing'];
await admin.req('POST', '/admin/theme/draft', { json: t5 });
await admin.post('/admin/theme/publish', {});
ok(!(await visitor.get('/pages/about-us')).text.includes('Join the drop') && (await visitor.get('/pages/about-us')).status === 200, 'a deleted template sends its pages back to the default one');
const ed5 = JSON.parse((await admin.get('/admin/theme/editor')).text.match(/id="editor-data">([\s\S]*?)<\/script>/)[1]);
ok(ed5.schema.sections['product-main'].movable && ed5.schema.sections['page-content'].fixed && ed5.pages.some((x) => x[0] === 'page'), 'the editor is told about the template sections and offers the page preview');
await admin.req('POST', '/admin/theme/draft', { json: t3 });
await admin.post('/admin/theme/publish', {});
r = await admin.get('/admin/no-such-page');
ok(r.status === 404 && r.text.includes('Page not found') && r.text.includes('class="t-header'), 'a 404 under /admin still renders with the theme');

console.log('Pages render');
for (const p of ['/admin', '/admin/theme', '/admin/theme/editor', '/admin/collections', '/admin/collections/new', '/admin/pages', '/admin/pages/new', '/admin/pages/about-us', '/admin/blog', '/admin/blog/new', '/admin/blog/blogs', '/admin/blog/posts/1', '/admin/settings/policies', '/blogs/news', '/admin/discounts', '/admin/redirects', '/admin/discounts/new?type=products', '/admin/discounts/new?type=bxgy', '/admin/discounts/new?type=shipping', '/admin/collections/staff-picks', '/admin/products', '/admin/products/new', '/admin/products/silver-bar-1oz', '/admin/orders', '/admin/orders?tab=to_ship', '/admin/orders/new', `/admin/orders/${A}`, `/admin/orders/${A}/address`, `/admin/orders/${C}`,
  '/admin/orders/deliveries', '/admin/stock', '/admin/purchases', '/admin/purchases/1', '/admin/purchases/suppliers', '/admin/purchases/suppliers/1', '/admin/transfers', '/admin/subscriptions', '/admin/customers', '/admin/customers/segments', '/admin/customers/segments/new', `/admin/customers/segments/${segKeep}`, '/admin/newsletter', '/admin/newsletter?tab=automations', '/admin/newsletter/campaigns/new', '/admin/newsletter/automations/welcome', '/admin/newsletter/automations/winback', '/admin/newsletter?tab=subscribers', `/admin/newsletter/campaigns/${camp.id}`,
  '/admin/settings', '/admin/settings/rules', '/admin/settings/rules/new', '/admin/settings/privacy', '/admin/settings/general', '/admin/settings/shipping', '/admin/settings/shipping/new', '/admin/settings/taxes', '/admin/analytics', '/admin/settings/checkout', '/admin/settings/notifications', '/admin/settings/staff',
  '/admin/search?q=Ivan', '/admin/orders/export.csv', '/admin/customers/export.csv']) {
  const x = await admin.get(p);
  ok(x.status === 200, `GET ${p}`, String(x.status));
  strictCsp(x, p);
}
cspCheck('admin pages');

console.log('Search over collections and discounts, saved order views');
r = await admin.get('/admin/search?q=staff%20pick');
ok(r.text.includes('Collections') && r.text.includes('Staff picks') && r.text.includes('/admin/collections/staff-picks'), 'admin search finds a collection by title');
r = await admin.get('/admin/search?q=SAVE1');
ok(r.text.includes('Discounts') && r.text.includes('SAVE10') && r.text.includes(`/admin/discounts/${save10.id}`), 'admin search finds a discount by code');
ok(!(await admin.get('/admin/search?q=%25')).text.includes('SAVE10'), 'a % in the search is literal, not a wildcard');
r = await admin.post('/admin/orders/views', { name: 'Ship me', tab: 'to_ship', tag: '' });
const vw = one("SELECT * FROM order_views WHERE name = 'Ship me'");
ok(vw && vw.tab === 'to_ship', 'a view is saved from the current filter');
ok((await admin.get('/admin/orders')).text.includes('★ Ship me') && (await admin.get('/admin/orders?tab=to_ship')).text.includes('Delete view'), 'it shows as a tab and can be deleted');
await admin.post('/admin/orders/views', { name: 'Bogus', tab: 'nope', tag: '' });
ok(one("SELECT tab t FROM order_views WHERE name = 'Bogus'").t === 'all', 'an unknown tab falls back to All');
ok((await admin.post('/admin/orders/views', { name: '  ', tab: 'all' })) && one('SELECT COUNT(*) n FROM order_views').n === 2, 'a blank name saves nothing');
await admin.post(`/admin/orders/views/${vw.id}/delete`, {});
ok(one('SELECT COUNT(*) n FROM order_views').n === 1, 'deleting removes it');
ok(one("SELECT COUNT(*) n FROM cms_activity WHERE what LIKE 'Saved order view%'").n >= 1, 'saving a view is in the activity log');

console.log('Staff permissions');
const samId = one("SELECT id FROM cms_admins WHERE email = 'staff@example.com'").id;
ok(one(`SELECT permissions p FROM cms_admins WHERE id = '${samId}'`).p === 'theme', 'a new staff member gets exactly the areas the owner ticked');
r = await admin.post(`/admin/settings/staff/${samId}`, { perm: [] });
ok(one(`SELECT permissions p FROM cms_admins WHERE id = '${samId}'`).p === '', 'the owner can take every area away');
const everyone = new Set(['/admin', '/admin/settings', '/admin/settings/staff', '/admin/search?q=Ivan']);
const adminPages = ['/admin', '/admin/orders/drafts', '/admin/orders/abandoned', '/admin/theme/preferences', '/admin/theme', '/admin/theme/editor', '/admin/collections', '/admin/pages', '/admin/pages/new', '/admin/blog', '/admin/blog/posts/1', '/admin/settings/policies',
  '/admin/discounts', '/admin/redirects', '/admin/products', '/admin/products/import', '/admin/products/silver-bar-1oz', '/admin/orders', '/admin/orders/new', `/admin/orders/${A}`, `/admin/orders/${A}/edit`, `/admin/orders/print?doc=slip&ids=${A}`,
  '/admin/orders/deliveries', '/admin/stock', '/admin/purchases', '/admin/customers', '/admin/customers/segments', '/admin/customers/segments/new', `/admin/customers/segments/${segKeep}`, '/admin/newsletter', '/admin/newsletter?tab=automations', '/admin/newsletter/campaigns/new', '/admin/newsletter/automations/welcome', '/admin/newsletter/automations/winback', `/admin/newsletter/campaigns/${camp.id}`, '/admin/settings', '/admin/settings/privacy', '/admin/settings/taxes', '/admin/settings/general', '/admin/settings/shipping',
  '/admin/analytics', '/admin/settings/checkout', '/admin/settings/notifications', '/admin/settings/staff', `/admin/settings/staff/${samId}`, '/admin/search?q=Ivan',
  '/admin/orders/export.csv', '/admin/customers/export.csv', '/admin/newsletter/export.csv', '/admin/no-such-page'];
let leaks = [];
for (const p of adminPages) { const x = await staff.get(p); if ((x.status === 200) !== everyone.has(p)) leaks.push(`${p} ${x.status}`); }
ok(leaks.length === 0, 'with no areas, staff open only Home, search, the settings index and their own sign-in settings; everything else is 403', leaks.join(', '));
r = await staff.get('/admin');
ok(r.text.includes('Welcome') && !r.text.includes('Recent orders') && !r.text.includes(A) && !r.text.includes('href="/admin/orders"') && !r.text.includes('href="/admin/settings/general"'), 'their home and menu show nothing they cannot open');
r = await staff.get(`/admin/search?q=${encodeURIComponent('buyer@example.com')}`);
ok(r.status === 200 && !r.text.includes(A) && !r.text.includes('Petrenko'), 'search shows them no orders or accounts');
r = await staff.req('POST', '/admin/settings/general', { form: { store_name: 'Hijacked' } });
ok(r.status === 403 && one("SELECT value v FROM cms_settings WHERE key = 'store_name'")?.v !== 'Hijacked', 'a POST to an area they lack is refused before the handler runs');
r = await staff.req('POST', `/admin/settings/staff/${samId}`, { form: { perm: ['orders', 'customers', 'export', 'settings'] } });
ok(r.status === 403 && one(`SELECT permissions p FROM cms_admins WHERE id = '${samId}'`).p === '', 'staff cannot change their own access');
ok((await staff.req('POST', '/admin/settings/staff/add', { form: { email: 'mallory@example.com', password: 'mallory password 1' } })).status === 403, '…or add staff');
r = await staff.req('POST', '/admin/settings/integrations/telegram', { form: { TELEGRAM_BOT_TOKEN: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0', TELEGRAM_CHAT_ID: '5555555', current: 'x' } });
ok(r.status === 403 && !(await staff.get('/admin/settings/notifications')).text.includes('name="TELEGRAM_BOT_TOKEN"'), 'staff can neither save keys nor see the forms');

await admin.post(`/admin/settings/staff/${samId}`, { perm: ['orders'] });
ok((await staff.get('/admin/orders')).status === 200 && (await staff.get(`/admin/orders/${A}`)).status === 200, 'with Orders, they open orders');
ok((await staff.get('/admin/orders/export.csv')).status === 403 && !(await staff.get('/admin/orders')).text.includes('/admin/orders/export.csv'), '…but exporting needs Export too, and the button is hidden');
ok((await staff.get('/admin/customers')).status === 403, '…and customers are a separate area');
{
  // Payment terms: staff accept what the owner gave a company, and no more.
  sql("UPDATE stock SET qty = 50 WHERE slug = 'silver-bar-1oz'");
  const co = (await admin.post('/admin/companies/new', { name: 'Credit Example Ltd' })).loc.split('/').pop();
  const draft = async (email) => { await admin.post('/admin/orders/new', { company_id: co, 'qty_silver-bar-1oz': '1', name: 'Kim', email, address: '1 Example St', city: 'Berlin', postal: '10115', country: 'Germany', next: 'request' }); return one(`SELECT id FROM orders WHERE company_id = '${co}' AND status = 'reserved'`).id; };
  const o1 = await draft('kim1@example.com'), at = (id) => one(`SELECT status, owed_less_cents less, (SELECT due_at FROM order_balances b WHERE b.order_id = o.id) due FROM orders o WHERE id = '${id}'`);
  await staff.post(`/admin/orders/${o1}/terms/accept`, { days: '30', shipping: '0' });
  ok(at(o1).status === 'reserved', 'terms: staff can’t give terms to a company that has none');
  sql(`UPDATE orders SET terms_days = 30 WHERE id = '${o1}'`);
  await admin.post(`/admin/companies/${co}/delete`, {});
  ok(one(`SELECT COUNT(*) n FROM companies WHERE id = '${co}'`).n === 1, 'terms: a company with an order waiting to be accepted on terms can’t be deleted');
  sql(`UPDATE orders SET terms_days = NULL WHERE id = '${o1}'`);
  await staff.post(`/admin/companies/${co}/terms`, { days: '30' });
  await admin.post(`/admin/companies/${co}/terms`, { days: '30', limit: '500', pause: '1' });
  await staff.post(`/admin/orders/${o1}/terms/accept`, { days: '60', shipping: '0' });
  await staff.post(`/admin/orders/${o1}/terms/accept`, { days: '30', shipping: '450.00' });
  ok(at(o1).status === 'reserved', 'terms: nor more days, or more than its limit');
  await staff.post(`/admin/orders/${o1}/terms/accept`, { days: '30', shipping: '0' });
  ok(at(o1).status === 'paid', 'terms: staff accept an order within them');
  const due = at(o1).due, page = (await staff.get(`/admin/orders/${o1}`)).text;
  await staff.post(`/admin/orders/${o1}/terms/less`, { amount: '10.00' });
  await staff.post(`/admin/orders/${o1}/terms/due`, { days: '200' });
  await staff.post(`/admin/orders/${o1}/return`, { 'ret_silver-bar-1oz': '1', reason: 'damaged', refund: '10.00' });
  ok(at(o1).less === 0 && at(o1).due === due && !one(`SELECT 1 x FROM order_returns WHERE order_id = '${o1}'`) && !page.includes('Take something off'), 'terms: only the owner lowers or delays what is owed');
  await admin.post(`/admin/orders/${o1}/close`, { to: 'cancelled', restock: '1' });
  await admin.post(`/admin/companies/${co}/delete`, {});
  ok(one(`SELECT COUNT(*) n FROM companies WHERE id = '${co}'`).n === 0, 'terms: once it owes nothing, it can');
}
// Hono routes on the decoded path: an escaped letter must not move a request into a looser rule.
ok((await staff.get('/admin/orders/%65xport.csv')).status === 403, 'an escaped export path is checked as the export it routes to, not as a plain orders page');
ok((await staff.get('/admin/orders%2Fexport.csv')).status === 400 && (await staff.get(`/admin/orders/${A}%3F`)).status === 400, 'anything still escaped after decoding is refused');
r = await staff.post('/admin/orders/new', { [`qty_${RED}`]: '1', name: 'Staff Paid', email: 'staffpaid@example.com', country: 'Poland', next: 'paid' });
ok(r.loc === '/admin/orders/new' && one(`SELECT COUNT(*) n FROM orders WHERE buyer_email_idx = '${idx('staffpaid@example.com')}'`).n === 0 && !(await staff.get('/admin/orders/new')).text.includes('value="paid"'), 'staff cannot create an order as already paid, and the option is hidden');
r = await staff.get('/admin');
ok(r.text.includes('Recent orders') && r.text.includes('href="/admin/orders"') && !r.text.includes('href="/admin/customers"') && !r.text.includes('Low stock'), 'their home and menu follow the areas they have');
await admin.post(`/admin/settings/staff/${samId}`, { perm: ['orders', 'customers', 'export', 'bogus'] });
ok(one(`SELECT permissions p FROM cms_admins WHERE id = '${samId}'`).p === 'orders,customers,export', 'unknown areas are dropped');
ok((await staff.get('/admin/orders/export.csv')).status === 200 && (await staff.get('/admin/customers/export.csv')).status === 200, 'with Export, both exports open');
r = await staff.post(`/admin/orders/${A}/mark-paid`, {});
ok(r.status === 403, 'marking an order paid by hand is the owner\'s, even with Orders');
r = await staff.post(`/admin/orders/${A}/erase`, {});
ok(r.status === 403, 'so is erasing an order\'s personal data');
ok((await staff.post(`/admin/orders/${A}/%6Dark-paid`, {})).status === 403 && (await staff.post(`/admin/orders/${A}/%65rase`, {})).status === 403 && (await staff.post(`/admin/orders/${A}/%72efund`, {})).status === 403, '…and the same paths with an escaped letter are refused before any handler runs');
sql(`UPDATE cms_order_meta SET issue = 'overpaid', issue_invoice = 'STAFF-INV', issue_at = ${Date.now()}, issue_resolved_at = NULL WHERE order_id = '${A}'`);
r = await staff.get(`/admin/orders/issues/${A}`);
ok(r.status === 200 && !r.text.includes(`/admin/orders/issues/${A}/refund`) && r.text.includes('up to the store owner') && r.text.includes(`/admin/orders/issues/${A}/resolve`), 'staff see a payment issue and can resolve it, but get no refund form');
ok((await admin.get(`/admin/orders/issues/${A}`)).text.includes(`/admin/orders/issues/${A}/refund`), '…while the owner does');
sql(`UPDATE cms_order_meta SET issue = '', issue_invoice = '', issue_at = NULL WHERE order_id = '${A}'`);
ok((await staff.post('/admin/orders/issues/BP-NOPE/refund', {})).status === 403 && (await staff.post('/admin/orders/issues/BP-NOPE/accept', {})).status === 403, 'refunding or accepting from the payment-issues screen is the owner\'s too');
r = await staff.post('/admin/customers/delete', { k: idx('buyer@example.com') });
ok(r.status === 403 && one(`SELECT COUNT(*) n FROM cms_customers WHERE email = '${idx('buyer@example.com')}'`).n === 1, 'and deleting a customer account');
r = await staff.post('/admin/customers/%64elete', { k: idx('buyer@example.com') });
ok(r.status === 403 && one(`SELECT COUNT(*) n FROM cms_customers WHERE email = '${idx('buyer@example.com')}'`).n === 1, '…also with an escaped letter');
ok(one("SELECT COUNT(*) n FROM cms_pii_access WHERE action = 'Changed staff access'").n === 3, 'every access change is in the data access log');
r = await admin.get('/admin/settings/staff');
ok(r.text.includes('Orders, Customers, Export customer data') && r.text.includes('Edit access'), 'the staff list shows what each person can open');
// View-only levels, the cost permission and the activity log.
await admin.post(`/admin/settings/staff/${samId}`, { perm: ['orders:view', 'products:view', 'orders', 'settings:view'] });
ok(one(`SELECT permissions p FROM cms_admins WHERE id = '${samId}'`).p === 'products:view,orders,settings:view', 'a view-only grant is dropped when the full area is also given');
ok((await staff.get('/admin/products')).status === 200 && (await staff.get('/admin/products/form-coin')).status === 200, 'view-only: the pages open');
r = await staff.req('POST', '/admin/products/form-coin', { form: { name: 'Hijacked Coin', price: '1.00', status: 'active' } });
ok(r.status === 403 && one("SELECT name n FROM products WHERE slug = 'form-coin'").n === 'Form Coin', 'view-only: saving is refused');
ok((await staff.get('/admin/discounts')).status === 403, 'view-only on one area gives nothing on another');
ok((await staff.get('/admin/settings/general')).status === 200 && (await staff.req('POST', '/admin/settings/general', { form: { store_name: 'Hijacked' } })).status === 403, 'view-only settings: the page opens, the save is refused');
r = await staff.get('/admin/products/form-coin');
ok(!r.text.includes('value="60.00"') && !r.text.includes('data-margin-out'), 'without Cost per item, the cost and margin row is not shown');
await admin.post(`/admin/settings/staff/${samId}`, { perm: ['products', 'export'] });
r = await staff.get('/admin/products/form-coin');
ok(!r.text.includes('value="60.00"'), 'full Products access still does not show the cost');
ok(!(await staff.get('/admin/products/export.csv')).text.includes('60.00'), 'the product export leaves the cost blank');
await staff.req('POST', '/admin/products/form-coin', { form: { name: 'Form Coin', price: '80.00', compare_at: '100.00', cost: '1.00', barcode: '4006-381 333931', status: 'active', sort: '5', description: 'Plain.', vendor: '', ptype: 'Coin', tags: 'form', collections_sent: '1' } });
ok(one("SELECT cost_cents c FROM products WHERE slug = 'form-coin'").c === 6000, 'a save without the permission keeps the stored cost');
await admin.post(`/admin/settings/staff/${samId}`, { perm: ['products', 'cost', 'export'] });
r = await staff.get('/admin/products/form-coin');
ok(r.text.includes('value="60.00"') && (await staff.get('/admin/products/export.csv')).text.includes('60.00'), 'with Cost per item, the cost shows and exports');
ok(one("SELECT COUNT(*) n FROM cms_activity WHERE admin = 'staff@example.com' AND what LIKE '%form-coin%'").n >= 1, 'a staff edit is written to the activity log with who and what');
r = await staff.get('/admin/settings/activity');
ok(r.status === 403, 'the activity log is the owner\'s');
r = await admin.get('/admin/settings/activity');
ok(r.status === 200 && r.text.includes('staff@example.com') && r.text.includes('form-coin'), 'the owner reads it');
r = await admin.get('/admin/settings/activity?who=nobody%40example.com');
ok(r.text.includes('Nothing matches.'), 'the staff filter narrows it');
r = await admin.get('/admin/settings/activity?q=form-coin');
ok(r.text.includes('form-coin') && !(await admin.get('/admin/settings/activity?q=zzzqqq')).text.includes('form-coin'), 'and so does the search');
r = await admin.get('/admin/settings/privacy?who=owner%40example.com&q=staff');
ok(r.status === 200 && r.text.includes('Changed staff access'), 'the data access log filters by person and text');
ok((await admin.get('/admin/settings/privacy?q=%25_')).status === 200, 'LIKE wildcards in the search are escaped');
// Admin sign-in alerts, the sessions list, idle timeout and the two-step policy.
console.log('Admin sessions and sign-in security');
{
  sql('DELETE FROM cms_login_attempts');
  const OWNER_PW = 'correct horse battery';
  const d1 = new Browser();
  await d1.post('/admin/login', { email: 'owner@example.com', password: OWNER_PW });
  ok(d1.jar.has('bp_admin'), 'the owner signs in');
  ok(one("SELECT COUNT(*) n FROM cms_pii_access WHERE action = 'Signed in' AND admin = 'owner@example.com'").n >= 1, 'a sign-in is in the data access log');
  const before = fs.readFileSync(LOG, 'utf8').length;
  const d2 = new Browser();
  await d2.post('/admin/login', { email: 'owner@example.com', password: OWNER_PW });
  ok(/to=owner@example\.com subject="Security change[\s\S]*signed in to the admin of your account from a new browser/.test(fs.readFileSync(LOG, 'utf8').slice(before)), 'a sign-in from a browser not seen before emails the person');
  const mid = fs.readFileSync(LOG, 'utf8').length;
  await d2.post('/admin/logout', {});
  await d2.post('/admin/login', { email: 'owner@example.com', password: OWNER_PW });
  ok(!/from a new browser/.test(fs.readFileSync(LOG, 'utf8').slice(mid)), 'the same browser signing in again does not');
  await d1.post('/admin/login', { email: 'owner@example.com', password: 'wrong-password-123' });
  ok(one("SELECT COUNT(*) n FROM cms_pii_access WHERE action LIKE 'Failed sign-in%'").n >= 1, 'a wrong password for a real account is logged');
  r = await d1.get('/admin/settings/staff');
  ok(r.text.includes('signed in</h2>') && r.text.includes('This browser') && r.text.includes('Sign out everywhere else'), 'Staff shows where the person is signed in');
  const other = one("SELECT rowid id FROM cms_sessions WHERE kind = 'admin' AND subject_id = (SELECT id FROM cms_admins WHERE email = 'owner@example.com') ORDER BY created_at DESC LIMIT 1");
  const staffRow = one(`SELECT rowid id FROM cms_sessions WHERE kind = 'admin' AND subject_id = '${samId}' LIMIT 1`);
  if (staffRow) { await d1.post(`/admin/settings/sessions/${staffRow.id}/revoke`, {}); ok(one(`SELECT COUNT(*) n FROM cms_sessions WHERE rowid = ${staffRow.id}`).n === 1, 'one person cannot sign out another person\'s session'); }
  r = await d1.post('/admin/settings/sessions/revoke-others', {});
  ok(!(await d2.get('/admin')).status || (await d2.get('/admin')).loc === '/admin/login', 'Sign out everywhere else ends the other browsers');
  ok((await d1.get('/admin')).status === 200, '…and keeps this one');
  // Idle timeout
  sql(`UPDATE cms_sessions SET last_seen = ${Date.now() - 3 * 3600_000} WHERE rowid = (SELECT rowid FROM cms_sessions WHERE kind = 'admin' AND subject_id = (SELECT id FROM cms_admins WHERE email = 'owner@example.com') ORDER BY created_at DESC LIMIT 1)`);
  ok((await d1.get('/admin')).loc === '/admin/login', 'after 2 hours without use the admin session ends');
  await d1.post('/admin/login', { email: 'owner@example.com', password: OWNER_PW });
  // Two-step policy
  ok((await staff.get('/admin/settings/staff')).status === 200, 'staff sign-in settings open');
  await d1.post(`/admin/settings/staff/${samId}`, { perm: ['orders'] });
  ok((await staff.get('/admin/orders')).status === 200, 'before the policy, staff open their areas');
  r = await staff.post('/admin/settings/staff/policy', { require: '1' });
  ok(r.status === 403 && !one("SELECT value v FROM cms_settings WHERE key = 'require_staff_2fa'"), 'only the owner can set the policy');
  await d1.post('/admin/settings/staff/policy', { require: '1' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'require_staff_2fa'").v === '1', 'the owner turns the policy on');
  r = await staff.get('/admin/orders');
  ok(r.loc === '/admin/settings/staff', 'staff without a passkey or authenticator are sent to set one up');
  ok((await staff.get('/admin/settings/staff')).status === 200, '…and can open that page');
  await d1.post('/admin/settings/staff/policy', {});
  { const x = await staff.get('/admin/orders'); ok(x.status === 200, 'turning it off restores access', `${x.status} ${x.loc} ${JSON.stringify(one("SELECT value v FROM cms_settings WHERE key = 'require_staff_2fa'"))}`); }
  sql("DELETE FROM cms_settings WHERE key = 'require_staff_2fa'");
  // Signing out everywhere else ended the shared `admin` session too; later tests use it.
  sql('DELETE FROM cms_login_attempts');
  await admin.post('/admin/login', { email: 'owner@example.com', password: OWNER_PW });
}

console.log('Settings: store details and order limits');
{
  r = await admin.get('/admin/settings/general');
  ok(r.text.includes('name="store_description"') && r.text.includes('name="time_zone"') && r.text.includes('list="time-zones"'), 'Store details has the search description and time zone');
  ok((await admin.get('/admin/settings')).text.includes('/admin/settings/limits'), 'the Settings index lists Order limits');
  const keep = { name: one("SELECT value v FROM cms_settings WHERE key = 'store_name'")?.v, email: one("SELECT value v FROM cms_settings WHERE key = 'contact_email'")?.v };
  const gen = (o = {}) => ({ store_name: keep.name ?? 'Example', contact_email: keep.email ?? 'hello@example.com', store_description: '', time_zone: 'UTC', low_stock_threshold: '5', ...o });
  await admin.post('/admin/settings/general', gen({ time_zone: 'Mars/Olympus' }));
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'time_zone' AND value = 'Mars/Olympus'"), 'an unknown time zone is refused');
  await admin.post('/admin/settings/general', gen({ store_description: 'Hand-checked silver, shipped from Kyiv.', time_zone: 'Pacific/Kiritimati' }));
  ok((await visitor.get('/')).text.includes('<meta name="description" content="Hand-checked silver, shipped from Kyiv."'), 'the saved search description reaches the storefront');
  ok((await admin.get('/admin/discounts/new?type=order')).text.includes('Times are in Pacific/Kiritimati'), 'the saved time zone reaches the admin');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what LIKE 'Store details changed:%time_zone%'"), 'the change is in the activity log');
  await admin.post('/admin/settings/general', gen({ store_description: '', time_zone: 'UTC' }));
  ok(!(await visitor.get('/')).text.includes('Hand-checked silver'), 'clearing the description restores the file default');
  await admin.post('/admin/settings/general', gen({ low_stock_threshold: '' }));
  ok(one("SELECT value v FROM cms_settings WHERE key = 'low_stock_threshold'").v === '5', 'an empty low-stock field keeps the default of 5');
  // Order limits
  r = await admin.get('/admin/settings/limits'); ok(r.status === 200 && r.text.includes('name="max_per_piece"'), 'Order limits opens');
  await admin.post('/admin/settings/limits', { max_per_piece: '0', max_open_orders: '2', orders_per_ip_hour: '10' });
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'max_per_piece'"), 'a limit of 0 (off) is refused');
  await admin.post('/admin/settings/limits', { max_per_piece: '1', max_open_orders: '2', orders_per_ip_hour: '10' });
  ok((await visitor.get('/shop')).text.includes('"maxPerPiece":1'), 'the storefront cart uses the saved per-item limit');
  r = await checkout(shopOrder({ lines: [{ slug: 'silver-bar-1oz', qty: 2 }] }));
  ok(r.status === 400 && r.text.includes('lines.qty'), 'checkout enforces the saved per-item limit');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what LIKE 'Order limits changed:%max_per_piece%'"), 'the limit change is in the activity log');
  ok((await staff.post('/admin/settings/limits', { max_per_piece: '5', max_open_orders: '2', orders_per_ip_hour: '10' })).status === 403, 'staff without the settings area cannot change limits');
  sql("DELETE FROM cms_settings WHERE key IN ('max_per_piece','max_open_orders','orders_per_ip_hour','time_zone','store_description')");
  ok((await visitor.get('/shop')).text.includes('"maxPerPiece":10'), 'deleting the saved values restores the store.config.ts defaults');
}

console.log('Settings: payment terms, email sender, checkout text');
{
  r = await admin.get('/admin/settings/checkout');
  ok(r.text.includes('name="pay_confirmations"') && r.text.includes('Save payment terms'), 'Payments has the payment-terms form for the owner');
  ok((await admin.get('/admin/settings')).text.includes('/admin/settings/checkout-text'), 'the Settings index lists Checkout text');
  const terms = (o = {}) => ({ pay_signed_off: '1', pay_confirmations: '1', pay_invoice_hours: '12', pay_overpay: '5.00', pay_auto_invoice: '1', pay_expiry_stock: 'release', pay_grace_minutes: '60', pay_reminder_hours: '3', ...o });
  await admin.post('/admin/settings/checkout', terms({ pay_confirmations: '99' }));
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'pay_confirmations'"), 'confirmations outside the range are refused');
  await admin.post('/admin/settings/checkout', terms({ pay_confirmations: '3' }));
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'pay_confirmations'"), 'a count the payment app cannot wait for is refused');
  await admin.post('/admin/settings/checkout', terms({ pay_reminder_hours: '12' }));
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'pay_confirmations'"), 'a reminder after the invoice expires is refused');
  await admin.post('/admin/settings/checkout', terms({ pay_overpay: 'abc' }));
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'pay_confirmations'"), 'a non-amount overpayment threshold is refused');
  ok((await staff.post('/admin/settings/checkout', terms())).status === 403, 'only the owner can change payment terms');
  await admin.post('/admin/settings/checkout', terms());
  ok(one("SELECT value v FROM cms_settings WHERE key = 'pay_confirmations'").v === '1', 'valid terms are saved');
  ok((await visitor.get('/pay-with-bitcoin')).text.includes('payment has 1 confirmation'), 'the storefront explains the saved confirmations');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what LIKE 'Payment terms changed:%pay_confirmations%'"), 'the change is in the activity log');
  sql("DELETE FROM cms_settings WHERE key LIKE 'pay\\_%' ESCAPE '\\'");
  ok(!(await visitor.get('/pay-with-bitcoin')).text.includes('payment has 1 confirmation') && (await visitor.get('/pay-with-bitcoin')).text.includes('payment has 2 confirmations'), 'deleting the saved terms restores the file values');
  // Sender
  r = await admin.get('/admin/settings/notifications'); ok(r.text.includes('name="mail_from"'), 'Notifications has the sender address');
  await admin.post('/admin/settings/notifications/sender', { mail_from: 'Shop <orders@example.com>', current: 'wrong password' });
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'mail_from'"), 'the sender needs the current password');
  await admin.post('/admin/settings/notifications/sender', { mail_from: 'a@example.com, b@example.com', current: 'correct horse battery' });
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'mail_from'"), 'a second recipient in the sender is refused');
  await admin.post('/admin/settings/notifications/sender', { mail_from: 'Shop <orders@example.com>', current: 'correct horse battery' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'mail_from'")?.v === 'Shop <orders@example.com>', 'a valid sender is saved');
  ok((await admin.get('/admin/settings/notifications')).text.includes('Shop &lt;orders@example.com&gt;'), 'and shown');
  ok((await staff.post('/admin/settings/notifications/sender', { mail_from: 'x@example.com', current: 'x' })).status === 403, 'only the owner can change the sender');
  sql("DELETE FROM cms_settings WHERE key = 'mail_from'");
  // Checkout text
  r = await admin.get('/admin/settings/checkout-text'); ok(r.status === 200 && r.text.includes('name="checkout_ack"'), 'Checkout text opens');
  await admin.post('/admin/settings/checkout-text', { checkout_ack: 'I understand pre-orders ship in March', title_0: 'Ships from Kyiv', text_0: 'Tracked and insured.', label_1: 'x', href_1: 'javascript:alert(1)', title_1: 'Bad', text_1: 'link' });
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'reassurance'"), 'a javascript: link is refused');
  await admin.post('/admin/settings/checkout-text', { checkout_ack: 'I understand pre-orders ship in March', title_0: 'Ships from Kyiv', text_0: 'Tracked and insured.', label_1: 'How paying works', href_1: '/pay-with-bitcoin', title_1: 'Bitcoin', text_1: 'On-chain only.' });
  ok((await visitor.get('/shop/checkout')).text.includes('I understand pre-orders ship in March'), 'the saved checkbox label shows at checkout');
  r = await visitor.get('/shop/cart');
  ok(r.text.includes('Ships from Kyiv') && r.text.includes('How paying works') && !r.text.includes('Private by design'), 'the saved points replace the built-in ones');
  sql("DELETE FROM cms_settings WHERE key IN ('checkout_ack','reassurance')");
  ok((await visitor.get('/shop/cart')).text.includes('Private by design'), 'clearing them restores the built-in points');
  // Phone number at checkout: required (default), optional, or not asked.
  {
    let x;
    const phoneOrder = (email, phone) => { const o = shopOrder({ lines: [{ slug: WHITE, qty: 1 }] }); o.buyer.email = email; if (phone === undefined) delete o.buyer.phone; else o.buyer.phone = phone; return o; };
    const setPhone = (v) => admin.post('/admin/settings/checkout-text', { checkout_ack: '', abandoned_checkouts: '1', phone_policy: v });
    const addrCount = () => one(`SELECT COUNT(*) n FROM cms_addresses`).n;
    const pc = new Browser();
    await pc.post('/account/register', { email: 'phone.cust@example.com', password: 'a-very-long-password', first_name: 'Pia', last_name: 'Cust' });
    await pc.post('/account/login', { email: 'phone.cust@example.com', password: 'a-very-long-password' });
    ok(pc.jar.has('bp_sess'), 'phone: a signed-in shopper for the address form');
    const newAddr = (phone) => pc.post('/account/addresses', { name: 'Mina Adler', phone, address: '121 Market Street', city: 'Austin', postal_code: '78701', country: 'United States' });
    r = await visitor.get('/shop/checkout');
    ok(r.text.includes('data-phone="required"') && r.text.includes('id="f-phone"') && !r.text.includes('Phone (optional)'), 'phone: required by default, as before');
    x = await checkout(phoneOrder('phone.a@example.com'));
    ok(x.status === 400 && JSON.parse(x.text).field === 'buyer.phone', 'phone: required, an order without one is refused', x.text);
    const before = addrCount();
    await newAddr('');
    ok(addrCount() === before, 'phone: required, a saved address without one is refused');
    ok((await admin.get('/admin/settings/checkout-text')).text.includes('name="phone_policy"'), 'phone: the setting is on Checkout text');
    await setPhone('optional');
    r = await visitor.get('/shop/checkout');
    ok(r.text.includes('data-phone="optional"') && r.text.includes('Phone (optional)') && /id="f-phone"[^>]*>/.test(r.text) && !/id="f-phone"[^>]*required/.test(r.text), 'phone: optional, the field says so and is not required');
    x = await checkout(phoneOrder('phone.b@example.com'));
    ok(x.status === 201, 'phone: optional, an order without one is accepted', x.text);
    x = await checkout(phoneOrder('phone.c@example.com', '+49 30 7'));
    ok(x.status === 201, 'phone: optional, one that is given is kept');
    await newAddr('');
    ok(addrCount() === before + 1, 'phone: optional, a saved address without one is accepted');
    await setPhone('off');
    r = await visitor.get('/shop/checkout');
    ok(r.text.includes('data-phone="off"') && !r.text.includes('id="f-phone"'), 'phone: not asked, the field is gone');
    x = await checkout(phoneOrder('phone.d@example.com', '+49 30 8'));
    const offId = JSON.parse(x.text).orderId;
    ok(x.status === 201 && !(await admin.get(`/admin/orders/${offId}`)).text.includes('+49 30 8'), 'phone: not asked, one sent anyway is not kept', x.text);
    await newAddr('+1 512 555 0199');
    ok(addrCount() === before + 2 && !(await pc.get('/account/addresses')).text.includes('555 0199'), 'phone: not asked, a saved address keeps none');
    await setPhone('bogus');
    ok(one("SELECT value v FROM cms_settings WHERE key = 'phone_policy'")?.v === 'required', 'phone: an unknown value saves as required');
    r = await checkout(phoneOrder('phone.e@example.com'));
    ok(r.status === 400, 'phone: and is enforced as required');
    sql("DELETE FROM cms_settings WHERE key = 'phone_policy'");
  }
}

console.log('Source link in the footer');
{
  const home = await visitor.get('/');
  ok(home.status === 200 && /class="powered-by" href="https:\/\/github\.com\/Bitpify\/Bitpify"/.test(home.text), 'the storefront footer links "Powered by Bitpify" to the official source by default');
}

console.log('Transaction id on a paid order');
if (!REGTEST) {
  const TX = 'c0ffee'.repeat(10) + 'abcd'; // 64 hex characters
  const EXPL = 'https://explorer.example.com/tx/{txid}';
  const txr = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'txid.buyer@example.com' } }));
  const txo = JSON.parse(txr.text);
  ok(txr.status === 201, 'checkout for the transaction-id test', txr.status + ' ' + txr.text.slice(0, 200));
  const txInv = order(txo.orderId)?.btcpay_invoice_id;
  // The mock reports one on-chain payment (id "<txid>-<output>") and always a Lightning payment with a 64-hex id.
  await mock(`/_set/${txInv}`, { status: 'Settled', payments: [{ id: `${TX}-1`, status: 'Settled' }, { id: 'f'.repeat(64) + '-0', status: 'Invalid' }, { id: 'not-a-txid', status: 'Settled' }] });
  await mock(`/_webhook/${txInv}`, { type: 'InvoiceSettled' });
  ok(order(txo.orderId).status === 'paid', 'the order is paid');
  ok(one(`SELECT payment_txids t FROM cms_order_meta WHERE order_id = '${txo.orderId}'`).t === TX, 'only the on-chain, valid transaction id is kept (not Lightning, invalid or malformed ones)');
  const guest = lastLink(`http://localhost:8787/account/order/${txo.orderId}\\?t=[\\w-]+`);
  ok(!!guest, 'the paid email carries the order link');
  ok(!lastLink(`explorer\\.example\\.com/tx/${TX}`), 'with no explorer link set, the paid email says nothing about the transaction');
  r = await new Browser().get(guest.replace('http://localhost:8787', ''));
  ok(r.status === 200 && !r.text.includes(TX.slice(0, 12)) && !r.text.includes('Your payment'), 'and the buyer page shows nothing either');
  r = await admin.get(`/admin/orders/${txo.orderId}`);
  ok(r.text.includes(TX), 'the admin order page shows the transaction id');
  // Settings: owner-only, https with {txid}.
  r = await admin.get('/admin/settings/checkout'); ok(r.text.includes('name="txid_explorer"'), 'Settings → Payments has the transaction link card');
  ok((await staff.post('/admin/settings/checkout/txid', { txid_explorer: EXPL })).status === 403, 'only the owner can set it');
  for (const bad of ['http://explorer.example.com/tx/{txid}', 'https://explorer.example.com/tx/', 'javascript:alert({txid})']) {
    await admin.post('/admin/settings/checkout/txid', { txid_explorer: bad });
    ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'txid_explorer' AND value <> ''"), `refused: ${bad}`);
  }
  await admin.post('/admin/settings/checkout/txid', { txid_explorer: EXPL });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'txid_explorer'")?.v === EXPL, 'a valid explorer link is saved');
  r = await new Browser().get(guest.replace('http://localhost:8787', ''));
  ok(r.text.includes(`href="https://explorer.example.com/tx/${TX}"`) && r.text.includes('Your payment'), 'the buyer page now links the transaction');
  r = await admin.get(`/admin/orders/${txo.orderId}`);
  ok(r.text.includes(`href="https://explorer.example.com/tx/${TX}"`), 'and so does the admin page');
  // A second order paid with the link on: the email carries it.
  const tx2r = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'txid.buyer2@example.com' } }));
  const tx2 = JSON.parse(tx2r.text);
  const tx2Inv = order(tx2.orderId)?.btcpay_invoice_id;
  await mock(`/_set/${tx2Inv}`, { status: 'Settled', payments: [{ id: `${'1'.repeat(64)}-0`, status: 'Settled' }] });
  await mock(`/_webhook/${tx2Inv}`, { type: 'InvoiceSettled' });
  ok(!!lastLink(`Transaction: https://explorer\\.example\\.com/tx/${'1'.repeat(64)}`), 'with the link set, the paid email has the transaction link');
  // Erasing the buyer's data clears the transaction id too.
  await admin.post(`/admin/orders/${txo.orderId}/erase`, {});
  ok(one(`SELECT payment_txids t FROM cms_order_meta WHERE order_id = '${txo.orderId}'`).t === '', 'erasing the buyer data clears the transaction id');
  sql("DELETE FROM cms_settings WHERE key = 'txid_explorer'");
}

console.log('Password confirmation window');
{
  sql('UPDATE cms_sessions SET confirmed_at = NULL');
  sql("DELETE FROM cms_settings WHERE key = 'mail_from'");
  await admin.post('/admin/settings/notifications/sender', { mail_from: 'One <one@example.com>' });
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'mail_from'"), 'without a recent confirmation an empty password is refused');
  await admin.post('/admin/settings/notifications/sender', { mail_from: 'One <one@example.com>', current: 'correct horse battery' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'mail_from'")?.v === 'One <one@example.com>', 'a typed password confirms');
  r = await admin.get('/admin/settings/notifications');
  ok(r.text.includes('you can leave it empty') && r.text.includes('data-confirm-box'), 'for a few minutes the form says the password can stay empty');
  await admin.post('/admin/settings/notifications/sender', { mail_from: 'Two <two@example.com>' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'mail_from'")?.v === 'Two <two@example.com>', 'within 10 minutes an empty password is accepted');
  await admin.post('/admin/settings/notifications/sender', { mail_from: 'Three <three@example.com>', current: 'wrong password' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'mail_from'")?.v === 'Two <two@example.com>', 'a typed wrong password is still refused inside the window');
  await admin.post('/admin/settings/staff/password', { password: 'another long password 1' });
  ok(!!one("SELECT 1 x FROM cms_admins WHERE email = 'owner@example.com'") && (await new Browser().post('/admin/login', { email: 'owner@example.com', password: 'correct horse battery' })).loc !== '/admin/login', 'changing the password always asks for the current one');
  sql("UPDATE cms_sessions SET confirmed_at = " + (Date.now() - 11 * 60_000));
  await admin.post('/admin/settings/notifications/sender', { mail_from: 'Four <four@example.com>' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'mail_from'")?.v === 'Two <two@example.com>', 'after 10 minutes the password is asked again');
  const other = new Browser(); await other.post('/admin/login', { email: 'owner@example.com', password: 'correct horse battery' });
  sql('DELETE FROM cms_login_attempts');
  sql("DELETE FROM cms_settings WHERE key = 'mail_from'");
  r = await admin.get('/admin/settings/taxes');
  ok(r.text.includes('Tax calculations') && r.text.includes('class="choice-list"') && r.text.includes('Add a country'), 'Taxes and duties uses the settings layout');
  r = await admin.get('/admin/stock');
  ok(r.text.includes('<h1') && r.text.includes('Inventory') && r.text.includes('>Committed<') && !r.text.includes('Edition size'), 'the inventory page uses Shopify\'s words');
}

console.log('Settings: BTCPay connection');
{
  sql('DELETE FROM cms_login_attempts');
  const PW = 'correct horse battery';
  const bp = (o = {}) => ({ current: PW, action: 'test', ...o });
  const go = async (b, o) => { const x = await b.post('/admin/settings/checkout/btcpay', bp(o)); return (await b.follow(x)).text; };
  const savedNames = () => sql("SELECT name FROM integration_secrets WHERE name LIKE 'BTCPAY\\_%' ESCAPE '\\'").map((x) => x.name);
  r = await admin.get('/admin/settings/checkout');
  ok(r.text.includes('<form id="pay-app"') && !r.text.includes('Connect or change the app') && r.text.includes('name="BTCPAY_API_KEY"') && r.text.includes('Test and save'), 'the owner sees the payment app form');
  ok(r.text.split('name="app"').length === 3 && r.text.includes('name="app" value="opentill" form="pay-app"') && r.text.includes('name="app" value="btcpay" form="pay-app"') && r.text.indexOf('value="opentill"') < r.text.indexOf('value="btcpay"'), 'both payment apps are offered, Bitpify Payments first');
  ok(!r.text.includes('testkey') && !r.text.includes('whsec_test'), 'the API key and webhook secret are never shown');
  ok((await staff.post('/admin/settings/checkout/btcpay', bp({ BTCPAY_API_KEY: 'testkey' }))).status === 403, 'staff cannot change the connection');
  {
    const terms = { pay_confirmations: '3', pay_invoice_hours: '6', pay_overpay: '5.00', pay_grace_minutes: '60', pay_reminder_hours: '3', pay_expiry_stock: 'release', pay_auto_invoice: '1', pay_signed_off: '1' };
    const kept = sql("SELECT key, value FROM cms_settings WHERE key LIKE 'pay\\_%' ESCAPE '\\' OR key = 'payment_app'");
    const save = async () => (await admin.follow(await admin.post('/admin/settings/checkout', terms))).text;
    ok((await save()).includes('Choose 0, 1, 2 or 6 confirmations.'), 'BTCPay Server: 3 confirmations is refused, it would wait for 6');
    sql("INSERT INTO cms_settings (key, value) VALUES ('payment_app', 'opentill') ON CONFLICT(key) DO UPDATE SET value = 'opentill'");
    ok((await save()).includes('<option value="3" selected'), 'Bitpify Payments: 3 confirmations is saved');
    ok((await admin.get('/admin/settings/checkout')).text.includes('waits for the number its own dashboard shows'), 'and the hint says where the number comes from');
    const buyerPage = (await admin.get('/pay-with-bitcoin')).text;
    ok(/\b3 (on-chain )?confirmations/.test(buyerPage) && !/\b[26] (on-chain )?confirmations/.test(buyerPage), 'the page buyers read says 3 too');
    sql("DELETE FROM cms_settings WHERE key LIKE 'pay\\_%' ESCAPE '\\' OR key = 'payment_app'");
    for (const k of kept) sql(`INSERT INTO cms_settings (key, value) VALUES ('${k.key}', '${String(k.value).replaceAll("'", "''")}')`);
  }
  let t = await go(admin, { app: 'opentill' });
  ok(t.includes('Switching to Bitpify Payments needs its server address') && !savedNames().length, 'switching app needs the new app\'s own values');
  t = await go(admin, { app: 'stripe' });
  ok(t.includes('Choose Bitpify Payments or BTCPay Server') && !savedNames().length, 'an unknown app is refused');
  t = await go(admin, { BTCPAY_API_KEY: 'testkey', current: 'wrong password' });
  ok(t.includes('Current password is wrong') && !savedNames().length, 'the password is required');
  t = await go(admin, { BTCPAY_URL: 'https://169.254.169.254' });
  ok(t.includes('public host name') && !savedNames().length, 'an IP address as server is refused');
  t = await go(admin, { BTCPAY_URL: 'https://pay.example.com/path?x=1' });
  ok(t.includes('without a path') && !savedNames().length, 'a server address with a path or query is refused');
  t = await go(admin, { BTCPAY_URL: 'https://user:pw@pay.example.com' });
  ok(t.includes('user name and password') && !savedNames().length, 'credentials in the server address are refused');
  t = await go(admin, { BTCPAY_API_KEY: 'readonlykey' });
  ok(t.includes('is missing') && t.includes('cancreateinvoice') && !savedNames().length, 'a key without the invoice permissions fails the test');
  t = await go(admin, { BTCPAY_API_KEY: 'nopekey' });
  ok(t.includes('did not accept this API key'), 'a key the server rejects fails the test');
  t = await go(admin, { BTCPAY_STORE_ID: 'otherstore' });
  ok(t.includes('no store with this id'), 'a store id the server does not know fails the test');
  t = await go(admin, { BTCPAY_API_KEY: 'broadkey' });
  ok(t.includes('accepted the connection') && t.includes('more than Bitpify needs'), 'a key with extra permissions passes but is flagged');
  ok(t.includes('webhook pointing at this shop'), 'the test reports the webhook');
  t = await go(admin, { action: 'save', BTCPAY_WEBHOOK_SECRET: 'whsec_other_secret_1' });
  ok(t.includes('Saved and tested') && savedNames().join() === 'BTCPAY_WEBHOOK_SECRET', 'a tested change is saved (only what changed)');
  ok(sql("SELECT value v FROM integration_secrets WHERE name = 'BTCPAY_WEBHOOK_SECRET'")[0].v !== 'whsec_other_secret_1', 'it is stored encrypted');
  ok((await admin.get('/admin/settings/checkout')).text.includes('Saved here'), 'the page says the connection is saved here');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what LIKE 'Payment app connection changed: webhook secret replaced%'") && !!one("SELECT 1 x FROM cms_pii_access WHERE action = 'Changed the payment app connection'"), 'the change is in both logs');
  const logTxt = fs.readFileSync(LOG, 'utf8');
  ok(/subject="Security change[\s\S]{0,400}payment app connection of your shop was changed/.test(logTxt.slice(-20000)), 'every owner is emailed');
  ok(!logTxt.includes('whsec_other_secret_1') && !one("SELECT 1 x FROM cms_activity WHERE what LIKE '%whsec_other%'") && !one("SELECT 1 x FROM cms_pii_access WHERE subject LIKE '%whsec_other%'"), 'the new secret appears in no log');
  t = await go(admin, { action: 'save' });
  ok(t.includes('Nothing to change'), 'saving with no change says so');
  // Reset
  await admin.post('/admin/settings/checkout/btcpay/reset', { current: 'wrong password' });
  ok(savedNames().length === 1, 'resetting needs the password');
  { const n = one("SELECT COUNT(*) n FROM orders o JOIN cms_order_meta m ON m.order_id = o.id WHERE o.status = 'awaiting_payment' AND m.btcpay_invoice_id IS NOT NULL").n;
    await admin.post('/admin/settings/checkout/btcpay/reset', { current: PW });
    ok(!n || savedNames().length === 1, 'resetting with unpaid invoices open needs the confirmation box'); }
  // Authenticator step-up: with an authenticator app, saving or resetting needs a fresh code (a planted row stands for the app).
  const ownerId = one("SELECT id FROM cms_admins WHERE email = 'owner@example.com'").id;
  sql(`INSERT INTO cms_admin_totp(owner_id, secret, confirmed_at, last_step) VALUES ('${ownerId}','x',1,0)`);
  t = await go(admin, { action: 'save', BTCPAY_WEBHOOK_SECRET: 'whsec_other_secret_2' });
  ok(t.includes('6-digit code') && savedNames().length === 1 && !t.includes('Saved and tested'), 'saving needs an authenticator code when the owner has the app');
  t = await go(admin, { action: 'save', BTCPAY_WEBHOOK_SECRET: 'whsec_other_secret_2', code: '123456' });
  ok(t.includes('6-digit code') && savedNames().length === 1, 'a wrong code is refused');
  await admin.post('/admin/settings/checkout/btcpay/reset', { current: PW, ack: '1' });
  ok(savedNames().length === 1, 'resetting needs the code too');
  t = await go(admin, { action: 'test', BTCPAY_API_KEY: 'broadkey' });
  ok(t.includes('accepted the connection'), '"Test only" needs no code');
  sql(`DELETE FROM cms_admin_totp WHERE owner_id = '${ownerId}'`);
  t = await go(admin, { BTCPAY_URL: 'https://localhost.' });
  ok(t.includes('dot at the end') && true, 'a trailing dot in the server name is refused');
  await admin.post('/admin/settings/checkout/btcpay/reset', { current: PW, ack: '1' });
  ok(!savedNames().length && !(await admin.get('/admin/settings/checkout')).text.includes('Saved here'), 'resetting deletes the saved values');
  // Throttle
  sql('DELETE FROM cms_login_attempts');
  let last = '';
  for (let i = 0; i < 8; i++) last = await go(admin, { BTCPAY_API_KEY: 'readonlykey' });
  ok(last.includes('Too many tests'), 'tests are throttled');
  sql('DELETE FROM cms_login_attempts');
  ok((await visitor.get('/shop')).status === 200, 'the shop still works with the Worker configuration');
  // The saved API key never goes to a new server: a new address needs the key typed again (even for "Test only").
  t = await go(admin, { BTCPAY_URL: 'http://localhost:9911' });
  ok(t.includes('needs its API key') , 'a new server address cannot be tested with the saved API key');
  t = await go(admin, { action: 'save', BTCPAY_URL: 'http://localhost:9911', BTCPAY_API_KEY: 'testkey' });
  ok(t.includes('webhook secret entered too') && !savedNames().length, 'saving a new server address needs the webhook secret too');
  sql('DELETE FROM cms_login_attempts');
  // Invoices are bound to the connection that created them.
  const plr = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'bound@example.com' } }));
  const pl = JSON.parse(plr.text);
  ok(plr.status === 201, 'checkout for the binding test', plr.status + ' ' + plr.text.slice(0, 200));
  const inv = order(pl.orderId)?.btcpay_invoice_id;
  ok(!!inv && one(`SELECT connection c FROM order_invoices WHERE invoice_id = '${inv}'`)?.c === 'http://127.0.0.1:9911|teststore', 'a new invoice records the connection that created it');
  sql(`UPDATE order_invoices SET connection = 'https://old-btcpay.example.com|oldstore' WHERE invoice_id = '${inv}'`);
  await mock(`/_set/${inv}`, { status: 'Settled' });
  await mock(`/_webhook/${inv}`, { type: 'InvoiceSettled' });
  const bo = order(pl.orderId) ?? {};
  ok(bo.status === 'awaiting_payment' && bo.flag === 'needs_attention', 'a status from another connection never marks the order paid; it is flagged instead', `${bo.status} ${bo.flag}`);
  sql(`UPDATE order_invoices SET connection = 'http://127.0.0.1:9911|teststore' WHERE invoice_id = '${inv}'`);
  // Not connected yet (a new shop, or a saved value that can't be opened, as planted here): the shop and admin still
  // run, checkout is closed before any stock is held, and the admin says what to do.
  const refreshSecrets = () => admin.post('/admin/settings/integrations/telegram', { clear_TELEGRAM_BOT_TOKEN: '1', current: PW });
  sql("INSERT INTO integration_secrets(name, value, updated_at) VALUES ('BTCPAY_URL', 'not.sealed', 0)");
  await refreshSecrets();
  try {
    ok((await visitor.get('/shop')).status === 200, 'the shop opens without a BTCPay connection');
    const home = (await admin.get('/admin')).text;
    ok(home.includes('Payments are not connected') && home.includes('href="/admin/settings/checkout"'), 'the admin home says payments are not connected and links to the connection');
    const co = (await visitor.get('/shop/checkout')).text;
    ok(co.includes('data-payments="off"') && /id="not-taking-orders"[^>]*>This shop isn’t taking orders yet/.test(co) && /<button id="submit"[^>]*disabled/.test(co), 'checkout says the shop is not taking orders yet, and the button is off');
    const before = one('SELECT COUNT(*) n FROM orders').n;
    const closed = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'closed@example.com' } }));
    ok(closed.status === 503 && JSON.parse(closed.text).error === 'payments_not_connected' && one('SELECT COUNT(*) n FROM orders').n === before, 'an order sent anyway is refused and nothing is reserved', closed.status + ' ' + closed.text.slice(0, 120));
  } finally {
    sql("DELETE FROM integration_secrets WHERE name = 'BTCPAY_URL'");
    await refreshSecrets();
  }
  ok(!(await admin.get('/admin')).text.includes('Payments are not connected') && !(await visitor.get('/shop/checkout')).text.includes('data-payments="off"'), 'connected again, the banner and the closed notice are gone');
}

console.log('Storefront performance and best practices');
{
  const home = await visitor.get('/');
  const css = (home.text.match(/<link rel="stylesheet" href="(\/css\/store\.[a-z0-9]+\.css)"/) || [])[1];
  ok(!!css && !home.text.includes('.p-card{'), 'storefront styles come from a cacheable file, not inlined in every page');
  const cr = await fetch(W + css);
  ok(cr.status === 200 && (cr.headers.get('content-type') || '').startsWith('text/css') && /immutable/.test(cr.headers.get('cache-control') || '') && (await cr.text()).includes('.p-card'), 'the stylesheet is served with a one-year immutable cache');
  ok((await fetch(W + '/css/store.old0000.css')).status === 404, 'an old fingerprint is a 404, never stale styles under a new name');
  const adm = (await admin.get('/admin')).text;
  ok(/<link rel="stylesheet" href="\/css\/admin\.[a-z0-9]+\.css"/.test(adm), 'the admin stylesheet is a cached file too');
  ok(home.text.includes('id="theme-css"'), 'the per-shop theme variables stay inline');
  ok(/<link rel="preload" as="font" type="font\/woff2" href="\/fonts\/[a-z0-9-]+\/latin\.woff2" crossorigin="anonymous"/.test(home.text) || !/\/fonts\//.test(home.text), 'the theme font is preloaded');
  ok(home.headers.get('speculation-rules') === '"/speculationrules.json"', 'storefront pages offer speculation rules');
  const sp = await fetch(W + '/speculationrules.json');
  const rules = await sp.json();
  ok(sp.headers.get('content-type') === 'application/speculationrules+json' && rules.prefetch && !rules.prerender && JSON.stringify(rules).includes('/shop/checkout*'), 'the rules only prefetch, and never the cart, checkout, account or admin');
  ok(!(await admin.get('/admin')).headers.get('speculation-rules'), 'no speculation rules in the admin');
  ok(home.text.includes('id="main" tabindex="-1"'), 'the skip link target can take focus');
  ok(!(await visitor.get('/search')).text.includes('autofocus'), 'the search page does not steal focus');
  const shop = await visitor.get('/shop');
  const cards = shop.text.split('<a class="p-card"').slice(1).map((h) => (h.split('</a>')[0].match(/loading="(eager|lazy)"/) || [, 'none'])[1]);
  ok(cards.length > 0 && cards.slice(0, 4).every((x) => x !== 'lazy') && cards.slice(4).every((x) => x !== 'eager'), 'the first four cards load at once, the rest lazily', cards.join());
  ok((await (await fetch(W + css)).text()).includes(':focus-visible') && (await (await fetch(W + css)).text()).includes('pointer:coarse'), 'focus is always visible and touch targets are 44px on touch screens');
}

console.log('Shopper: sign in with an emailed code, return requests');
{
  sql('DELETE FROM cms_login_attempts');
  const PWc = 'coder-long-password-1';
  const reg = new Browser();
  await reg.post('/account/register', { email: 'coder@example.com', password: PWc, first_name: 'Co', last_name: 'Der' });
  await reg.post('/account/verify', { t: new URL(lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+')).searchParams.get('t'), password: PWc });
  const lastCode = () => { const m = [...fs.readFileSync(LOG, 'utf8').matchAll(/sign-in code: (\d{3}) (\d{3})/g)]; return m.length ? m[m.length - 1][1] + m[m.length - 1][2] : null; };
  ok((await new Browser().get('/account/login')).text.includes('/account/login/email'), 'the sign-in page offers an emailed code');
  const before = lastCode();
  const k = new Browser(), u = new Browser();
  const rk = await k.post('/account/login/email', { email: 'coder@example.com' });
  const ru = await u.post('/account/login/email', { email: 'nobody-at-all@example.com' });
  ok(rk.loc === ru.loc && rk.loc.startsWith('/account/login/email/code'), 'a known and an unknown address get the same reply');
  const code = lastCode();
  ok(!!code && code !== before, 'a known address gets a 6-digit code by email');
  ok((await u.post('/account/login/email/code', { code: code })).loc.startsWith('/account/login/email/code') && !u.jar.has('bp_sess'), 'the code only works in the browser that asked for it');
  ok((await new Browser().get('/account/login/email/code')).loc?.startsWith('/account/login/email'), 'without the request cookie the code page sends you back');
  await k.post('/account/login/email/code', { code: code === '000000' ? '111111' : '000000' });
  ok(!k.jar.has('bp_sess'), 'a wrong code is refused');
  r = await k.post('/account/login/email/code', { code: code.slice(0, 3) + ' ' + code.slice(3) });
  ok(k.jar.has('bp_sess') && (await k.get('/account')).status === 200, 'the right code signs in (spaces allowed)');
  const k2 = new Browser(); k2.jar.set(...[...k.jar].find(([n]) => n.includes('login_code')) ?? ['x', 'y']);
  ok(!(await k2.post('/account/login/email/code', { code })).loc?.endsWith('/account') && !k2.jar.has('bp_sess'), 'a code works once');
  // Six wrong tries burn the code.
  sql('DELETE FROM cms_login_attempts');
  const b6 = new Browser(); await b6.post('/account/login/email', { email: 'coder@example.com' });
  const c6 = lastCode();
  for (let i = 0; i < 7; i++) await b6.post('/account/login/email/code', { code: c6 === '999999' ? '888888' : '999999' });
  await b6.post('/account/login/email/code', { code: c6 });
  ok(!b6.jar.has('bp_sess'), 'after too many wrong tries even the right code no longer works');
  sql("UPDATE cms_tokens SET expires_at = 1 WHERE kind = 'cust_email_code'");
  sql('DELETE FROM cms_login_attempts');
  // Return requests
  await admin.post('/admin/orders/new', { [`qty_${RED}`]: '1', name: 'Co Der', email: 'coder@example.com', country: 'Poland', next: 'paid' });
  const oid = one(`SELECT id FROM orders WHERE buyer_email_idx = '${idx('coder@example.com')}' ORDER BY created_at DESC LIMIT 1`).id;
  ok(!(await k.get(`/account/orders/${oid}`)).text.includes('Request a return'), 'no return before the order ships');
  ok((await k.post(`/account/orders/${oid}/return`, { reason: 'damaged' })).status === 303 && !one(`SELECT 1 x FROM return_requests WHERE order_id = '${oid}'`), 'and the request is refused');
  await admin.post(`/admin/orders/${oid}/ship`, { carrier: 'usps', tracking: 'RET1' });
  ok((await k.get(`/account/orders/${oid}`)).text.includes('Request a return'), 'a shipped order offers a return request');
  await k.post(`/account/orders/${oid}/return`, { reason: 'nonsense' });
  ok(!one(`SELECT 1 x FROM return_requests WHERE order_id = '${oid}'`), 'an unknown reason is refused');
  await k.post(`/account/orders/${oid}/return`, { reason: 'damaged', note: 'Corner bent' });
  await k.post(`/account/orders/${oid}/return`, { reason: 'other' });
  ok(one(`SELECT COUNT(*) n FROM return_requests WHERE order_id = '${oid}'`).n === 1, 'one open request per order');
  ok((await k.get(`/account/orders/${oid}`)).text.includes('Return requested'), 'the shopper sees the request');
  ok((await new Browser().post(`/account/orders/${oid}/return`, { reason: 'damaged' })).loc?.startsWith('/account/login'), 'only the signed-in owner can ask');
  const ap = (await admin.get(`/admin/orders/${oid}`)).text;
  ok(ap.includes('Return requested by the buyer') && ap.includes('Corner bent'), 'staff see the request on the order');
  ok((await admin.get('/admin')).text.includes('return requests'), 'and on Home');
  const rid = one(`SELECT id FROM return_requests WHERE order_id = '${oid}'`).id;
  await admin.post(`/admin/orders/${oid}/return-requests/${rid}/close`, {});
  ok(one(`SELECT status s FROM return_requests WHERE id = ${rid}`).s === 'closed', 'staff mark it as handled');

  // Exchanges: the buyer asks, staff preview and confirm; equal value ships free, a dearer item is paid for first.
  const redQty = () => one(`SELECT qty FROM stock WHERE slug = '${RED}'`).qty;
  await k.post(`/account/orders/${oid}/return`, { reason: 'other', want: 'exchange', note: 'Another one please' });
  ok(one(`SELECT want FROM return_requests WHERE order_id = '${oid}' AND status = 'open'`)?.want === 'exchange' && (await k.get(`/account/orders/${oid}`)).text.includes('Exchange requested'), 'exchange: the buyer can ask for one');
  let xp = await admin.get(`/admin/orders/${oid}/exchange`);
  ok(xp.status === 200 && xp.text.includes('The buyer asked for an exchange') && xp.text.includes(`name="ret_${RED}"`), 'exchange: the form shows the request and the items');
  ok(/<form[^>]*\/exchange"[^>]*data-nosavebar/.test(xp.text), 'exchange: the form keeps its own two buttons (the contextual save bar would hide Confirm)');
  const want = { [`ret_${RED}`]: '1', key_0: RED, qty_0: '1', reason: 'other' };
  const redBefore = redQty();
  xp = await admin.post(`/admin/orders/${oid}/exchange`, { ...want, step: 'preview' });
  const hidden = (page) => Object.fromEntries(['expect_due', 'expect_credit', 'seen'].map((n) => [n, (page.match(new RegExp(`name="${n}" value="(\\d+)"`)) || [])[1]]));
  let h = hidden(xp.text);
  ok(h.expect_due === '0' && redQty() === redBefore, 'exchange: the preview changes nothing', JSON.stringify(h));
  for (const bad of [{ qty_0: '-1' }, { qty_0: '2', key_1: RED, qty_1: '-2' }]) {
    const xb = await admin.post(`/admin/orders/${oid}/exchange`, { ...want, ...bad, ...h, step: 'confirm' });
    ok(xb.status === 200 && redQty() === redBefore && one(`SELECT COUNT(*) n FROM order_returns WHERE order_id = '${oid}'`).n === 0, 'exchange: a negative or net-zero replacement quantity is refused', JSON.stringify(bad));
  }
  // Nothing to pay: staff can price the swap, the owner confirms it.
  await admin.post('/admin/settings/staff/add', { email: 'swaps@example.com', password: 'staff password 123', name: 'Noor', perm: ['orders'] });
  const clerk = new Browser();
  await clerk.post('/admin/login', { email: 'swaps@example.com', password: 'staff password 123' });
  await clerk.post('/admin/settings/staff/password', { current: 'staff password 123', password: 'my own new password 9' });
  let cx = await clerk.post(`/admin/orders/${oid}/exchange`, { ...want, step: 'preview' });
  ok(cx.status === 200 && cx.text.includes('The owner has to confirm this one') && !cx.text.includes('value="confirm"'), 'exchange: staff see the price, and that the owner has to confirm');
  cx = await clerk.post(`/admin/orders/${oid}/exchange`, { ...want, ...h, step: 'confirm' });
  ok(cx.status === 200 && cx.text.includes('Only the owner can confirm') && redQty() === redBefore && one(`SELECT COUNT(*) n FROM order_returns WHERE order_id = '${oid}'`).n === 0, 'exchange: staff cannot confirm an exchange with nothing to pay');
  sql("DELETE FROM cms_admins WHERE email = 'swaps@example.com'");
  let res = await admin.post(`/admin/orders/${oid}/exchange`, { ...want, ...h, step: 'confirm' });
  const nid = res.loc?.split('/').pop();
  ok(nid && nid !== oid && order(nid).status === 'paid' && order(nid).total_cents === 0 && order(nid).shipping_cents === 0 && redQty() === redBefore - 1, 'exchange: an equal swap makes a paid, free replacement and holds its stock', res.loc);
  ok(one(`SELECT status s FROM return_requests WHERE order_id = '${oid}' ORDER BY id DESC LIMIT 1`).s === 'closed', 'exchange: the request is closed');
  ok((await k.get(`/account/orders/${nid}`)).text.includes('This order replaces items you returned') && (await k.get(`/account/orders/${oid}`)).text.includes('being exchanged'), 'exchange: the buyer sees both orders linked');
  const xrow = one(`SELECT id FROM order_returns WHERE order_id = '${oid}'`).id;
  await admin.post(`/admin/orders/${oid}/exchange/${xrow}/receive`, { restock: '1' });
  await admin.post(`/admin/orders/${oid}/exchange/${xrow}/receive`, { restock: '1' });
  ok(redQty() === redBefore, 'exchange: returned items are restocked once, on receipt');
  await admin.post(`/admin/orders/${nid}/ship`, { carrier: 'usps', tracking: 'EXCH1' });
  ok(order(nid).status === 'shipped' && order(nid).tracking_number === 'EXCH1', 'exchange: the replacement ships with tracking');
  res = await admin.post(`/admin/orders/${oid}/exchange`, { ...want, ...h, step: 'confirm' });
  ok(res.status === 200 && one(`SELECT COUNT(*) n FROM order_returns WHERE order_id = '${oid}'`).n === 1, 'exchange: the same piece cannot be exchanged again');
  // Dearer: one item for two, invoiced for the difference.
  await admin.post('/admin/orders/new', { [`qty_${RED}`]: '1', name: 'Co Der', email: 'coder@example.com', country: 'Poland', next: 'paid' });
  const o2 = one(`SELECT id FROM orders WHERE buyer_email_idx = '${idx('coder@example.com')}' AND id NOT IN ('${oid}', '${nid}') ORDER BY created_at DESC LIMIT 1`).id;
  await admin.post(`/admin/orders/${o2}/ship`, { carrier: 'usps', tracking: 'RET2' });
  const two = { ...want, qty_0: '2' };
  h = hidden((await admin.post(`/admin/orders/${o2}/exchange`, { ...two, step: 'preview' })).text);
  res = await admin.post(`/admin/orders/${o2}/exchange`, { ...two, ...h, step: 'confirm' });
  const did = res.loc?.split('/').pop();
  const d = order(did);
  ok(Number(h.expect_due) > 0 && d.status === 'awaiting_payment' && d.total_cents === Number(h.expect_due) && d.invoice_total_cents === d.total_cents && !!d.btcpay_invoice_id, 'exchange: a dearer replacement is invoiced for the difference only', JSON.stringify(d));
  await admin.post(`/admin/orders/${did}/ship`, { carrier: 'usps', tracking: 'NOPE' });
  ok(order(did).status === 'awaiting_payment', 'exchange: it cannot ship before the difference is paid');
  ok((await admin.get(`/admin/orders/${did}/edit`)).status === 303, 'exchange: a replacement order is not editable');
}

console.log('Admin feedback: toasts, banner tones, field errors, layout');
{
  const keep = { name: one("SELECT value v FROM cms_settings WHERE key = 'store_name'")?.v ?? 'Example', email: one("SELECT value v FROM cms_settings WHERE key = 'contact_email'")?.v ?? 'hello@example.com' };
  const gen = (o = {}) => ({ store_name: keep.name, contact_email: keep.email, store_description: '', time_zone: 'UTC', low_stock_threshold: '5', ...o });
  let x = await admin.follow(await admin.post('/admin/settings/general', gen()));
  ok(x.text.includes('class="toast-pop"') && x.text.includes('>Saved.<') && !x.text.includes('banner-ok'), 'a short success is a toast, not a banner');
  x = await admin.follow(await admin.post('/admin/settings/general', gen({ contact_email: 'not-an-email' })));
  ok(/class="toast banner banner-err"[^>]*data-field="contact_email"/.test(x.text), 'a field error names its field (shown under it by the admin script)');
  x = await admin.get('/admin/settings/general');
  ok(x.text.includes('class="set-sec"') && x.text.includes('class="set-about"'), 'settings pages use the annotated two-column layout');
  ok(fs.readFileSync(new URL('../src/routes/admin/index.tsx', import.meta.url), 'utf8').includes('<Banner tone="warn" title="Email is not set up.">') && fs.readFileSync(new URL('../src/routes/admin/shipping.tsx', import.meta.url), 'utf8').includes('<Banner tone="warn"'), 'system notices (email not set up, no shipping zones) are warnings, not errors');
  ok((await admin.get('/admin/orders?tab=attention&q=zzzz-nothing')).text.includes('Create order') , 'an empty list offers its primary action');
  const js = fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8');
  ok(js.includes('[data-toast-pop]') && js.includes("'.banner[data-field]'") && js.includes('[data-notice]'), 'the admin script handles toasts, field errors and dismissible notices');
  // Flash cookie: only same-site next steps and known field names survive.
  const fb = new Browser(); fb.jar.set('bp_flash', encodeURIComponent(JSON.stringify({ kind: 'info', msg: 'Hello there, this is a long message', cta: { label: 'Go', href: '//evil.example' }, field: 'a b' })));
  const fr = await fb.get('/account/login');
  ok(!fr.text.includes('evil.example'), 'a cross-site next-step link in the message cookie is dropped');
}

console.log('Subscriptions');
{
  const tick = async () => { await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500); };
  sql('DELETE FROM cms_login_attempts');
  sql('UPDATE discounts SET active = 0'); // codes and automatic discounts are tested above
  const SUB = WHITE;
  sql(`UPDATE stock SET qty = 40 WHERE slug = '${SUB}'`);
  const price = one(`SELECT price_cents p FROM products WHERE slug = '${SUB}'`).p;
  // Staff add plans on the product page.
  let x = await admin.post(`/admin/products/${SUB}/plans`, { interval: 'month', interval_count: '1', discount_pct: '10' });
  ok(x.status === 303 && one(`SELECT COUNT(*) n FROM subscription_plans WHERE product_slug = '${SUB}' AND active = 1`).n === 1, 'staff add a "subscribe and save" plan to a product');
  await admin.post(`/admin/products/${SUB}/plans`, { interval: 'month', interval_count: '1', discount_pct: '5' });
  ok(one(`SELECT COUNT(*) n FROM subscription_plans WHERE product_slug = '${SUB}' AND active = 1`).n === 1, 'the same schedule twice is refused');
  x = await admin.follow(await admin.post(`/admin/products/${SUB}/plans`, { interval: 'week', interval_count: '0' }));
  ok(/banner-err"[^>]*data-field="interval_count"/.test(x.text), 'a bad plan names the field to fix');
  await admin.post(`/admin/products/${SUB}/plans`, { interval: 'week', interval_count: '2', discount_pct: '' });
  const plan = one(`SELECT id FROM subscription_plans WHERE product_slug = '${SUB}' AND interval = 'month'`).id;
  const plan2 = one(`SELECT id FROM subscription_plans WHERE product_slug = '${SUB}' AND interval = 'week'`).id;
  x = await admin.get(`/admin/products/${SUB}`);
  ok(x.text.includes('Purchase options') && x.text.includes('Every month, save 10%') && x.text.includes('Every 2 weeks'), 'the product page lists its plans');
  // Storefront
  x = await new Browser().get(`/shop/${SUB}`);
  ok(x.text.includes('name="purchase"') && x.text.includes('data-plan-label="Every month, save 10%"') && x.text.includes('Subscribing needs an account'), 'the product page offers one-time or subscribe, and says subscribing needs an account');
  const pv = JSON.parse((await new Browser().req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: SUB, qty: 2, plan }] } })).text);
  ok(pv.subscriptionCents === Math.floor(price * 2 * 10 / 100) && pv.discountCents === pv.subscriptionCents, 'the cart preview prices the subscription saving', JSON.stringify(pv));
  const subLine = (o = {}) => shopOrder({ lines: [{ slug: SUB, qty: 2, plan }], buyer: { name: 'Sub Scriber', email: 'subscriber@example.com', country: 'Germany', address: '2 Ring', city: 'Berlin', postalCode: '10115', phone: '+49 30 2' }, ...o });
  x = await new Browser().req('POST', '/api/cms/orders', { json: subLine(), origin: W });
  ok(x.status === 403 && x.text.includes('subscription_needs_account'), 'a guest cannot subscribe');
  const PWs = 'subscriber-long-password-1';
  const sb = new Browser();
  await sb.post('/account/register', { email: 'subscriber@example.com', password: PWs, first_name: 'Sub', last_name: 'Scriber' });
  await sb.post('/account/verify', { t: new URL(lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+')).searchParams.get('t'), password: PWs });
  x = await sb.req('POST', '/api/cms/orders', { json: subLine({ lines: [{ slug: RED, qty: 1, plan }] }), origin: W });
  ok(x.status === 400 && x.text.includes('lines.plan'), "a plan can't be used on another product");
  x = await sb.req('POST', '/api/cms/orders', { json: subLine(), origin: W });
  const first = JSON.parse(x.text).orderId;
  const fo = first ? order(first) : null;
  ok(x.status === 201 && fo && fo.discount_cents === Math.floor(price * 2 * 10 / 100) && fo.discount_title === 'Subscribe and save', 'a signed-in shopper subscribes at checkout; the order carries the saving', x.text);
  let sub = one(`SELECT * FROM subscriptions WHERE origin_order_id = '${first}'`);
  ok(sub && sub.status === 'pending' && sub.pii && !sub.pii.includes('2 Ring') && sub.discount_pct === 10 && sub.quantity === 2, 'the subscription waits for the first payment; its address is sealed');
  ok((await sb.get('/account/subscriptions')).text.includes('Waiting for the first payment'), 'the shopper sees it in their account');
  await admin.post('/admin/settings/webhooks/new', { url: 'https://hooks.example.com/subs', current: 'correct horse battery' });
  await admin.post(`/admin/orders/${first}/mark-paid`, {});
  sub = one(`SELECT * FROM subscriptions WHERE id = '${sub.id}'`);
  const month = 28 * 86400_000;
  ok(sub.status === 'active' && sub.next_at > Date.now() + month, 'paying the first order starts it; the next renewal is a month out');
  // Plans are copied: removing the plan doesn't touch the subscription.
  await admin.post(`/admin/products/${SUB}/plans/${plan}/archive`, {});
  ok(one(`SELECT active a FROM subscription_plans WHERE id = ${plan}`).a === 0 && !(await new Browser().get(`/shop/${SUB}`)).text.includes('save 10%'), 'a removed plan leaves the shop');
  // Skip: the due date passes without an order.
  await sb.post(`/account/subscriptions/${sub.id}/skip`, {});
  sql(`UPDATE subscriptions SET next_at = ${Date.now() - 1000} WHERE id = '${sub.id}'`);
  await tick();
  sub = one(`SELECT * FROM subscriptions WHERE id = '${sub.id}'`);
  ok(sub.cycles === 0 && sub.skip_next === 0 && sub.next_at > Date.now() + month - 86400_000, 'a skipped delivery makes no order and moves the date on');
  // Renewal: a new order, invoiced and emailed.
  sql(`UPDATE subscriptions SET next_at = ${Date.now() - 1000} WHERE id = '${sub.id}'`);
  await tick(); await tick();
  sub = one(`SELECT * FROM subscriptions WHERE id = '${sub.id}'`);
  const ro = sub.last_order_id !== first ? order(sub.last_order_id) : null;
  ok(sub.cycles === 1 && ro && ro.status === 'awaiting_payment' && ro.btcpay_invoice_id && ro.discount_cents === Math.floor(price * 2 * 10 / 100), 'when due, a renewal order is made at the subscribed price and invoiced', JSON.stringify(ro));
  ok(one(`SELECT COUNT(*) n FROM subscription_orders WHERE subscription_id = '${sub.id}'`).n === 2, 'each order is recorded once per cycle');
  ok(one(`SELECT customer_id c FROM cms_order_meta WHERE order_id = '${ro.id}'`)?.c === sub.customer_id, "the renewal is in the shopper's order history");
  ok((await sb.get('/account/subscriptions')).text.includes('Pay renewal'), 'the shopper can pay the open renewal from their account');
  x = await sb.post(`/account/subscriptions/${sub.id}/pay`, {});
  ok(x.status === 303 && /^https?:\/\//.test(x.loc || ''), 'Pay renewal opens the invoice', x.loc);
  // Unpaid past the grace: the order expires and the subscription pauses.
  sql(`UPDATE subscriptions SET last_order_at = ${Date.now() - 4 * 86400_000} WHERE id = '${sub.id}'`);
  await tick();
  ok(one(`SELECT reminded r FROM subscriptions WHERE id = '${sub.id}'`).r === 1, 'one reminder after 3 days');
  sql(`UPDATE subscriptions SET last_order_at = ${Date.now() - 8 * 86400_000} WHERE id = '${sub.id}'`);
  await tick();
  sub = one(`SELECT * FROM subscriptions WHERE id = '${sub.id}'`);
  ok(sub.status === 'paused' && sub.pause_reason === 'unpaid' && order(ro.id).status === 'expired', 'after 7 days unpaid, the renewal expires (stock back) and the subscription pauses');
  ok((await sb.get('/account/subscriptions')).text.includes('Paused: a renewal wasn’t paid'), 'the shopper sees why');
  // Resume: renews straight away (its date is past).
  await sb.post(`/account/subscriptions/${sub.id}/resume`, {});
  await tick();
  sub = one(`SELECT * FROM subscriptions WHERE id = '${sub.id}'`);
  ok(sub.status === 'active' && sub.cycles === 2 && order(sub.last_order_id).status === 'awaiting_payment', 'resuming makes the missed renewal');
  await admin.post(`/admin/orders/${sub.last_order_id}/mark-paid`, {});
  // Ownership and staff
  const stranger = new Browser();
  sql('DELETE FROM cms_login_attempts');
  await stranger.post('/account/register', { email: 'stranger@example.com', password: 'stranger-long-password-1', first_name: 'S', last_name: 'T' });
  await stranger.post('/account/verify', { t: new URL(lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+')).searchParams.get('t'), password: 'stranger-long-password-1' });
  const sx = await stranger.post(`/account/subscriptions/${sub.id}/cancel`, {});
  ok(stranger.jar.has('bp_sess') && sx.status === 404 && one(`SELECT status s FROM subscriptions WHERE id = '${sub.id}'`).s === 'active', "another shopper can't touch it", `${sx.status} ${sx.loc}`);
  x = await admin.get('/admin/subscriptions');
  ok(x.text.includes(sub.id) && x.text.includes('Every month'), 'staff see subscriptions');
  x = await admin.get(`/admin/subscriptions/${sub.id}`);
  ok(x.text.includes('2 Ring') && x.text.includes('Renewal 2') && x.text.includes('First order'), 'the detail page shows the delivery address and every order');
  ok(one(`SELECT COUNT(*) n FROM cms_pii_access WHERE action = 'Viewed subscription' AND subject = '${sub.id}'`).n >= 1, 'viewing the address is logged');
  await admin.post(`/admin/subscriptions/${sub.id}/pause`, {});
  ok(one(`SELECT status s, pause_reason r FROM subscriptions WHERE id = '${sub.id}'`).r === 'staff', 'staff can pause it');
  await sb.post(`/account/subscriptions/${sub.id}/resume`, {});
  ok(one(`SELECT status s FROM subscriptions WHERE id = '${sub.id}'`).s === 'paused', "the shopper can't resume what the shop paused");
  await sb.post(`/account/subscriptions/${sub.id}/cancel`, {});
  sub = one(`SELECT * FROM subscriptions WHERE id = '${sub.id}'`);
  ok(sub.status === 'cancelled' && sub.pii === null && sub.next_at === null, 'cancelling ends it and erases its address');
  {
    const ev = (name) => sql(`SELECT payload FROM webhook_deliveries WHERE event = '${name}'`).map((d) => JSON.parse(d.payload));
    const started = ev('subscription.started'), ended = ev('subscription.cancelled');
    ok(started.some((e) => e.data.subscription.id === sub.id && e.data.subscription.status === 'active' && e.data.subscription.origin_order === first), 'webhooks: paying the first order queues subscription.started');
    ok(ended.some((e) => e.data.subscription.id === sub.id && e.data.subscription.status === 'cancelled'), 'webhooks: cancelling queues subscription.cancelled');
    ok(!sql("SELECT payload FROM webhook_deliveries WHERE event LIKE 'subscription.%'").some((d) => /Ring|@example|Hauptstrasse|sub\.buyer/i.test(d.payload)), 'webhooks: subscription events carry no address or email');
    sql('DELETE FROM webhook_deliveries'); sql('DELETE FROM webhook_endpoints');
  }
  // A second subscription ends with the account.
  x = await sb.req('POST', '/api/cms/orders', { json: subLine({ lines: [{ slug: SUB, qty: 1, plan: plan2 }] }), origin: W });
  const s2 = one(`SELECT id FROM subscriptions WHERE origin_order_id = '${JSON.parse(x.text).orderId}'`);
  ok(!!s2, 'a two-weekly plan works too');
  await sb.post('/account/delete', { current: PWs });
  ok(one(`SELECT status s, pii FROM subscriptions WHERE id = '${s2.id}'`).s === 'cancelled' && one(`SELECT pii FROM subscriptions WHERE id = '${s2.id}'`).pii === null, 'deleting the account cancels its subscriptions and erases their address');
  // An unpaid first order: the pending subscription never starts.
  sql('DELETE FROM cms_login_attempts');
}

console.log('Bitpify Email');
{
  const tick = async () => { await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500); };
  sql('DELETE FROM cms_login_attempts');
  const log = () => fs.readFileSync(LOG, 'utf8');
  const subscribeConfirmed = async (email) => {
    const b = new Browser();
    await b.post('/api/cms/newsletter', { email }, { headers: { referer: 'http://127.0.0.1:8787/account' } });
    const u = lastLink('http://localhost:8787/account/newsletter/confirm\\?t=[\\w-]+');
    await b.post('/account/newsletter/confirm', { t: new URL(u).searchParams.get('t') });
  };
  // Templates
  let x = await admin.get('/admin/newsletter/campaigns/new');
  ok(x.text.includes('New drop') && x.text.includes('Discount offer') && x.text.includes('Use template'), 'a new campaign starts from a template');
  x = await admin.post('/admin/newsletter/campaigns/new', { template: 'drop' });
  const cid = x.loc.split('/').pop();
  let cp = one(`SELECT * FROM cms_campaigns WHERE id = '${cid}'`);
  ok(cp && cp.subject === 'Just dropped' && JSON.parse(cp.blocks).map((b) => b.t).join() === 'heading,text,product,button', 'the template fills subject, preview text and blocks');
  // Editor: fields, add, move, remove
  const form = (blocks, extra = {}) => {
    const f = { subject: 'Silver is back', preheader: 'Only 40 bars', segment_id: '', utm: '1', ...extra };
    blocks.forEach((b, i) => { for (const [k, v] of Object.entries(b)) f[`b${i}.${k}`] = v; });
    return f;
  };
  const base3 = [{ t: 'heading', text: 'Back in stock' }, { t: 'text', text: 'Hi **all**\n\n[See it](/shop) [x](javascript:alert(1))' }, { t: 'product', slug: WHITE }];
  await admin.post(`/admin/newsletter/campaigns/${cid}`, form(base3, { op: 'add:button' }));
  cp = one(`SELECT * FROM cms_campaigns WHERE id = '${cid}'`);
  ok(cp.subject === 'Silver is back' && cp.preheader === 'Only 40 bars' && JSON.parse(cp.blocks).length === 4 && JSON.parse(cp.blocks)[3].t === 'button', 'saving keeps the fields and adds a block');
  await admin.post(`/admin/newsletter/campaigns/${cid}`, form([...base3, { t: 'button', label: 'Shop silver', href: '/shop' }], { op: 'up:3' }));
  ok(JSON.parse(one(`SELECT blocks FROM cms_campaigns WHERE id = '${cid}'`).blocks).map((b) => b.t).join() === 'heading,text,button,product', 'blocks move');
  await admin.post(`/admin/newsletter/campaigns/${cid}`, form([...base3, { t: 'divider' }], { op: 'remove:3' }));
  ok(JSON.parse(one(`SELECT blocks FROM cms_campaigns WHERE id = '${cid}'`).blocks).length === 3, 'and are removed');
  x = await admin.get(`/admin/newsletter/campaigns/${cid}`);
  const wName = one(`SELECT name FROM products WHERE slug = '${WHITE}'`).name;
  const canvas = x.text.slice(x.text.indexOf('class="email-canvas"'), x.text.indexOf('id="test-email"'));
  ok(canvas.includes(wName) && canvas.includes('See it') && !canvas.includes('javascript:') && x.text.includes('Only 40 bars'), 'the preview shows the product and preview text, without unsafe links');
  // Test send
  await admin.post(`/admin/newsletter/campaigns/${cid}/test`, { email: 'owner@example.com' });
  ok(/\[mail:dev\] to=owner@example\.com subject="\[TEST\] Silver is back"/.test(log()), 'a test goes to the given address');
  // Scheduling
  await admin.post(`/admin/newsletter/campaigns/${cid}/schedule`, { when: '2020-01-01T10:00' });
  ok(one(`SELECT scheduled_at s FROM cms_campaigns WHERE id = '${cid}'`).s === null, 'a time in the past is refused');
  const later = new Date(Date.now() + 2 * 86400_000);
  const pad = (n) => String(n).padStart(2, '0');
  await admin.post(`/admin/newsletter/campaigns/${cid}/schedule`, { when: `${later.getUTCFullYear()}-${pad(later.getUTCMonth() + 1)}-${pad(later.getUTCDate())}T10:00` });
  ok(one(`SELECT scheduled_at s FROM cms_campaigns WHERE id = '${cid}'`).s > Date.now(), 'a campaign can be scheduled');
  ok((await admin.get('/admin/newsletter')).text.includes('Scheduled'), 'the list shows it as scheduled');
  await tick();
  ok(one(`SELECT status s FROM cms_campaigns WHERE id = '${cid}'`).s === 'draft', 'it waits for its time');
  sql(`UPDATE cms_campaigns SET scheduled_at = ${Date.now() - 1000} WHERE id = '${cid}'`);
  for (let i = 0; i < 4 && one(`SELECT status s FROM cms_campaigns WHERE id = '${cid}'`).s !== 'sent'; i++) await tick();
  cp = one(`SELECT * FROM cms_campaigns WHERE id = '${cid}'`);
  ok(cp.status === 'sent' && cp.scheduled_at === null && cp.total > 0, 'at its time the cron sends it', JSON.stringify({ s: cp.status, t: cp.total }));
  ok(cp.rendered_html.includes(`/email/c/${cid}/`) && !cp.rendered_html.includes('href="http://localhost:8787/shop"'), 'every link in the sent email goes through the click counter');
  const links = sql(`SELECT * FROM cms_email_links WHERE owner = 'c:${cid}' ORDER BY id`);
  ok(links.length === 2 && links.every((l) => l.url.includes('utm_source=bitpify') && l.url.includes('utm_campaign=silver-is-back')), 'shop links carry UTM tags', JSON.stringify(links));
  // Clicks
  const shopLinkId = links.find((l) => l.url.includes('/shop?')).id;
  let ck = await fetch(`${W}/email/c/${cid}/${shopLinkId}`, { redirect: 'manual' });
  ok(ck.status === 302 && ck.headers.get('location').includes('/shop?utm_source=bitpify'), 'a click redirects to the page');
  await fetch(`${W}/email/c/${cid}/${shopLinkId}`, { redirect: 'manual' });
  ok(one(`SELECT clicks FROM cms_email_links WHERE owner = 'c:${cid}' AND id = ${shopLinkId}`).clicks === 2, 'and is counted');
  ck = await fetch(`${W}/email/c/${cid}/999`, { redirect: 'manual' });
  ok(ck.status === 302 && ck.headers.get('location') === '/', 'an unknown link goes to the home page (no open redirect)');
  x = await admin.get(`/admin/newsletter/campaigns/${cid}`);
  ok(x.text.includes('Clicks by link') && x.text.includes('See it') && x.text.includes('record who clicked'), 'the report shows clicks per link, and says nobody is tracked');
  x = await admin.post(`/admin/newsletter/campaigns/${cid}/duplicate`, {});
  ok(one(`SELECT COUNT(*) n FROM cms_campaigns WHERE subject = 'Silver is back' AND status = 'draft'`).n === 1, 'a sent campaign can be duplicated into a new draft');
  // Automations
  x = await admin.get('/admin/newsletter?tab=automations');
  ok(x.text.includes('Welcome new subscribers') && x.text.includes('Win back past customers'), 'two automations are offered, off by default');
  await subscribeConfirmed('before-welcome@example.com');
  await admin.post('/admin/newsletter/automations/welcome', { subject: 'Welcome to the club', preheader: 'Hi', 'b0.t': 'text', 'b0.text': 'Glad you are here.', op: 'save' });
  await admin.post('/admin/newsletter/automations/welcome/toggle', {});
  ok(one("SELECT enabled e FROM cms_email_automations WHERE key = 'welcome'").e === 1, 'the welcome email can be turned on');
  await subscribeConfirmed('welcome-me@example.com');
  await tick();
  const wl = log();
  ok(/to=welcome-me@example\.com subject="Welcome to the club"/.test(wl) && !/to=before-welcome@example\.com subject="Welcome to the club"/.test(wl), 'new subscribers get it; earlier ones do not');
  await tick();
  ok((log().match(/to=welcome-me@example\.com subject="Welcome to the club"/g) ?? []).length === 1, 'nobody gets it twice');
  x = await admin.post('/admin/newsletter/automations/winback', { subject: 'Miss you', days: '5', op: 'save' });
  ok(one("SELECT days d FROM cms_email_automations WHERE key = 'winback'").d === 90, 'win-back days must be 14 to 730');
  ok((await admin.post('/admin/newsletter/automations/nope', { subject: 'x' })).status === 404, 'only the two automations exist');
  // Bounce protection (Resend webhook)
  ok((await fetch(`${W}/api/cms/email/webhook`, { method: 'POST', body: '{}' })).status === 404, 'without a signing secret the webhook is off');
  const key = crypto.randomBytes(24);
  await admin.post('/admin/settings/integrations/email', { RESEND_WEBHOOK_SECRET: `whsec_${key.toString('base64')}`, current: 'correct horse battery' });
  ok(one("SELECT COUNT(*) n FROM integration_secrets WHERE name = 'RESEND_WEBHOOK_SECRET'").n === 1, 'the signing secret is saved in Settings');
  const hook = async (ev, sign = true, ts = Math.floor(Date.now() / 1000)) => {
    const body = JSON.stringify(ev);
    const sig = crypto.createHmac('sha256', key).update(`msg_${ts}.${ts}.${body}`).digest('base64');
    return fetch(`${W}/api/cms/email/webhook`, { method: 'POST', body, headers: { 'svix-id': `msg_${ts}`, 'svix-timestamp': String(ts), 'svix-signature': `v1,${sign ? sig : 'AAAA' + sig.slice(4)}` } });
  };
  let h = await hook({ type: 'email.bounced', data: { to: ['welcome-me@example.com'], bounce: { type: 'Permanent' } } }, false);
  ok(h.status === 401 && one(`SELECT status s FROM cms_subscribers WHERE email = '${idx('welcome-me@example.com')}'`).s === 'subscribed', 'a forged event is refused');
  h = await hook({ type: 'email.bounced', data: { to: ['welcome-me@example.com'], bounce: { type: 'Permanent' } } }, true, Math.floor(Date.now() / 1000) - 3600);
  ok(h.status === 401, 'an old (replayed) event is refused');
  h = await hook({ type: 'email.bounced', data: { to: ['Fan <welcome-me@example.com>'], bounce: { type: 'Permanent' } } });
  let row = one(`SELECT status s, suppressed x FROM cms_subscribers WHERE email = '${idx('welcome-me@example.com')}'`);
  ok(h.status === 204 && row.s === 'unsubscribed' && row.x === 'bounce', 'a hard bounce unsubscribes the address');
  await hook({ type: 'email.bounced', data: { to: ['before-welcome@example.com'], bounce: { type: 'Transient' } } });
  ok(one(`SELECT status s FROM cms_subscribers WHERE email = '${idx('before-welcome@example.com')}'`).s === 'subscribed', 'a temporary bounce does not');
  await hook({ type: 'email.complained', data: { to: ['before-welcome@example.com'] } });
  ok(one(`SELECT suppressed x FROM cms_subscribers WHERE email = '${idx('before-welcome@example.com')}'`).x === 'complaint', 'a spam complaint unsubscribes too');
  ok((await admin.get('/admin/newsletter?tab=subscribers')).text.includes('Marked as spam'), 'staff see why');
  sql("DELETE FROM cms_tokens WHERE kind = 'nl_confirm'"); // one confirmation email per address per day
  await subscribeConfirmed('welcome-me@example.com');
  ok(one(`SELECT status s, suppressed x FROM cms_subscribers WHERE email = '${idx('welcome-me@example.com')}'`).x === null, 'confirming again clears it');
  await admin.post('/admin/settings/integrations/email', { clear_RESEND_WEBHOOK_SECRET: '1', current: 'correct horse battery' });
  await admin.post('/admin/newsletter/automations/welcome/toggle', {});
}

console.log('Settings layout and kept input');
{
  for (const [path, title] of [['/admin/settings/checkout', 'Payment app'], ['/admin/settings/notifications', 'Email sender'], ['/admin/settings/staff', 'Your passkeys'], ['/admin/settings/privacy', 'Unpaid order requests'], ['/admin/settings/taxes', 'VAT rates'], ['/admin/settings/emails', 'Invoice'], ['/admin/settings/policies', 'Refund policy']]) {
    const x = await admin.get(path);
    ok(x.status === 200 && /class="set-sec"[^>]*>\s*<div class="set-about"><h2[^>]*>/.test(x.text) && x.text.includes(`>${title}</h2>`), `annotated layout: ${path}`);
  }
  const staffId = one("SELECT id FROM cms_admins WHERE role = 'staff' LIMIT 1")?.id;
  if (staffId) ok((await admin.get(`/admin/settings/staff/${staffId}`)).text.includes('class="set-sec"'), "a staff member's access page is annotated too");
  const js = (await new Browser().get(`/js/admin.js`)).text;
  ok(js.includes("'bp-typed'") && /password\|hidden\|file/.test(js) && js.includes('.banner-err'), 'admin forms keep typed values after an error, never passwords or hidden fields');
}

console.log('Admin password recovery (no Cloudflare)');
{
  sql('DELETE FROM cms_login_attempts');
  ok((await new Browser().get('/admin/login')).text.includes('/admin/login/forgot'), 'the admin login links to "Forgot your password?"');
  const f0 = await new Browser().get('/admin/login/forgot'); ok(f0.status === 200, 'the forgot page opens'); strictCsp(f0, '/admin/login/forgot');
  // A throwaway staff member who has a passkey, an authenticator app and a session.
  await admin.post('/admin/settings/staff/add', { email: 'recover@example.com', name: 'Rec', password: 'first password 123', perm: ['orders'] });
  const rid = one("SELECT id FROM cms_admins WHERE email = 'recover@example.com'").id;
  sql(`INSERT INTO cms_admin_passkeys(id, admin_id, public_key, counter, transports, name, created_at) VALUES ('pk-rec','${rid}','x',0,'','Phone',1)`);
  sql(`INSERT INTO cms_admin_totp(owner_id, secret, confirmed_at, last_step) VALUES ('${rid}','x',1,0)`);
  const rb = new Browser();
  await rb.post('/admin/login', { email: 'recover@example.com', password: 'first password 123' });
  // Same reply and same work for a staff address and an unknown one.
  const k1 = new Browser(), k2 = new Browser();
  const fk = await k1.follow(await k1.post('/admin/login/forgot', { email: 'recover@example.com' }));
  const fu = await k2.follow(await k2.post('/admin/login/forgot', { email: 'nobody-here@example.com' }));
  ok(flashOf(fk.text) === flashOf(fu.text) && one("SELECT COUNT(*) n FROM cms_tokens WHERE kind = 'admin_reset_noop'").n >= 1, 'the forgot-password reply and work are the same for an unknown address');
  const link = lastLink('http://localhost:8787/admin/login/reset/[\\w-]+');
  ok(!!link && /subject="Reset your/.test(fs.readFileSync(LOG, 'utf8').split('\n').filter((l) => l.includes('to=recover@example.com')).pop() || ''), 'a known staff address gets the reset email');
  const rp = pathOf(link);
  ok((await new Browser().get(rp)).status === 200, 'the link opens the new-password form');
  let x = await new Browser().post(rp, { password: 'short' });
  ok(x.loc === rp, 'a short password is refused');
  x = await new Browser().post(rp, { password: 'a brand new passphrase 77' });
  ok(x.loc === '/admin/login', 'a valid new password is saved');
  ok(one(`SELECT COUNT(*) n FROM cms_admin_passkeys WHERE admin_id = '${rid}'`).n === 0, 'a reset removes the passkeys…');
  ok(one(`SELECT COUNT(*) n FROM cms_admin_totp WHERE owner_id = '${rid}'`).n === 1, '…but keeps the authenticator app (the inbox is not a second factor)');
  ok(one(`SELECT COUNT(*) n FROM cms_sessions WHERE kind = 'admin' AND subject_id = '${rid}'`).n === 0, '…and signs the account out everywhere');
  ok((await rb.get('/admin')).loc === '/admin/login', 'the old browser is signed out');
  ok((await new Browser().post(rp, { password: 'another passphrase 88' })).loc === '/admin/login/forgot', 'the link works once');
  const old = new Browser(); await old.post('/admin/login', { email: 'recover@example.com', password: 'first password 123' });
  ok(!old.jar.has('bp_admin') && !(await old.get('/admin/login/code')).text.includes('Enter your code'), 'the old password no longer works');
  const nw = new Browser(); r = await nw.post('/admin/login', { email: 'recover@example.com', password: 'a brand new passphrase 77' });
  ok(r.loc === '/admin/login/code', 'the new password still asks for a code');
  ok(!!one("SELECT 1 x FROM cms_pii_access WHERE action = 'Password reset by email link'"), 'the reset is in the access log');
  ok((await new Browser().get('/admin/login/reset/not-a-real-token')).loc === '/admin/login/forgot', 'a made-up link is refused');
  // Expired link
  await new Browser().post('/admin/login/forgot', { email: 'recover@example.com' });
  const l2 = lastLink('http://localhost:8787/admin/login/reset/[\\w-]+');
  sql("UPDATE cms_tokens SET expires_at = 1 WHERE kind = 'admin_reset'");
  ok((await new Browser().get(pathOf(l2))).loc === '/admin/login/forgot', 'an expired link is refused');
  // Throttle: 5 per 15 minutes per address.
  sql('DELETE FROM cms_login_attempts');
  for (let i = 0; i < 9; i++) await new Browser().post('/admin/login/forgot', { email: 'recover@example.com' });
  ok(one("SELECT COUNT(*) n FROM cms_tokens WHERE kind = 'admin_reset' AND expires_at > " + Date.now()).n === 6, 'asking again and again is throttled');
  // Owner: send a link / reset two-step for staff
  sql('DELETE FROM cms_login_attempts');
  const mark = fs.readFileSync(LOG, 'utf8').length;
  const deny = staff;
  ok((await deny.post(`/admin/settings/staff/${rid}/reset-link`, {})).status === 403, 'only the owner can send a staff reset link');
  ok((await deny.post(`/admin/settings/staff/${rid}/reset-2fa`, {})).status === 403, 'only the owner can reset someone\'s two-step');
  await admin.post(`/admin/settings/staff/${rid}/reset-link`, {});
  ok(/to=recover@example\.com subject="Choose a new password[\s\S]*\/admin\/login\/reset\//.test(fs.readFileSync(LOG, 'utf8').slice(mark)), 'the owner can email a staff member a reset link');
  await admin.post(`/admin/settings/staff/${rid}/reset-2fa`, {});
  ok(one(`SELECT COUNT(*) n FROM cms_admin_totp WHERE owner_id = '${rid}'`).n === 0, 'the owner can clear a locked-out staff member\'s two-step');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what LIKE 'Reset two-step%'") || !!one("SELECT 1 x FROM cms_pii_access WHERE action LIKE 'Reset two-step%'"), 'it is logged');
  ok((await admin.post('/admin/settings/staff/not-an-id/reset-link', {})).status === 404, 'an unknown staff id is a 404');
  sql(`DELETE FROM cms_admins WHERE id = '${rid}'`);
  sql("DELETE FROM cms_tokens WHERE kind LIKE 'admin_reset%'");
}

await admin.post(`/admin/settings/staff/${samId}`, { perm: ['theme'] });
for (const p of ['/account/login', '/account/register', '/account/reset']) { const x = await new Browser().get(p); ok(x.status === 200, `GET ${p}`); strictCsp(x, p); }
for (const p of ['/account', '/account/subscriptions', '/account/addresses', '/account/profile', '/account/newsletter']) { const x = await rb.get(p); ok(x.status === 200, `GET ${p} (signed in)`); strictCsp(x, p); }
for (const p of ['/admin/login', '/blogs/news', '/policies/refund-policy', '/pages/about-us']) strictCsp(await (p.startsWith('/admin') ? new Browser() : visitor).get(p), p);
cspCheck('account, sign-in and content pages');

console.log('Accessibility (axe-core over every page: WCAG 2.0/2.1/2.2 A and AA)');
// jsdom runs the DOM rules (labels, landmarks, aria, structure). Contrast and
// focus visuals need a real browser; those are the manual part of the pass.
const axeSource = fs.readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const { JSDOM, VirtualConsole } = await import('jsdom');
const silence = () => new VirtualConsole();
console.log('Admin save bar');
{
  const { JSDOM: SBDOM, VirtualConsole: SBVC } = await import('jsdom');
  const page = await admin.get('/admin/collections/new');
  const dom = new SBDOM(page.text, { url: `${W}/admin/collections/new`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new SBVC() });
  const w = dom.window, d = w.document;
  w.eval(fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8'));
  const bar = d.querySelector('.ctx-save');
  ok(d.documentElement.classList.contains('has-savebar') && bar && bar.hidden, 'save bar: present but hidden until something changes');
  ok(!!d.querySelector('form .save-bar button[type=submit]'), 'save bar: the normal Save button stays in the page (no-JS fallback)');
  const field = d.querySelector('form input[type=text]');
  const form = field.closest('form');
  const typeInto = (v) => { field.value = v; field.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const original = field.value;
  typeInto('x');
  ok(!bar.hidden && bar.textContent.includes('Unsaved changes') && bar.querySelector('[data-ctx-save]').textContent === d.querySelector('.save-bar button[type=submit]').textContent, 'save bar: a change shows "Unsaved changes" with the form\'s own button label');
  ok(bar.getAttribute('role') === 'region' && bar.getAttribute('aria-label') === 'Unsaved changes', 'save bar: labelled');
  typeInto(original);
  ok(bar.hidden, 'save bar: it goes away again when the values return to what was saved');
  typeInto('y');
  ok(!bar.hidden, 'save bar: and comes back on the next change');
  bar.querySelector('[data-ctx-discard]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok(field.value === original && bar.hidden, 'save bar: Discard resets the form and hides the bar');
  const link = d.querySelector('a[href^="/admin/"]:not([target])');
  let ev = new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  link.dispatchEvent(ev);
  ok(!ev.defaultPrevented, 'save bar: links open normally while nothing is unsaved');
  typeInto('z');
  ev = new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  link.dispatchEvent(ev);
  ok(ev.defaultPrevented && bar.classList.contains('shake'), 'save bar: with unsaved changes a link to another page does not open and the bar shakes');
  d.querySelectorAll('form [required]').forEach((el) => { if (!el.value) el.value = 'x'; });
  let submitted = 0, wasBusy = false;
  form.addEventListener('submit', (e) => { submitted++; wasBusy = bar.classList.contains('busy') && bar.querySelector('[data-ctx-save]').disabled && bar.getAttribute('aria-busy') === 'true'; e.preventDefault(); });
  bar.querySelector('[data-ctx-save]').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  ok(submitted === 1 && wasBusy, 'save bar: Save submits the form and shows a loading state');
  ok(!bar.classList.contains('busy'), 'save bar: a cancelled submit (for example a declined confirmation) leaves the bar usable');
  // Confirmation modal and loading bar, on a small page of their own.
  {
    const html = `<!doctype html><html><body>
      <form id="del" method="post" action="/x/delete" data-confirm="Delete this page? This can't be undone."><button class="btn btn-danger" type="submit">Delete page</button></form>
      <form id="pub" method="post" action="/x/publish" data-confirm="Publish the draft? Your live store changes right away."><button class="btn" type="submit">Publish draft</button></form>
      <a id="go" href="/admin/orders">Orders</a><a id="csv" href="/admin/customers/export.csv">Export</a></body></html>`;
    const cd = new SBDOM(html, { url: `${W}/admin/x`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new SBVC() });
    const cw = cd.window, c$ = cd.window.document;
    cw.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    cw.HTMLDialogElement.prototype.close = function (v) { if (v !== undefined) this.returnValue = v; this.removeAttribute('open'); this.dispatchEvent(new cw.Event('close')); };
    let nativeConfirms = 0; cw.confirm = () => { nativeConfirms++; return true; };
    cw.eval(fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8'));
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const sent = []; for (const f of c$.querySelectorAll('form')) f.addEventListener('submit', (e) => { sent.push(f.id); e.preventDefault(); });
    c$.querySelector('#del button').dispatchEvent(new cw.MouseEvent('click', { bubbles: true, cancelable: true }));
    await wait(30);
    const dlg = c$.querySelector('dialog.modal');
    ok(dlg && dlg.hasAttribute('open') && sent.length === 0 && nativeConfirms === 0, 'modal: a data-confirm form opens a dialog instead of the browser\'s confirm box, and nothing is sent yet');
    ok(dlg.querySelector('h2').textContent === 'Delete this page?' && dlg.querySelector('#modal-b').textContent === "This can't be undone." && !dlg.querySelector('#modal-b').hidden, 'modal: the question is the heading and the rest is the explanation');
    ok(dlg.querySelector('[data-modal-ok]').textContent === 'Delete page' && dlg.querySelector('[data-modal-ok]').classList.contains('btn-danger'), 'modal: the confirm button has the pressed button\'s label and a destructive action looks destructive');
    ok(dlg.getAttribute('aria-labelledby') === 'modal-h' && dlg.querySelector('[data-modal-cancel]').textContent === 'Cancel', 'modal: labelled, with a Cancel button');
    dlg.close('cancel'); await wait(30);
    ok(sent.length === 0, 'modal: Cancel sends nothing');
    c$.querySelector('#del button').dispatchEvent(new cw.MouseEvent('click', { bubbles: true, cancelable: true })); await wait(30);
    dlg.close('ok'); await wait(30);
    ok(sent.join() === 'del', 'modal: confirming submits the form once');
    c$.querySelector('#pub button').dispatchEvent(new cw.MouseEvent('click', { bubbles: true, cancelable: true })); await wait(30);
    ok(dlg.querySelector('[data-modal-ok]').textContent === 'Publish draft' && dlg.querySelector('[data-modal-ok]').classList.contains('btn-primary'), 'modal: a non-destructive action gets the primary style and its own verb');
    dlg.close('cancel'); await wait(30);
    // Loading bar
    const bar2 = () => c$.querySelector('.top-load');
    ok(!bar2() || bar2().hidden, 'loading bar: not shown at rest');
    c$.querySelector('#go').addEventListener('click', (e) => e.preventDefault());
    c$.querySelector('#go').dispatchEvent(new cw.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); await wait(30);
    ok(!bar2() || bar2().hidden, 'loading bar: a click that was cancelled does not start it');
    c$.querySelector('#csv').dispatchEvent(new cw.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); await wait(30);
    ok(!bar2() || bar2().hidden, 'loading bar: downloads do not start it');
    const plain = new cw.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    c$.querySelector('#go').replaceWith(c$.querySelector('#go').cloneNode(true));
    c$.querySelector('#go').dispatchEvent(plain); await wait(30);
    ok(bar2() && !bar2().hidden && bar2().getAttribute('role') === 'progressbar' && bar2().getAttribute('aria-label') === 'Loading', 'loading bar: following a link shows a labelled progress bar');
    cw.dispatchEvent(new cw.Event('pageshow')); await wait(10);
    ok(bar2().hidden, 'loading bar: it hides again when the page is shown from history');
  }

  // Banners: admin messages sit under the page header (like Shopify's), stay until dismissed, and carry an icon.
  {
    const mk = async (kind) => {
      const d = new SBDOM(`<!doctype html><body><main class="adm-main"><div class="banner-region"><div class="toast banner banner-${kind}" role="${kind === 'err' ? 'alert' : 'status'}" data-toast="${kind}"><span class="toast-msg">Saved.</span><button type="button" class="toast-x" data-toast-close aria-label="Dismiss message">×</button></div></div><div class="page"><div class="page-h"><h1>Product</h1></div><div class="card">x</div></div></main></body>`, { runScripts: 'outside-only' });
      const timers = []; d.window.setTimeout = (f, ms) => { timers.push([f, ms]); return timers.length; }; d.window.clearTimeout = () => {};
      d.window.eval(fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8'));
      return { d, timers };
    };
    const okT = await mk('ok');
    const doc = okT.d.window.document;
    ok(doc.querySelector('.page-h').nextElementSibling?.classList.contains('banner-region'), 'banner: it moves right under the page header');
    ok(!okT.timers.some((t) => t && t[1] === 5000), 'banner: a success message stays until it is dismissed');
    doc.querySelector('[data-toast-close]').dispatchEvent(new okT.d.window.MouseEvent('click', { bubbles: true }));
    ok(doc.querySelector('.toast').classList.contains('is-leaving'), 'banner: the close button dismisses it');
    const erT = await mk('err');
    erT.d.window.document.dispatchEvent(new erT.d.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    ok(erT.d.window.document.querySelector('.toast').classList.contains('is-leaving'), 'banner: Escape dismisses it');
    const bad = await admin.post('/admin/orders/new', { email: 'nobody@example.com' });
    const page = await admin.get(bad.loc || '/admin/orders/new');
    ok(/class="toast banner banner-err" role="alert"/.test(page.text) && page.text.includes('class="banner-icon"'), 'banner: a failed admin action shows as a red banner with an icon');
    const good = await admin.get('/admin/products');
    ok(good.text.includes('aria-label="Product status"') && good.text.includes('?status=draft') && good.text.includes('class="tab-n"'), 'products: All, Active, Draft and Archived tabs with counts');
    ok((await admin.get('/admin/products?status=archived')).text.includes('aria-current="page">Archived'), 'products: a status tab filters the list');
    const home = await admin.get('/admin?range=7d&metric=orders');
    ok(home.text.includes('class="dash-metric on"') && home.text.includes('Paid orders') && home.text.includes('<svg viewBox="0 0 640 170"') && home.text.includes('aria-current="page">Last 7 days'), 'home: metrics with a date range and a chart of the chosen metric');
    ok(home.text.includes('class="dash-task') , 'home: task chips (orders to fulfill and the like)');
    ok(/data-unsaved="Unsaved product"/.test((await admin.get('/admin/products/new')).text), 'save bar: the product form names what is unsaved');
    ok(fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8').includes("top.appendChild(bar)"), 'save bar: it takes the place of the search field in the top bar');
    { const js = fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8'), css = (await (await fetch(W + (good.text.match(/\/css\/admin\.[a-z0-9]+\.css/) || [''])[0])).text());
      ok(js.includes('top.appendChild(note)') && css.includes('.pw-notice.in-top{'), 'password notice: it also sits in the top bar, in place of the search field');
      ok(/@keyframes ctx-shake-top\{0%,100%\{transform:translate\(-50%,-50%\)\}/.test(css) && css.includes('.ctx-save.in-top.shake{animation:ctx-shake-top'), 'save bar: it shakes in place, keeping its centred position'); }
  }

  // Redirects
{
  const list0 = await admin.get('/admin/redirects');
  ok(list0.status === 200 && list0.text.includes('No redirects yet'), 'redirects: the page opens and starts empty');
  ok((await visitor.get('/shop/renamed-bar')).status === 404, 'redirects: an unknown URL is a 404');
  let rr = await admin.post('/admin/redirects/new', { from: '/shop/renamed-bar/', to: '/shop/silver-bar-1oz', status: '301' });
  ok(rr.status === 303, 'redirects: adding one works');
  let hit = await visitor.get('/shop/renamed-bar');
  ok(hit.status === 301 && hit.loc === '/shop/silver-bar-1oz', 'redirects: the old URL now answers 301 to the new one', `${hit.status} ${hit.loc}`);
  hit = await visitor.get('/shop/renamed-bar/');
  ok(hit.status === 301, 'redirects: a trailing slash matches too');
  await admin.post('/admin/redirects/new', { from: '/shop/renamed-bar', to: 'https://example.com/elsewhere', status: '302' });
  hit = await visitor.get('/shop/renamed-bar');
  ok(hit.status === 302 && hit.loc === 'https://example.com/elsewhere', 'redirects: adding the same old URL again replaces it');
  const before = one("SELECT COUNT(*) AS n FROM redirects").n;
  await admin.post('/admin/redirects/new', { from: '/shop/silver-bar-1oz', to: '/shop/gold-chip', status: '301' });
  hit = await visitor.get('/shop/silver-bar-1oz');
  ok(hit.status === 200, 'redirects: a page that exists is never shadowed');
  await admin.post('/admin/redirects/new', { from: '/loop-a', to: '/loop-b' });
  await admin.post('/admin/redirects/new', { from: '/loop-b', to: '/loop-a' });
  ok(!one("SELECT 1 AS x FROM redirects WHERE from_path = '/loop-b'"), 'redirects: a circle is refused');
  for (const bad of [{ from: '/admin/x', to: '/y' }, { from: 'nope', to: '/y' }, { from: '/q', to: '//evil.example' }]) await admin.post('/admin/redirects/new', bad);
  ok(one("SELECT COUNT(*) AS n FROM redirects").n === before + 2, 'redirects: reserved paths and unsafe targets are refused');
  ok((await visitor.post('/admin/redirects/new', { from: '/x1', to: '/y1' }, { origin: W })).status !== 303 || !one("SELECT 1 AS x FROM redirects WHERE from_path = '/x1'"), 'redirects: visitors cannot add redirects');
  await admin.post('/admin/redirects/delete', { from: '/shop/renamed-bar' });
  ok((await visitor.get('/shop/renamed-bar')).status === 404, 'redirects: deleting one brings the 404 back');
  await admin.post('/admin/redirects/delete', { from: '/shop/silver-bar-1oz' });
  await admin.post('/admin/redirects/delete', { from: '/loop-a' });
}

  // SEO: canonical, Open Graph, JSON-LD and the product's search listing.
{
  const ld = (t) => [...t.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  const slug = 'silver-bar-1oz';
  let sr = await admin.post(`/admin/products/${slug}`, { name: 'Silver bar 1 oz', price: '39.00', status: 'active', sort: '0', description: 'Pure silver.', seo_title: 'Buy a 1 oz silver bar', seo_description: 'Hand-poured .999 silver, shipped insured.' });
  ok(sr.status === 303 || sr.status === 302, 'seo: saving a product with search listing text works');
  ok(one("SELECT seo_title FROM products WHERE slug = 'silver-bar-1oz'")?.seo_title === 'Buy a 1 oz silver bar', 'seo: the title is stored');
  const prodPage = await visitor.get(`/shop/${slug}`);
  ok(prodPage.text.includes(`<link rel="canonical" href="${W}/shop/${slug}"`) || /<link rel="canonical" href="[^"]+\/shop\/silver-bar-1oz"/.test(prodPage.text), 'seo: a product page has a canonical link without query');
  ok(prodPage.text.includes('<title>Buy a 1 oz silver bar'), 'seo: the merchant\'s page title is used');
  ok(prodPage.text.includes('content="Hand-poured .999 silver, shipped insured."'), 'seo: the merchant\'s meta description is used');
  ok(/property="og:type" content="product"/.test(prodPage.text) && /property="og:url"/.test(prodPage.text), 'seo: Open Graph type and url on a product');
  const pl = ld(prodPage.text);
  const prodLd = pl.find((x) => x['@type'] === 'Product');
  ok(prodLd && prodLd.name && prodLd.offers && (prodLd.offers.price || prodLd.offers.lowPrice) && /schema\.org\/(In|Out)Stock/.test(prodLd.offers.availability), 'seo: a product page carries Product JSON-LD with an offer');
  ok(pl.some((x) => x['@type'] === 'BreadcrumbList' && x.itemListElement.length === 3), 'seo: and a breadcrumb trail');
  const homePage = await visitor.get('/');
  ok(ld(homePage.text).some((x) => x['@type'] === 'Organization') && ld(homePage.text).some((x) => x['@type'] === 'WebSite'), 'seo: the home page has Organization and WebSite data');
  const sorted = await visitor.get('/shop?sort=price-asc');
  ok(!/rel="canonical"/.test(sorted.text) && /name="robots" content="noindex"/.test(sorted.text), 'seo: a sorted listing is noindex and has no canonical');
  const cartPg = await visitor.get('/shop/cart');
  ok(ld(cartPg.text).length === 0, 'seo: no structured data on the cart');
}

// Pagination of the shop and collection lists.
{
  const vals = Array.from({ length: 30 }, (_, i) => `('pgtest-${String(i).padStart(2, '0')}', 'Paging test ${i}', 1000, 'x', 'active', ${900 + i}, NULL, NULL, '[]', '[]', 1, 1, '["pgtag"]', 'PgType')`).join(',');
  sql(`INSERT INTO products (slug, name, price_cents, description, status, sort_key, mintage, weight_g, specs, images, created_at, updated_at, tags, product_type) VALUES ${vals}`);
  const cards = (t) => (t.match(/class="p-card"/g) || []).length;
  const p1 = await visitor.get('/shop');
  const p2 = await visitor.get('/shop?page=2');
  ok(cards(p1.text) === 24, 'paging: the first page holds 24 products', String(cards(p1.text)));
  ok(cards(p2.text) >= 1 && cards(p2.text) < 24 && p2.text !== p1.text, 'paging: page 2 holds the rest');
  ok(/<nav class="pagination" aria-label="Pagination">/.test(p1.text) && p1.text.includes('aria-current="page"') && p1.text.includes('href="/shop?page=2"'), 'paging: numbered links, current page marked');
  ok(/<link rel="canonical" href="[^"]*\/shop\?page=2"/.test(p2.text) && /<link rel="canonical" href="[^"?]*\/shop"/.test(p1.text), 'paging: each page is its own canonical URL, page 1 without a query');
  ok(p2.text.includes('Page 2') && !/name="robots" content="noindex"/.test(p2.text), 'paging: page 2 is titled and indexable');
  ok(cards((await visitor.get('/shop?page=999')).text) === cards(p2.text) && cards((await visitor.get('/shop?page=abc')).text) === 24, 'paging: a page past the end shows the last one, a bad one the first');
  const sorted = await visitor.get('/shop?sort=price-asc');
  ok(sorted.text.includes('href="/shop?sort=price-asc&amp;page=2"') && /name="robots" content="noindex"/.test(sorted.text), 'paging: page links keep the sort, sorted lists stay noindex');
  sql(`INSERT INTO collections (handle, title, description, kind, match, sort, status, sort_key, seo_title, seo_description, image, rules, created_at, updated_at) VALUES ('pgtest', 'Paging', '', 'automated', 'all', 'title', 'active', 0, '', '', NULL, '[{"field":"tag","op":"equals","value":"pgtag"}]', 1, 1)`);
  const c1 = await visitor.get('/collections/pgtest');
  ok(cards(c1.text) === 24 && c1.text.includes('href="/collections/pgtest?page=2"') && cards((await visitor.get('/collections/pgtest?page=2')).text) === 6, 'paging: collections page too (30 products, 24 + 6)');
  sql("DELETE FROM collections WHERE handle = 'pgtest'");
  sql("DELETE FROM products WHERE slug LIKE 'pgtest-%'");
}

const imp = await admin.get('/admin/products/import');
  const idom = new SBDOM(imp.text, { url: `${W}/admin/products/import`, runScripts: 'outside-only', virtualConsole: new SBVC() });
  idom.window.eval(fs.readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8'));
  ok(!idom.window.document.documentElement.classList.contains('has-savebar'), 'save bar: the CSV import steps opt out');
}

const AXE_RULES = { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] };
async function axeScan(browser, path) {
  const res = await browser.get(path);
  if (res.status !== 200) return `skipped: HTTP ${res.status}`;
  const dom = new JSDOM(res.text, { url: `${W}${path}`, runScripts: 'outside-only', virtualConsole: silence() });
  dom.window.eval(axeSource);
  const scan = await dom.window.axe.run(dom.window.document, AXE_RULES);
  dom.window.close();
  return scan.violations.length
    ? scan.violations.map((v) => `${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 3).map((n) => (n.target || []).join(' ')).join(' | ')}`).join(' ;; ')
    : '';
}
for (const p of ['/', '/shop', '/shop/silver-bar-1oz', '/shop/cart', '/shop/checkout', '/pay-with-bitcoin', '/account/login', '/account/register', '/account/reset']) {
  let v = await axeScan(visitor, p); ok(!v, `axe: ${p}`, v);
}
for (const p of ['/account', '/account/subscriptions', '/account/addresses', '/account/profile', '/account/newsletter']) {
  let v = await axeScan(rb, p); ok(!v, `axe: ${p} (signed in)`, v);
}
// Customer import: a CSV becomes accounts with no usable password.
{
  const cupload = async (text) => { const fd = new FormData(); fd.append('file', new Blob([text], { type: 'text/csv' }), 'c.csv'); return admin.multipart('/admin/customers/import', fd); };
  ok((await admin.get('/admin/customers/import')).text.includes('Import customers') && (await admin.get('/admin/customers')).text.includes('/admin/customers/import'), 'customer import: the page exists and is linked');
  ok((await visitor.get('/admin/customers/import')).status !== 200, 'customer import: needs a staff login');
  let pv = await cupload('email,first_name,last_name,phone\r\nimp1@example.com,Ivy,Import,+1 555 0100\r\nbad-address,X,Y,\r\n');
  ok(pv.text.includes('Fix these first') && !pv.text.includes('Create '), 'customer import: a bad row blocks the import and says which line');
  pv = await cupload('email,first_name,last_name,phone\r\nimp1@example.com,Ivy,Import,+1 555 0100\r\nimp2@example.com,Ian,Import,\r\nimp1@example.com,Dup,,\r\n');
  ok(pv.text.includes('2 new accounts') && pv.text.includes('repeated in the file') && !pv.text.replace(/<textarea[\s\S]*?<\/textarea>/, '').includes('imp1@example.com'), 'customer import: the preview counts people and does not print full emails');
  ok(!sql(`SELECT id FROM cms_customers WHERE email = '${idx('imp1@example.com')}'`).length, 'customer import: the preview saves nothing');
  const icsv = pv.text.match(/<textarea name="csv"[^>]*>([\s\S]*?)<\/textarea>/)[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  await admin.post('/admin/customers/import/apply', { csv: icsv });
  const made = sql(`SELECT id, password_hash, email_verified_at FROM cms_customers WHERE email IN ('${idx('imp1@example.com')}','${idx('imp2@example.com')}')`);
  ok(made.length === 2 && made.every((x) => x.password_hash === '!imported' && x.email_verified_at === null), 'customer import: accounts exist with no usable password and an unconfirmed email');
  // Only the readable columns: random ciphertext can contain any three letters by chance.
  ok(sql("SELECT * FROM cms_customers WHERE password_hash = '!imported'").every((x) => Object.entries(x).every(([k, v]) => k === 'pii' || !String(v ?? '').includes('Ivy'))), 'customer import: names are stored sealed');
  const guess = new Browser();
  const lr = await guess.post('/account/login', { email: 'imp1@example.com', password: 'anything-long-enough-1' });
  ok(!guess.jar.has('bp_sess'), 'customer import: the account cannot be signed into without setting a password', String(lr.loc));
  await admin.post('/admin/customers/import/apply', { csv: icsv });
  ok(sql("SELECT id FROM cms_customers WHERE password_hash = '!imported'").length === 2, 'customer import: applying again creates nobody twice');
  ok(sql("SELECT email FROM cms_subscribers").every((x) => !String(x.email).includes('imp')), 'customer import: nobody is subscribed to the newsletter');
  ok(one("SELECT COUNT(*) AS n FROM cms_pii_access WHERE action = 'Imported customers'")?.n >= 1, 'customer import: it is written to the access log');
// Pre-orders: a product note turns on Pre-order wording, the order keeps the note.
{
}
  await admin.post('/admin/products/new', { name: 'Pre Coin', slug: 'pre-coin', price: '10.00', status: 'active', sort: '99', mintage: '50', description: 'Soon.', preorder: 'Ships in March 2027' });
  sql("UPDATE stock SET qty = 5 WHERE slug = 'pre-coin'");
  ok(one("SELECT preorder_note FROM products WHERE slug = 'pre-coin'")?.preorder_note === 'Ships in March 2027', 'preorder: the note is saved with the product');
  ok((await admin.get('/admin/products/pre-coin')).text.includes('value="Ships in March 2027"'), 'preorder: the edit form shows it');
  const pg = await visitor.get('/shop/pre-coin');
  ok(pg.text.includes('data-buy-label="Pre-order"') && pg.text.includes('>Pre-order</button>') && pg.text.includes('Ships in March 2027') && pg.text.includes('schema.org/PreOrder'), 'preorder: the product page says Pre-order, shows the note and tells search engines');
  ok((await visitor.get('/shop')).text.includes('class="p-pre">Pre-order'), 'preorder: the shop grid marks it');
  ok(pg.text.includes('"preorder":"Ships in March 2027"'), 'preorder: the cart data carries the note');
  const po = await checkout(shopOrder({ lines: [{ slug: 'pre-coin', qty: 1 }, { slug: WHITE, qty: 1 }] }));
  const poId = JSON.parse(po.text).orderId;
  ok(po.status === 201 && one(`SELECT preorder_note FROM cms_order_meta WHERE order_id = '${poId}'`)?.preorder_note === 'Ships in March 2027', 'preorder: the order keeps the note', po.text.slice(0, 120));
  ok((await new Browser().get(guestLinkFor(poId))).text.includes('Ships in March 2027'), 'preorder: the buyer sees the note on the order page');
  const opg = await admin.get(`/admin/orders/${poId}`);
  ok(opg.text.includes('Pre-order') && opg.text.includes('Ships in March 2027'), 'preorder: staff see it on the order');
  ok((await admin.get(`/admin/orders?q=${poId}`)).text.includes('Pre-order'), 'preorder: and in the order list');
  const plain = await visitor.get(`/shop/${WHITE}`);
  ok(!plain.text.includes('data-buy-label="Pre-order"') && plain.text.includes('data-buy-label="Buy now"'), 'preorder: other products are unchanged');
}

// Backorders: a ship date lets an item sell past its stock, which stays at 0; new stock goes to waiting orders first.
{
  const soon = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  const year = soon.slice(0, 4);
  await admin.post('/admin/products/new', { name: 'Back Coin', slug: 'back-coin', price: '10.00', status: 'active', sort: '98', description: 'Later.' });
  sql("UPDATE stock SET qty = 1 WHERE slug = 'back-coin'");
  const order3 = (qty_, backorder) => checkout(shopOrder({ lines: [{ slug: 'back-coin', qty: qty_, ...(backorder ? { backorder } : {}) }], buyer: { ...shopOrder().buyer, email: 'waiting@example.com' } }));
  sql('DELETE FROM cms_login_attempts');
  ok((await order3(3)).status === 409 && qty('back-coin') === 1, 'backorder: without a ship date an item can’t be oversold');
  await admin.post('/admin/stock', { 'bo_back-coin': '2000-01-01', 'was_bo_back-coin': '' });
  ok(one("SELECT backorder_date d FROM stock WHERE slug = 'back-coin'").d === null, 'backorder: a ship date in the past is not saved');
  await admin.post('/admin/stock', { 'bo_back-coin': soon, 'was_bo_back-coin': '' });
  ok(one("SELECT backorder_date d FROM stock WHERE slug = 'back-coin'").d === soon && (await admin.get('/admin/stock')).text.includes(`value="${soon}"`), 'backorder: the ship date is set on the Inventory page');
  ok((await visitor.get('/shop/back-coin')).text.includes('id="backorder-note"'), 'backorder: the product page says orders beyond the stock ship later');
  r = await order3(3);
  ok(r.status === 409 && JSON.parse(r.text).error === 'backorder_changed' && JSON.parse(r.text).backorder === soon && qty('back-coin') === 1, 'backorder: a buyer who was not shown the date is asked first, nothing held', r.text);
  ok((await order3(3, '2099-01-01')).status === 409 && qty('back-coin') === 1, 'backorder: and so is one who was shown another date');
  const mark = fs.readFileSync(LOG, 'utf8').length;
  r = await order3(3, soon);
  const id = JSON.parse(r.text).orderId;
  const line = () => one(`SELECT backorder_qty q, backorder_owed w, backorder_date d FROM order_lines WHERE order_id = '${id}'`);
  ok(r.status === 201 && qty('back-coin') === 0 && line().q === 2 && line().w === 2 && line().d === soon, 'backorder: the order takes the last unit and records the two it waits for', r.text);
  const soldOut = (await visitor.get('/shop/back-coin')).text;
  ok(soldOut.includes('On backorder') && soldOut.includes('schema.org/BackOrder') && soldOut.includes(year), 'backorder: at zero stock the product page still sells it, with the date');
  ok((await visitor.get('/shop')).text.includes('class="p-pre">Backorder'), 'backorder: the shop grid marks it');
  const mine_ = (await new Browser().get(guestLinkFor(id))).text;
  ok(mine_.includes('data-backorder') && mine_.includes(year), 'backorder: the buyer sees it on the order page');
  await sleep(500);
  ok(fs.readFileSync(LOG, 'utf8').slice(mark).includes('On backorder: 2'), 'backorder: the order email says so');
  ok((await admin.get(`/admin/orders/${id}`)).text.includes('promised to ship by') && (await admin.get(`/admin/orders?q=${id}`)).text.includes('Backorder'), 'backorder: staff see it on the order and in the list');
  r = await admin.follow(await admin.post('/admin/stock', { 'qty_back-coin': '5' }));
  ok(qty('back-coin') === 3 && line().w === 0 && line().q === 2 && r.text.includes('2 units set aside'), 'backorder: new stock goes to the waiting order before anyone else');
  sql("UPDATE stock SET qty = 0 WHERE slug = 'back-coin'");
  const late = JSON.parse((await order3(1, soon)).text).orderId;
  // A bundle holding the item never backorders: it sells from the item's stock only.
  await admin.post('/admin/products/new', { name: 'Back Kit', slug: 'back-kit', price: '12.00', status: 'active', sort: '98', description: 'A set.' });
  sql("INSERT INTO bundle_items (bundle_slug, slug, quantity) VALUES ('back-kit', 'back-coin', 1)");
  sql('DELETE FROM cms_login_attempts');
  r = await checkout(shopOrder({ lines: [{ slug: 'back-kit', qty: 1, backorder: soon }], buyer: { ...shopOrder().buyer, email: 'kit@example.com' } }));
  ok(r.status === 409 && !(await visitor.get('/shop/back-kit')).text.includes('id="backorder-note"'), 'backorder: a bundle of a backorderable item is sold out with it', `${r.status} ${r.text}`);
  sql("DELETE FROM bundle_items WHERE bundle_slug = 'back-kit'");
  sql("UPDATE products SET status = 'draft' WHERE slug = 'back-kit'");
  await admin.post('/admin/stock', { 'bo_back-coin': '', 'was_bo_back-coin': soon });
  sql('DELETE FROM cms_login_attempts');
  r = await checkout(shopOrder({ lines: [{ slug: 'back-coin', qty: 1, backorder: soon }], buyer: { ...shopOrder().buyer, email: 'third@example.com' } }));
  const after_ = (await visitor.get('/shop/back-coin')).text;
  ok(r.status === 409 && after_.includes('Sold out') && !after_.includes('id="backorder-note"'), 'backorder: without the date it is sold out again', `${r.status} ${r.text}`);
  await admin.post(`/admin/orders/${late}/close`, { to: 'cancelled' });
  ok(order(late).status === 'cancelled' && qty('back-coin') === 0, 'backorder: cancelling an order gives back no stock it never took', order(late).status);
  await admin.post(`/admin/orders/${id}/close`, { to: 'cancelled' });
  ok(qty('back-coin') === 3, 'backorder: and all of what it did take', String(qty('back-coin')));
  sql("UPDATE products SET status = 'draft' WHERE slug = 'back-coin'");
  sql('DELETE FROM cms_login_attempts');
}

// Webhooks: owner adds an endpoint, order events are queued, no personal data.
{
  let pg = await admin.get('/admin/settings/webhooks');
  ok(pg.status === 200 && pg.text.includes('Add a webhook') && (await admin.get('/admin/settings')).text.includes('Webhooks'), 'webhooks: the owner sees the page and the Settings link');
  ok((await visitor.get('/admin/settings/webhooks')).status !== 200, 'webhooks: needs a staff login');
  pg = await admin.post('/admin/settings/webhooks/new', { url: 'https://hooks.example.com/bitpify', current: 'wrong password here' });
  ok(!pg.text.includes('whsec_') && sql('SELECT id FROM webhook_endpoints').length === 0, 'webhooks: a wrong password adds nothing');
  pg = await admin.post('/admin/settings/webhooks/new', { url: 'http://hooks.example.com/x', current: 'correct horse battery' });
  ok(sql('SELECT id FROM webhook_endpoints').length === 0, 'webhooks: a non-https address is refused');
  pg = await admin.post('/admin/settings/webhooks/new', { url: 'https://hooks.example.com/bitpify', current: 'correct horse battery' });
  const sec = /whsec_[0-9a-f]{64}/.exec(pg.text)?.[0];
  ok(pg.status === 200 && !!sec && sql('SELECT id FROM webhook_endpoints').length === 1, 'webhooks: an endpoint is added and its secret shown once');
  ok(!(await admin.get('/admin/settings/webhooks')).text.includes('whsec_') && !JSON.stringify(sql('SELECT secret FROM webhook_endpoints')).includes(sec), 'webhooks: the secret is not shown again nor stored in clear');
  const wh = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: { name: 'Shop Buyer', email: 'hooks@example.com', country: 'Germany', address: '1 Hauptstrasse', city: 'Berlin', postalCode: '10115', phone: '+49 30 1' } }));
  const wid = JSON.parse(wh.text).orderId;
  const dl = sql(`SELECT event, payload FROM webhook_deliveries`);
  ok(wh.status === 201 && dl.some((d) => d.event === 'order.created') && !dl.some((d) => /Shop Buyer|shopper@example|Hauptstrasse|Berlin/.test(d.payload)), 'webhooks: a new order queues order.created without buyer details', wh.status + ' ' + wh.text.slice(0, 200) + ' ' + JSON.stringify(dl.map((d) => d.event)));
  await admin.post(`/admin/settings/webhooks/${sql('SELECT id FROM webhook_endpoints')[0].id}/delete`, {});
  ok(sql('SELECT id FROM webhook_endpoints').length === 0 && sql('SELECT id FROM webhook_deliveries').length === 0, 'webhooks: removing an endpoint removes its queue');
}

for (const p of [
  '/admin', '/admin/orders', `/admin/orders/${C}`, '/admin/orders/new', '/admin/products', '/admin/products/silver-bar-1oz',
  '/admin/customers', '/admin/customers/segments', '/admin/customers/segments/new', `/admin/customers/segments/${segKeep}`, '/admin/newsletter', '/admin/newsletter?tab=automations', '/admin/newsletter/campaigns/new', '/admin/newsletter/automations/welcome', '/admin/newsletter/automations/winback', '/admin/discounts', '/admin/stock', '/admin/settings/shipping', '/admin/settings/taxes', '/admin/analytics',
  '/admin/pages', '/admin/collections', '/admin/blog', '/admin/theme', '/admin/settings', '/admin/settings/staff', '/admin/settings/privacy', '/admin/settings/webhooks',
  `/admin/newsletter/campaigns/${one("SELECT id FROM cms_campaigns WHERE status = 'draft' ORDER BY created_at DESC LIMIT 1").id}`, `/admin/newsletter/campaigns/${one("SELECT id FROM cms_campaigns WHERE status = 'sent' AND blocks IS NOT NULL ORDER BY created_at DESC LIMIT 1").id}`,
]) {
  let v = await axeScan(admin, p); ok(!v, `axe: ${p}`, v);
}

console.log('Theme library and site sections');
{
  const before = one('SELECT id FROM theme_history ORDER BY id DESC LIMIT 1')?.id;
  let x = await admin.get('/admin/theme');
  ok(x.text.includes('Theme library') && x.text.includes('>Launch<') && x.text.includes('Load into draft'), 'the theme library offers the built-in themes');
  ok((await admin.post('/admin/theme/presets/nope', {})).status === 404, 'an unknown theme is refused');
  sql("INSERT INTO pages (handle, title, body, status, created_at, updated_at) VALUES ('about', 'Our own about page', 'Mine', 'published', 1, 1) ON CONFLICT(handle) DO UPDATE SET title = 'Our own about page', template = ''");
  x = await admin.post('/admin/theme/presets/launch', { pages: '1' });
  ok(x.status === 303 && one("SELECT slot FROM theme WHERE slot = 'draft'"), 'loading a theme fills the draft, not the live theme');
  ok(one("SELECT title FROM pages WHERE handle = 'about'").title === 'Our own about page', 'an existing page with the same address is left alone');
  sql("DELETE FROM pages WHERE handle = 'about'");
  await admin.post('/admin/theme/presets/launch', { pages: '1' });
  ok(one("SELECT template FROM pages WHERE handle = 'about'")?.template === 'about', 'a missing page is created with its template');
  sql("UPDATE pages SET title = 'Edited by hand', body = 'Old words' WHERE handle = 'about'");
  x = await admin.post('/admin/theme/presets/launch', { pages: '1' });
  ok(one("SELECT title FROM pages WHERE handle = 'about'").title === 'Edited by hand', 'without "replace", an existing page keeps its text');
  x = await admin.post('/admin/theme/presets/launch', { pages: '1', replace_pages: '1' });
  const replacedPage = one("SELECT title, body, template FROM pages WHERE handle = 'about'");
  ok(x.status === 303 && replacedPage.title !== 'Edited by hand' && replacedPage.body !== 'Old words' && replacedPage.template === 'about', 'with "replace", the theme\'s pages get the theme\'s text back');
  ok(String(one("SELECT what FROM cms_activity ORDER BY at DESC, rowid DESC LIMIT 1")?.what || '').includes('1 page was replaced'), 'replacing pages is in the activity log');
  // Add the other site sections to the draft, as the editor would.
  const draft = JSON.parse(one("SELECT json FROM theme WHERE slot = 'draft'").json);
  draft.groups.home.push(
    { id: 'logos', type: 'logo-list', settings: { heading: 'As seen in' }, blocks: [{ id: 'lg1', type: 'logo', settings: { name: 'Example Weekly' } }] },
    { id: 'plans', type: 'pricing', settings: { heading: 'Plans' }, blocks: [{ id: 'pl1', type: 'plan', settings: { name: 'Basic', price: 'Free', features: 'One\nTwo', button_label: 'Go', button_link: '/', highlight: true, badge: 'Popular' } }] },
    { id: 'cmp', type: 'comparison', settings: { heading: 'Compare', column_1: 'Us', column_2: 'Them' }, blocks: [{ id: 'r1', type: 'row', settings: { feature: 'Bitcoin', value_1: 'yes', value_2: 'no' } }] },
    { id: 'snippet', type: 'code', settings: { heading: 'Try it', code: 'npm run demo' } },
    { id: 'show', type: 'showcase', settings: { heading: 'Every order at a glance', text: 'Badges for payment and fulfillment.', label: 'See orders', link: '/', depth: 'strong' },
      blocks: [{ id: 'ch1', type: 'chip', settings: { label: 'Paid', note: 'Example order', tone: 'ok' } }, { id: 'ch2', type: 'chip', settings: { label: 'Confirming', tone: 'info' } }] },
    { id: 'figs', type: 'stats', settings: { count_up: true }, blocks: [{ id: 'f1', type: 'stat', settings: { value: '30 days', label: 'Kept' } }, { id: 'f2', type: 'stat', settings: { value: 'Soon', label: 'Later' } }] },
    { id: 'grid', type: 'feature-grid', settings: { heading: 'Always included', layout: 'bento' }, blocks: [1, 2, 3].map((k) => ({ id: `fc${k}`, type: 'card', settings: { title: `Feature ${k}`, text: 'Included.' } })) },
    { id: 'steps2', type: 'timeline', settings: { heading: 'Set it up' }, blocks: [{ id: 'ts1', type: 'step', settings: { title: 'Clone', code: 'npm ci' } }, { id: 'ts2', type: 'step', settings: { title: 'Deploy', text: 'One command.' } }] },
    { id: 'iwt2', type: 'image-with-text', settings: { motion: 'zoom', chip_label: 'Paid', chip_note: 'Example', chip_tone: 'ok' }, blocks: [{ id: 'iw1', type: 'heading', settings: { text: 'Zooming picture' } }] },
    { id: 'logos2', type: 'logo-list', settings: { heading: 'Built on', scroll: true }, blocks: [{ id: 'lm1', type: 'logo', settings: { name: 'Example One', link: 'https://example.com/' } }, { id: 'lm2', type: 'logo', settings: { name: 'Example Two' } }] },
  );
  x = await admin.req('POST', '/admin/theme/draft', { json: draft });
  ok(x.status === 200, 'the draft with every site section saves', x.text.slice(0, 200));
  await admin.post('/admin/theme/publish', {});
  const v = new Browser();
  x = await v.get('/');
  ok(/<h1 class="t-hero-h">[^<]+ is <span class="t-accent">almost here<\/span><\/h1>/.test(x.text), 'the hero is the page heading, with the highlighted words');
  ok(!x.text.includes('data-cart-link') && !x.text.includes('aria-label="Sign in"') && x.text.includes('class="btn btn-primary t-header-cta"'), 'the header can hide the cart and account icons and show a button');
  ok(x.text.includes('class="t-plan hi"') && x.text.includes('class="t-compare-scroll"') && x.text.includes('data-copy-code') && x.text.includes('class="t-logos-row"'), 'pricing, comparison, code and logo sections render');
  ok(/<td class="yes"><span aria-hidden="true">✓<\/span><span class="sr-only">Yes<\/span><\/td>/.test(x.text), 'comparison marks are read as Yes and No');
  ok(x.text.includes('name="tag" value="waitlist"'), 'the waitlist form tags its sign-ups');
  ok(x.text.includes('class="t-section t-show lay-right depth-strong') && x.text.includes('data-parallax="strong"') && x.text.includes('class="t-chip tone-info"') && x.text.includes('<b>Confirming</b>'), 'the layered showcase renders its depth and chips');
  ok(x.text.includes('class="t-section t-fgrid lay-bento card-light') && x.text.includes('data-stagger') && x.text.includes('<h3 class="t-fcard-title">Feature 3</h3>'), 'the feature grid renders its cards');
  ok(x.text.includes('data-timeline') && x.text.includes('<h3 class="t-tl-title">Deploy</h3>') && /t-tl-step[^>]*>.*<code>npm ci<\/code>/s.test(x.text), 'the timeline renders its steps and code');
  ok(x.text.includes('t-iwt img-left al-left fx-zoom') && x.text.includes('class="t-iwt-media" data-scroll') && x.text.includes('class="t-chip tone-ok t-iwt-chip"'), 'image with text carries its motion and chip');
  ok(x.text.includes('<dd data-count="30">30 days</dd>') && x.text.includes('<dd>Soon</dd>'), 'count-up marks only figures that start with a number, and keeps the full figure in the page');
  ok(/class="t-logos-row t-marquee-track">.*<li aria-hidden="true"><a href="https:\/\/example.com\/" rel="noopener" tabindex="-1">/.test(x.text), 'the scrolling logo row repeats its logos hidden and out of the tab order');
  x = await v.get('/pages/about');
  ok(x.status === 200 && x.text.includes('class="t-stats-row"'), 'the About page uses its template');
  sql('DELETE FROM cms_login_attempts');
  await v.post('/api/cms/newsletter', { email: 'waitlist-fan@example.com', tag: 'waitlist' }, { headers: { referer: `${W}/` } });
  ok(one(`SELECT source FROM cms_subscribers WHERE email = '${idx('waitlist-fan@example.com')}'`)?.source === 'form:waitlist', 'a waitlist sign-up is stored with its tag');
  await v.post('/api/cms/newsletter', { email: 'bad-tag@example.com', tag: '<script>' }, { headers: { referer: `${W}/` } });
  ok(one(`SELECT source FROM cms_subscribers WHERE email = '${idx('bad-tag@example.com')}'`)?.source === 'form', 'an invalid tag is ignored');
  for (const p of ['/', '/pages/about']) { const a = await axeScan(v, p); ok(!a, `axe: ${p} (Launch theme with every site section)`, a); }
  // Put the storefront back as it was for anything after this.
  if (before) { await admin.post(`/admin/theme/restore/${before}`, {}); await admin.post('/admin/theme/publish', {}); }
  else { await admin.post('/admin/theme/presets/shop', {}); await admin.post('/admin/theme/publish', {}); }
  ok((await new Browser().get('/')).text.includes('data-cart-link'), 'restoring the previous version brings the shop back');
}

console.log('Theme files');
{
  const L = '/admin/theme/library', png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const draftBefore = one("SELECT json v FROM theme WHERE slot = 'draft'")?.v ?? null, live = one("SELECT json v FROM theme WHERE slot = 'live'")?.v;
  const putDraft = (json) => sql(`INSERT INTO theme (slot, json, updated_at, updated_by) VALUES ('draft', '${json.replaceAll("'", "''")}', 1, 'x') ON CONFLICT(slot) DO UPDATE SET json = excluded.json`);
  const visitor = new Browser();
  ok((await visitor.get(`${L}/add`)).loc?.startsWith('/admin/login') && (await visitor.get(`${L}/1/download`)).loc?.startsWith('/admin/login'), 'theme files: for staff only');
  // A draft with a picture, a logo, custom code, a chosen collection and links.
  let fd = new FormData(); fd.append('kind', 'image'); fd.append('file', new Blob([png], { type: 'image/png' }), 'x.png');
  const pic = JSON.parse((await admin.multipart('/admin/theme/assets', fd)).text).ref;
  const ed = JSON.parse((await admin.get('/admin/theme/editor')).text.match(/id="editor-data">([\s\S]*?)<\/script>/)[1]).theme;
  ed.settings.logo = pic; ed.settings.custom_css = '.from-a-file{color:#123456}'; ed.settings.social_x = 'https://x.com/example';
  ed.groups.home = [
    { id: 'tfpic', type: 'image-with-text', settings: { image: pic }, blocks: [{ id: 'tfh', type: 'heading', settings: { text: 'Carried in a file' } }] },
    { id: 'tfcode', type: 'html', settings: { code: '<p>Custom part</p>' } },
    { id: 'tfcol', type: 'featured-products', settings: { collection: 'hats' } },
  ];
  ed.groups.header.find((n) => n.type === 'header').settings.menu = [{ label: 'Files', url: '/pages/theme-files' }, { label: 'Out', url: 'https://www.example.org/x' }];
  await admin.req('POST', '/admin/theme/draft', { json: ed });
  sql(`INSERT INTO pages (handle, title, body, status, created_at, updated_at) VALUES ('theme-files', 'Theme files', 'Ask hello@example.com ![x](/media/${pic.slice(6)})', 'published', 1, 1)`);
  let r = await admin.get(`${L}/save`);
  ok(/value="theme-files" checked/.test(r.text) && r.text.includes('name="code"') && !/name="code"[^>]*checked/.test(r.text), 'theme files: linked pages are ticked, custom code is not');
  r = await admin.post(`${L}/save`, { name: ' ' });
  ok(r.loc === `${L}/save` && one('SELECT COUNT(*) n FROM theme_library').n === 0, 'theme files: a theme needs a name');
  r = await admin.post(`${L}/save`, { name: 'Calm & quiet', about: 'For small shops', author: 'Someone', share: '1', code: '1', pages: ['theme-files', 'no-such-page'] });
  const one1 = r.loc; r = await admin.follow(r);
  ok(new RegExp(`^${L}/\\d+$`).test(one1) && r.text.includes('hello@example.com') && /<dt>Links to other sites<\/dt><dd>example\.org<\/dd>/.test(r.text) && r.text.includes('.from-a-file'), 'theme files: saved; its page shows what is inside', one1);
  r = await admin.get(`${one1}/download`);
  const file = JSON.parse(r.text);
  ok(r.headers.get('content-disposition').includes('calm-quiet.bitpify-theme.json') && file.format === 'bitpify-theme' && file.assets[pic.slice(6)] && file.pages[0].handle === 'theme-files', 'theme files: the file has its pictures and pages');
  ok(file.theme.settings.logo === '' && file.theme.settings.social_x === '' && file.theme.groups.home.find((n) => n.id === 'tfcol').settings.collection === '', 'theme files: without the logo, the social links and the chosen collection');
  // Back in, as another shop would.
  sql("DELETE FROM pages WHERE handle = 'theme-files'"); sql("DELETE FROM theme WHERE slot = 'draft'");
  const add = (b, text) => { const f = new FormData(); f.append('file', new Blob([text], { type: 'application/json' }), 'calm.json'); return b.multipart(`${L}/add`, f); };
  for (const [bad, why] of [['{}', 'not a theme file'], [JSON.stringify({ ...file, version: 9 }), 'newer Bitpify'], [JSON.stringify({ ...file, assets: { [pic.slice(6)]: Buffer.from('<svg onload=alert(1)>........').toString('base64') } }), 'not a PNG']])
    ok((await admin.follow(await add(admin, bad))).text.includes(why), `theme files: refused, ${why}`);
  ok(one('SELECT COUNT(*) n FROM theme_library').n === 1, 'theme files: a refused file adds nothing');
  r = await add(admin, JSON.stringify({ ...file, theme: { ...file.theme, groups: { ...file.theme.groups, home: [...file.theme.groups.home, { id: 'fut', type: 'hologram', settings: {} }] } } }));
  const two = r.loc; r = await admin.follow(r);
  ok(/library\/\d+$/.test(two) && r.text.includes('left out: hologram'), 'theme files: added; a section this version does not have is named', r.text.match(/class="toast[\s\S]{0,300}/)?.[0]);
  ok(!(await axeScan(admin, two)) && !(await axeScan(admin, `${L}/save`)) && !(await axeScan(admin, `${L}/add`)) && !(await axeScan(admin, '/admin/theme')), 'axe: theme files');
  r = await admin.get(`/admin/theme/frame?kept=${two.split('/').pop()}`);
  ok(r.status === 200 && r.text.includes('Carried in a file') && !r.text.includes('Custom part') && !r.text.includes(pic.slice(6)) && /\/media\/theme\/[a-f0-9]{16}\.png/.test(r.text), 'theme files: a preview without its code, its picture under a new name');
  ok((await visitor.get(r.text.match(/\/media\/theme\/[a-f0-9]{16}\.png/)[0])).status === 200, 'theme files: the picture is served');
  // Staff: loaded without the code, and the owner's custom CSS stays.
  await admin.post('/admin/settings/staff/add', { email: 'themes@example.com', password: 'themes password 1', name: 'Tea', perm: ['theme'] });
  sql('DELETE FROM cms_login_attempts');
  const tea = new Browser(); await tea.post('/admin/login', { email: 'themes@example.com', password: 'themes password 1' }); await tea.post('/admin/settings/staff/password', { current: 'themes password 1', password: 'themes password 2' });
  const mine = JSON.parse(live ?? 'null') ?? structuredClone(ed); mine.settings.custom_css = '.owner{color:red}'; putDraft(JSON.stringify(mine));
  ok(!(await tea.get(two)).text.includes('name="code"') && (await tea.post(`${two}/load`, { code: '1', pages: '1', replace_pages: '1' })).status === 303, 'theme files: staff are not offered the code');
  let d = JSON.parse(one("SELECT json v FROM theme WHERE slot = 'draft'").v);
  ok(d.settings.custom_css === '.owner{color:red}' && !d.groups.home.some((n) => n.type === 'html') && d.groups.home.some((n) => n.id === 'tfpic'), 'theme files: loaded by staff, the owner\'s CSS stays and the code is left out');
  ok(!one("SELECT 1 x FROM pages WHERE handle = 'theme-files'"), 'theme files: no pages without the Content permission');
  await admin.post(`${two}/load`, { pages: '1' });
  d = JSON.parse(one("SELECT json v FROM theme WHERE slot = 'draft'").v);
  ok(d.settings.custom_css === '' && !d.groups.home.some((n) => n.type === 'html') && one("SELECT title t FROM pages WHERE handle = 'theme-files'")?.t === 'Theme files', 'theme files: loaded by the owner without the code, with its page');
  await admin.post(`${two}/load`, { code: '1' });
  d = JSON.parse(one("SELECT json v FROM theme WHERE slot = 'draft'").v);
  ok(d.settings.custom_css === '.from-a-file{color:#123456}' && d.groups.home.some((n) => n.type === 'html'), 'theme files: the owner can take the code along');
  ok((one("SELECT json v FROM theme WHERE slot = 'live'")?.v ?? undefined) === live, 'theme files: the live store never changed');
  await admin.post(two, { name: 'Renamed', about: '', author: '' });
  ok((await admin.get('/admin/theme')).text.includes('<b>Renamed</b>'), 'theme files: renamed');
  for (const u of [one1, two]) await admin.post(`${u}/delete`, {});
  ok(one('SELECT COUNT(*) n FROM theme_library').n === 0 && (await admin.get(two)).status === 404, 'theme files: deleted');
  sql("DELETE FROM pages WHERE handle = 'theme-files'"); sql("DELETE FROM theme WHERE slot = 'draft'"); if (draftBefore) putDraft(draftBefore);
  sql("DELETE FROM cms_login_attempts"); sql("DELETE FROM cms_sessions WHERE subject_id IN (SELECT id FROM cms_admins WHERE email = 'themes@example.com')"); sql("DELETE FROM cms_admins WHERE email = 'themes@example.com'");
}

console.log('Orders menu, drafts and abandoned checkouts');
{
  sql('DELETE FROM cms_login_attempts');
  let x = await admin.get('/admin');
  ok(!x.text.includes('href="/admin/orders/drafts"') && !x.text.includes('href="/admin/orders/abandoned"') && !x.text.includes('href="/admin/blog"'), 'menu sub-items are hidden while their section is closed');
  const ox = await admin.get('/admin/orders');
  ok(ox.text.includes('href="/admin/orders/drafts" class="nav-sub"') && ox.text.includes('href="/admin/orders/abandoned" class="nav-sub"'), 'Orders has Drafts and Abandoned checkouts under it, shown once Orders is open');
  const dx = await admin.get('/admin/orders/drafts');
  ok(dx.text.includes('href="/admin/orders/drafts" class="nav-sub on"') && dx.text.includes('href="/admin/orders/abandoned" class="nav-sub"'), 'the Orders sub-items stay shown on Drafts');
  const navHas = (html, href, cls) => html.includes(`href="${href}" class="${cls}"`);
  ok(!['/admin/subscriptions', '/admin/collections', '/admin/gift-cards', '/admin/redirects', '/admin/theme/preferences']
    .some((h) => (x.text.split('<aside class="adm-side">')[1] ?? '').split('</aside>')[0].includes(`href="${h}"`)), 'Home: closed sections hide their sub-items');
  ok(navHas(ox.text, '/admin/subscriptions', 'nav-sub') && x.text.indexOf('>Marketing<') > x.text.indexOf('>Customers<') && x.text.indexOf('>Content<') > x.text.indexOf('>Discounts<') && x.text.indexOf('>Sales channels<') > x.text.indexOf('>Analytics<'), 'menu groups: Subscriptions under Orders; Marketing, Discounts, Content, Analytics, then Sales channels');
  for (const [path, parent, child] of [['/admin/subscriptions', '/admin/orders/drafts', '/admin/subscriptions'], ['/admin/collections', '/admin/stock', '/admin/collections'], ['/admin/stock', '/admin/products/reviews', '/admin/stock'], ['/admin/pages', '/admin/blog', '/admin/pages'], ['/admin/blog', '/admin/redirects', '/admin/blog'], ['/admin/theme', '/admin/theme/preferences', '/admin/theme']]) {
    const pg = await admin.get(path);
    ok(pg.status === 200 && navHas(pg.text, child, 'nav-sub on') && pg.text.includes(`href="${parent}" class="nav-sub"`), `${path} opens its section and highlights its own item`);
  }
  ok(navHas((await admin.get('/admin/newsletter')).text, '/admin/newsletter', 'on'), 'Marketing is highlighted on the email page');
  // Drafts: orders staff created, not invoiced yet.
  await admin.post('/admin/orders/new', { [`qty_${WHITE}`]: '1', name: 'Draft Buyer', email: 'draft-buyer@example.com', country: 'Germany', next: 'request' });
  const draftId = one("SELECT o.id FROM orders o JOIN cms_order_meta m ON m.order_id = o.id WHERE m.source = 'admin' AND o.status = 'reserved' ORDER BY o.created_at DESC LIMIT 1")?.id;
  x = await admin.get('/admin/orders/drafts');
  ok(x.status === 200 && !!draftId && x.text.includes(draftId) && !x.text.includes('shopper@example.com'), 'Drafts lists orders staff created that are not invoiced yet, and no shop orders');

  // Abandoned checkouts (on by default; an earlier test saved the Checkout text form without the box).
  await admin.post('/admin/settings/checkout-text', { checkout_ack: '', abandoned_checkouts: '1' });
  // Abandoned checkouts: the checkout page says the cart is saved with the email.
  x = await visitor.get('/shop/checkout');
  ok(x.text.includes('data-abandoned="on"') && x.text.includes('We save your cart with this email for 30 days'), 'checkout says the cart is saved with the email');
  const v = new Browser();
  const tok = 'tok' + crypto.randomBytes(24).toString('base64url');
  const save = (b, over = {}) => b.req('POST', '/api/cms/checkouts', { json: { token: tok, email: 'Cart.Leaver@example.com', name: 'Cart Leaver', country: 'Germany', lines: [{ slug: WHITE, qty: 2, priceCents: 1 }], ...over } });
  x = await save(v, { email: 'not-an-email' });
  ok(x.status === 204 && !one('SELECT COUNT(*) n FROM checkouts').n, 'nothing is saved without a valid email');
  x = await save(v, { token: 'short' });
  ok(x.status === 204 && !one('SELECT COUNT(*) n FROM checkouts').n, 'nothing is saved without a proper token');
  x = await save(v);
  const ck = one('SELECT * FROM checkouts');
  const price = one(`SELECT price_cents p FROM products WHERE slug = '${WHITE}'`)?.p;
  ok(x.status === 204 && ck && ck.subtotal_cents === price * 2 && ck.item_count === 2 && !String(ck.pii).includes('example.com') && ck.email_idx === idx('cart.leaver@example.com') && ck.token_hash !== tok, 'the checkout is saved: priced from the catalog, email sealed, only the token hash stored');
  await save(v, { lines: [{ slug: WHITE, qty: 3 }] });
  ok(one('SELECT COUNT(*) n FROM checkouts').n === 1 && one('SELECT item_count n FROM checkouts').n === 3, 'a change updates the same checkout');
  x = await admin.get('/admin/orders/abandoned');
  ok(!x.text.includes('Cart Leaver'), 'a checkout is not abandoned before an hour has passed');
  sql(`UPDATE checkouts SET updated_at = updated_at - 2 * 3600 * 1000`);
  x = await admin.get('/admin/orders/abandoned');
  ok(x.text.includes('Cart Leaver') && x.text.includes('cart.leaver@example.com') && x.text.includes('Not sent') && x.text.includes('Not recovered'), 'after an hour it is listed with the shopper, email and recovery status');
  x = await admin.get(`/admin/orders/abandoned/${ck.id}`);
  ok(x.status === 200 && x.text.includes('Send a cart recovery email') && x.text.includes('× 3'), 'the checkout page shows the cart and the recovery button');
  for (const p of ['/admin/orders/issues', '/admin/orders/issues?status=resolved', `/admin/orders/issues/${ot}`, '/admin/orders/abandoned', `/admin/orders/abandoned/${ck.id}`, '/admin/orders/drafts', '/admin/theme/preferences', '/admin/subscriptions']) { const a = await axeScan(admin, p); ok(!a, `axe: ${p}`, a); }
  x = await admin.follow(await admin.post(`/admin/orders/abandoned/${ck.id}/email`, {}));
  const link = lastLink('http://localhost:8787/shop/recover/[\\w-]+');
  ok(x.text.includes('Recovery email sent') && !!link && /subject="You left something in your cart"/.test(fs.readFileSync(LOG, 'utf8').slice(-20000)), 'staff email a recovery link', link);
  ok(!!one("SELECT 1 x FROM cms_pii_access WHERE action = 'Emailed a cart recovery link'"), 'sending it is in the access log');
  x = await admin.follow(await admin.post(`/admin/orders/abandoned/${ck.id}/email`, {}));
  ok(x.text.includes('less than 10 minutes ago'), 'a second email right away is refused');
  // The shopper opens the link on another device: the cart comes back, and that browser takes over the checkout.
  const phone = new Browser();
  x = await phone.get(pathOf(link));
  const rec = JSON.parse((x.text.match(/data-recover="([^"]*)"/) || [])[1]?.replace(/&quot;/g, '"').replace(/&amp;/g, '&') || '{}');
  ok(x.status === 200 && rec.lines?.[0]?.slug === WHITE && rec.lines[0].quantity === 3 && rec.email === 'cart.leaver@example.com' && /^[\w-]{32,64}$/.test(rec.token || ''), 'the recovery link restores the cart and the email');
  ok(one(`SELECT token_hash h FROM checkouts WHERE id = '${ck.id}'`).h !== ck.token_hash, 'the browser that opened it gets a new checkout token');
  const placed = await phone.req('POST', '/api/cms/orders', { json: shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'cart.leaver@example.com' } }), origin: W, headers: { 'x-bp-checkout': rec.token } });
  const done = one(`SELECT * FROM checkouts WHERE id = '${ck.id}'`);
  ok(placed.status === 201 && done.completed_at && done.recovered === 1 && done.pii === null && done.order_id === JSON.parse(placed.text).orderId, 'the order completes the checkout as recovered and erases its email', placed.status + ' ' + placed.text.slice(0, 120));
  x = await admin.get('/admin/orders/abandoned?status=recovered');
  ok(x.text.includes('Recovered') && x.text.includes(`Order ${done.order_id}`), 'it is listed under Recovered, with its order');
  x = await phone.get(pathOf(link));
  ok(x.text.includes('This link has expired'), 'the link stops working once the order is sent');
  // Turned off: nothing is saved, and checkout says nothing about it.
  await admin.post('/admin/settings/checkout-text', { checkout_ack: '' });
  ok(!(await visitor.get('/shop/checkout')).text.includes('We save your cart'), 'turned off, checkout no longer mentions it');
  await save(new Browser(), { token: 'tok' + crypto.randomBytes(24).toString('base64url'), email: 'off@example.com' });
  ok(!one(`SELECT 1 x FROM checkouts WHERE email_idx = '${idx('off@example.com')}'`), 'turned off, nothing is saved');
  ok((await admin.get('/admin/orders/abandoned')).text.includes('Checkouts aren'), 'the list says checkouts are not being saved');
  await admin.post('/admin/settings/checkout-text', { checkout_ack: '', abandoned_checkouts: '1' });
  // Retention: an open checkout goes 30 days after its last change.
  await save(new Browser(), { token: 'tok' + crypto.randomBytes(24).toString('base64url'), email: 'old-cart@example.com' });
  sql(`UPDATE checkouts SET updated_at = updated_at - 31 * 86400 * 1000 WHERE email_idx = '${idx('old-cart@example.com')}'`);
  await fetch(`${W}/__scheduled?cron=23+*+*+*+*`); await sleep(1500);
  ok(!one(`SELECT 1 x FROM checkouts WHERE email_idx = '${idx('old-cart@example.com')}'`) && !!one(`SELECT 1 x FROM checkouts WHERE id = '${ck.id}'`), 'retention deletes an open checkout after 30 days and keeps the recovered one');
  // The automatic recovery email (Email → Automations → Abandoned checkout).
  const tickMin = async () => { await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500); };
  x = await admin.get('/admin/newsletter?tab=automations');
  ok(x.text.includes('Abandoned checkout') && one("SELECT enabled e FROM cms_email_automations WHERE key = 'abandoned'")?.e === 0, 'Email offers an abandoned-checkout automation, off by default');
  const autoForm = (hours) => ({ subject: 'Your cart misses you', preheader: 'Come back', 'b0.t': 'text', 'b0.text': 'We kept it for you.', hours, audience: 'everyone', op: 'save' });
  await admin.post('/admin/newsletter/automations/abandoned', autoForm('0'));
  ok(one("SELECT hours h FROM cms_email_automations WHERE key = 'abandoned'").h === 10, 'the delay must be 1 to 72 hours');
  await admin.post('/admin/newsletter/automations/abandoned', autoForm('1'));
  ok(one("SELECT hours h, subject s FROM cms_email_automations WHERE key = 'abandoned'").h === 1, 'the delay and content are saved');
  // A checkout left before the automation was on is never emailed.
  const early = new Browser();
  await save(early, { token: 'tok' + crypto.randomBytes(24).toString('base64url'), email: 'before-auto@example.com' });
  sql(`UPDATE checkouts SET updated_at = updated_at - 5 * 3600 * 1000, created_at = created_at - 5 * 3600 * 1000 WHERE email_idx = '${idx('before-auto@example.com')}'`);
  await admin.post('/admin/newsletter/automations/abandoned/toggle', {});
  ok(one("SELECT enabled e FROM cms_email_automations WHERE key = 'abandoned'").e === 1, 'it can be turned on');
  // Pretend it was turned on two hours ago, so a checkout can be an hour old without waiting.
  sql("UPDATE cms_email_automations SET enabled_at = enabled_at - 2 * 3600 * 1000 WHERE key = 'abandoned'");
  ok((await visitor.get('/shop/checkout')).text.includes('may send you one reminder'), 'checkout then says one reminder may be sent');
  ok((await admin.get('/admin/orders/abandoned')).text.includes('Automatic recovery email: <b>on</b>'), 'Abandoned checkouts says the automatic email is on');
  // One left after: emailed once, an hour later.
  await save(new Browser(), { token: 'tok' + crypto.randomBytes(24).toString('base64url'), email: 'auto-cart@example.com', name: 'Auto Cart' });
  await tickMin();
  ok(!/to=auto-cart@example\.com subject="Your cart misses you"/.test(fs.readFileSync(LOG, 'utf8')), 'nothing is sent before the delay');
  sql(`UPDATE checkouts SET updated_at = updated_at - 61 * 60 * 1000, created_at = created_at - 61 * 60 * 1000 WHERE email_idx = '${idx('auto-cart@example.com')}'`);
  // The shopper who already ordered since gets nothing, even with another checkout left.
  await save(new Browser(), { token: 'tok' + crypto.randomBytes(24).toString('base64url'), email: 'cart.leaver@example.com' });
  sql(`UPDATE checkouts SET updated_at = updated_at - 61 * 60 * 1000, created_at = created_at - 90 * 60 * 1000 WHERE email_idx = '${idx('cart.leaver@example.com')}' AND completed_at IS NULL`);
  await tickMin();
  let ml = fs.readFileSync(LOG, 'utf8');
  ok(/to=auto-cart@example\.com subject="Your cart misses you"\n[\s\S]{0,400}We kept it for you\.[\s\S]{0,400}http:\/\/localhost:8787\/shop\/recover\/[\w-]+/.test(ml), 'after the delay the shopper gets the email with their cart and a recovery link');
  ok(!/to=before-auto@example\.com subject="Your cart misses you"/.test(ml), 'a checkout left before it was turned on is not emailed');
  ok(!/to=cart\.leaver@example\.com subject="Your cart misses you"/.test(ml), 'someone who ordered since is not emailed');
  await tickMin();
  ml = fs.readFileSync(LOG, 'utf8');
  ok((ml.match(/to=auto-cart@example\.com subject="Your cart misses you"/g) ?? []).length === 1 && one("SELECT sent_count n FROM cms_email_automations WHERE key = 'abandoned'").n === 1, 'it is sent once');
  const autoRow = one(`SELECT * FROM checkouts WHERE email_idx = '${idx('auto-cart@example.com')}'`);
  ok(autoRow.recovery_sent_at && autoRow.recovery_count === 1, 'the checkout shows the email as sent');
  x = await admin.post('/admin/newsletter/automations/abandoned/test', { email: 'owner-test@example.com' });
  ok(/to=owner-test@example\.com subject="\[TEST\] Your cart misses you"/.test(fs.readFileSync(LOG, 'utf8')), 'a test send shows a sample cart');
  await admin.post('/admin/newsletter/automations/abandoned/toggle', {});
  sql('DELETE FROM cms_login_attempts');
}

console.log('Online store password');
{
  sql('DELETE FROM cms_login_attempts');
  let x = await admin.get('/admin/theme/preferences');
  ok(x.status === 200 && x.text.includes('Restrict access to visitors with the password') && x.text.includes('href="/admin/theme/preferences"'), 'Online store → Preferences has password protection, linked from the menu');
  x = await admin.follow(await admin.post('/admin/theme/preferences', { storefront_lock: '1', storefront_password: '' }));
  ok(x.text.includes('Enter a password') && !one("SELECT value v FROM cms_settings WHERE key = 'storefront_lock'")?.v, 'turning it on needs a password');
  x = await admin.follow(await admin.post('/admin/theme/preferences', { storefront_lock: '1', storefront_password: 'open sesame', storefront_message: 'Doors open in spring.' }));
  ok(x.text.includes('Your store is password protected') && !x.text.includes('open sesame') && x.text.includes('A password is set'), 'the owner turns it on; the page says a password is set but never shows it');
  ok(/^h1:pbkdf2p\$/.test(one("SELECT value v FROM cms_settings WHERE key = 'storefront_password'")?.v ?? ''), 'the store password is stored as a peppered hash, not as text');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what LIKE 'Online store: password protection turned on%'") && !one("SELECT 1 x FROM cms_activity WHERE what LIKE '%open sesame%'"), 'the change is logged without the password');
  const v = new Browser();
  x = await v.get('/shop?sort=new');
  ok(x.status === 302 && x.loc === '/password?next=%2Fshop%3Fsort%3Dnew' && x.headers.get('cache-control') === 'no-store', 'a visitor is sent to the password page, keeping where they were going');
  x = await v.get('/');
  ok(x.status === 302 && x.loc === '/password', 'the home page too');
  x = await v.get('/password');
  ok(x.status === 200 && x.text.includes('Doors open in spring.') && x.text.includes('name="tag" value="password-page"') && /<meta name="robots" content="noindex"/.test(x.text) && !x.text.includes('open sesame'), 'the password page shows the message and a sign-up, is not indexed, and never shows the password');
  ok(!x.text.includes('data-cart-link'), 'the password page has no header or cart');
  ok((await v.get('/robots.txt')).text.includes('Disallow: /'), 'robots.txt asks crawlers to stay out');
  x = await v.req('POST', '/api/cms/orders', { json: {} });
  ok(x.status === 401 && JSON.parse(x.text).error === 'storefront_locked', 'the checkout API is locked too');
  ok((await v.get('/account/login')).loc?.startsWith('/password?next='), 'customer accounts are behind the password too');
  ok(!(await v.get('/admin/login')).loc?.startsWith('/password'), 'the admin stays reachable');
  await v.post('/api/cms/newsletter', { email: 'early-bird@example.com', tag: 'password-page' }, { headers: { referer: `${W}/password` } });
  ok(one(`SELECT source FROM cms_subscribers WHERE email = '${idx('early-bird@example.com')}'`)?.source === 'form:password-page', 'a sign-up on the password page is tagged password-page');
  x = await v.post('/password', { password: 'open says me', next: '/shop' });
  ok(x.status === 401 && x.text.includes('isn’t right') && !v.jar.has('bp_storepass'), 'a wrong password is refused');
  x = await v.post('/password', { password: 'open sesame', next: '//evil.example.com' });
  ok(x.status === 303 && x.loc === '/' && v.jar.has('bp_storepass'), 'the right password lets the visitor in, and never redirects off the store');
  ok((await v.get('/shop')).status === 200 && (await v.get('/password')).status === 302, 'the visitor can now browse; the password page sends them on');
  const staffView = new Browser(); staffView.jar = new Map(admin.jar);
  x = await staffView.get('/admin/theme/view-store');
  ok(x.loc === '/' && (await staffView.get('/shop')).status === 200, 'staff open the store from the admin without the password');
  const home = (await admin.get('/admin')).text;
  ok(home.includes('Your online store is password protected'), 'the admin home says the store is password protected');
  // Throttle: ten tries per 15 minutes per IP.
  const g = new Browser();
  let last;
  for (let i = 0; i < 11; i++) last = await g.post('/password', { password: `guess-${i}` });
  ok(last.status === 429 && last.text.includes('Too many tries'), 'guessing is throttled');
  sql('DELETE FROM cms_login_attempts');
  // Saving with the field left empty, or with the same password typed again, keeps everyone in.
  const pwChanges = () => one("SELECT COUNT(*) n FROM cms_activity WHERE what LIKE '%store password changed%'")?.n ?? 0;
  const changesBefore = pwChanges();
  await admin.post('/admin/theme/preferences', { storefront_lock: '1', storefront_password: '', storefront_message: 'Doors open in spring.' });
  await admin.post('/admin/theme/preferences', { storefront_lock: '1', storefront_password: 'open sesame', storefront_message: 'Doors open in spring.' });
  ok((await v.get('/shop')).status === 200 && pwChanges() === changesBefore, 'saving with the field empty or the same password keeps the password and the visitors in');
  // A plain-text password saved before 1.6.0 still works, and is hashed when a visitor enters it.
  sql("UPDATE cms_settings SET value = 'old sesame' WHERE key = 'storefront_password'");
  const legacy = new Browser();
  x = await legacy.post('/password', { password: 'old sesame', next: '/shop' });
  ok(x.status === 303 && (await legacy.get('/shop')).status === 200, 'a plain-text password from before 1.6.0 still lets visitors in');
  ok(/^h1:pbkdf2p\$/.test(one("SELECT value v FROM cms_settings WHERE key = 'storefront_password'")?.v ?? ''), 'and is replaced by its hash once entered');
  // ... or by the every-minute job.
  sql("UPDATE cms_settings SET value = 'old sesame' WHERE key = 'storefront_password'");
  for (let i = 0; i < 5 && !/^h1:/.test(one("SELECT value v FROM cms_settings WHERE key = 'storefront_password'")?.v ?? ''); i++) { await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500); }
  ok(/^h1:pbkdf2p\$/.test(one("SELECT value v FROM cms_settings WHERE key = 'storefront_password'")?.v ?? ''), 'the every-minute job hashes a plain-text store password');
  ok((await (async () => { const b = new Browser(); return b.post('/password', { password: 'old sesame', next: '/shop' }); })()).status === 303, 'the hashed password still lets visitors in');
  // A new password signs everyone out of the preview.
  await admin.post('/admin/theme/preferences', { storefront_lock: '1', storefront_password: 'new sesame', storefront_message: 'Doors open in spring.' });
  ok((await v.get('/shop')).status === 302, 'changing the password asks visitors for the new one');
  const pw = await v.get('/password');
  const a = await axeScan(v, '/password'); ok(!a, 'axe: /password', a);
  ok(pw.status === 200, 'the password page loads for axe');
  // The password page is a theme template, edited in the theme editor.
  const edData = JSON.parse((await admin.get('/admin/theme/editor')).text.match(/id="editor-data">([\s\S]*?)<\/script>/)[1]);
  ok(edData.pages.some((p) => p[0] === 'password') && edData.theme.groups.password?.[0]?.type === 'password-main' && edData.schema.sections['password-main'], 'the theme editor offers the Password page template');
  const pwDraft = JSON.parse(JSON.stringify(edData.theme));
  pwDraft.groups.password[0].settings.heading = 'Something new is coming';
  pwDraft.groups.password[0].settings.signup_button = 'Keep me posted';
  pwDraft.groups.password.push({ id: 'pw-faq', type: 'rich-text', settings: {}, blocks: [{ id: 'pw-faq-h', type: 'heading', settings: { text: 'Made in small batches' } }] });
  x = await admin.req('POST', '/admin/theme/frame?page=password', { json: pwDraft });
  ok(x.status === 200 && x.text.includes('Something new is coming') && x.text.includes('Made in small batches') && x.text.includes('data-t-section="password-main"') && !x.text.includes('data-cart-link'), 'the editor previews the password page with its sections, without header or footer');
  x = await admin.req('POST', '/admin/theme/draft', { json: pwDraft });
  ok(x.status === 200, 'the password page draft saves', x.text.slice(0, 200));
  await admin.post('/admin/theme/publish', {});
  x = await v.get('/password');
  ok(x.text.includes('Something new is coming') && x.text.includes('Keep me posted') && x.text.includes('Made in small batches') && x.text.includes('Doors open in spring.') && !x.text.includes('data-t-section'), 'published, visitors see the edited password page with the message from Preferences');
  // Turning it off opens the store.
  await admin.post('/admin/theme/preferences', { storefront_password: 'new sesame', storefront_message: '' });
  ok((await new Browser().get('/shop')).status === 200 && (await new Browser().get('/password')).loc === '/', 'turned off, the store is open and /password goes home');
  ok(!(await admin.get('/admin')).text.includes('Your online store is password protected'), 'the admin banner is gone');
}

console.log('Pay what you want and tips');
{
  const PW = 'name-your-price';
  const pwBuyer = (email) => ({ ...shopOrder().buyer, email });
  const placeOk = (x) => x.status === 201 && !!JSON.parse(x.text).orderId;
  const lineOf = (id) => one(`SELECT * FROM order_lines WHERE order_id = '${id}'`);
  // Admin: the price is the minimum; 0 is refused.
  r = await admin.post('/admin/products/new', { ...newProduct, slug: PW, name: 'Name Your Price', price: '0.00', status: 'active', mintage: '', pwyw: '1', pwyw_suggested: '15.00' });
  ok(!one(`SELECT slug FROM products WHERE slug = '${PW}'`) && r.text.includes('minimum price above 0'), 'pwyw: a minimum of 0 is refused, with the reason');
  r = await admin.post('/admin/products/new', { ...newProduct, slug: PW, name: 'Name Your Price', price: '5.00', status: 'active', mintage: '', pwyw: '1', pwyw_suggested: '3.00' });
  ok(!one(`SELECT slug FROM products WHERE slug = '${PW}'`), 'pwyw: a suggestion below the minimum is refused');
  r = await admin.post('/admin/products/new', { ...newProduct, slug: PW, name: 'Name Your Price', price: '5.00', status: 'active', mintage: '', pwyw: '1', pwyw_suggested: '15.00', pwyw_max: '100.00' });
  const pwRow = one(`SELECT price_cents, pwyw, pwyw_suggested, pwyw_max FROM products WHERE slug = '${PW}'`);
  ok(r.loc === `/admin/products/${PW}` && pwRow?.pwyw === 1 && pwRow.price_cents === 500 && pwRow.pwyw_suggested === 1500 && pwRow.pwyw_max === 10000, 'pwyw: the product stores its minimum, suggestion and maximum', JSON.stringify(pwRow));
  sql(`UPDATE stock SET qty = 40 WHERE slug = '${PW}'`);
  let pg = await admin.get(`/admin/products/${PW}`);
  ok(pg.text.includes('name="pwyw" value="1" checked') && pg.text.includes('name="pwyw_suggested" value="15.00"') && pg.text.includes('name="pwyw_max" value="100.00"'), 'pwyw: the edit form shows the terms');
  await admin.post(`/admin/products/${PW}/plans`, { interval_count: '1', interval: 'month', discount_pct: '' });
  ok(!one(`SELECT id FROM subscription_plans WHERE product_slug = '${PW}'`), 'pwyw: a subscription plan is refused on a pay-what-you-want product');
  r = await admin.post(`/admin/products/${PW}/options`, { name_0: 'Size', values_0: 'S, M' });
  ok(one(`SELECT options FROM products WHERE slug = '${PW}'`).options === '[]', 'pwyw: options are refused while it is on');
  await admin.post(`/admin/products/${WHITE}/plans`, { interval_count: '2', interval: 'month', discount_pct: '' });
  const whitePlan = one(`SELECT id FROM subscription_plans WHERE product_slug = '${WHITE}' AND active = 1`);
  if (whitePlan) {
    const wf = await admin.get(`/admin/products/${WHITE}`);
    const field = (n) => (wf.text.match(new RegExp(`name="${n}" value="([^"]*)"`)) || [])[1] ?? '';
    await admin.post(`/admin/products/${WHITE}`, { name: 'Silver Bar 1 oz', price: field('price'), status: 'active', sort: field('sort'), mintage: field('mintage'), weight: field('weight'), description: '', specs: '', pwyw: '1' });
    ok(one(`SELECT pwyw FROM products WHERE slug = '${WHITE}'`).pwyw === 0, 'pwyw: a product with subscription plans cannot become pay what you want');
    sql(`UPDATE subscription_plans SET active = 0 WHERE id = ${whitePlan.id}`);
  }

  // Storefront: an amount field prefilled with the suggestion.
  pg = await visitor.get(`/shop/${PW}`);
  ok(pg.text.includes('id="pwyw-amount"') && pg.text.includes('value="15.00"') && pg.text.includes('at least €5.00') && pg.text.includes('up to €100.00'), 'pwyw: the product page asks for the price, prefilled with the suggestion');
  const pwData = JSON.parse(pg.text.match(/id="shop-data">([\s\S]*?)<\/script>/)[1]);
  ok(pwData.products[PW]?.pwyw?.min === 500 && pwData.products[PW].pwyw.max === 10000, 'pwyw: the page data carries the bounds for the script');

  // At the minimum, and above it.
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 1, amount: 500 }], buyer: pwBuyer('pwyw.min@example.com') }));
  const pMin = JSON.parse(r.text).orderId;
  let o = pMin ? order(pMin) : null;
  ok(placeOk(r) && o.total_cents === 500 && lineOf(pMin).chosen_amount === 500 && lineOf(pMin).unit_price_cents === 500, 'pwyw: buying at the minimum', r.text);
  ok(o && (await invoice(o.btcpay_invoice_id)).amount === (o.invoice_total_cents / 100).toFixed(2) && o.invoice_total_cents >= 500 + (o.shipping_cents ?? 0), 'pwyw: the invoice is for the chosen amount plus shipping', JSON.stringify(o));
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 2, amount: 2550 }], buyer: pwBuyer('pwyw.above@example.com') }));
  const pAbove = JSON.parse(r.text).orderId;
  o = pAbove ? order(pAbove) : null;
  ok(placeOk(r) && o.subtotal_cents === 5100 && o.total_cents === 5100 && lineOf(pAbove).line_cents === 5100, 'pwyw: buying above the minimum', r.text);

  // Below it, missing, tampered: refused, nothing held.
  const held = qty(PW);
  const refusedAmount = async (line, label) => {
    const x = await checkout(shopOrder({ lines: [line], buyer: pwBuyer('pwyw.tamper@example.com') }));
    const b = JSON.parse(x.text || '{}');
    ok(x.status === 400 && b.field === 'lines.amount' && qty(PW) === held, `pwyw: ${label} is refused`, x.text);
  };
  await refusedAmount({ slug: PW, qty: 1, amount: 499 }, 'an amount below the minimum');
  await refusedAmount({ slug: PW, qty: 1, amount: 10001 }, 'an amount above the maximum');
  await refusedAmount({ slug: PW, qty: 1 }, 'a missing amount');
  await refusedAmount({ slug: PW, qty: 1, amount: '1500' }, 'an amount sent as text');
  await refusedAmount({ slug: PW, qty: 1, amount: 15.5 }, 'a fractional amount');
  await refusedAmount({ slug: PW, qty: 1, amount: -1500 }, 'a negative amount');
  await refusedAmount({ slug: PW, qty: 1, amount: 1e300 }, 'an absurd amount');
  await refusedAmount({ slug: PW, qty: 1, priceCents: 1, unitPriceCents: 1, lineCents: 1 }, 'a price sent by the browser instead of an amount');
  await refusedAmount({ slug: WHITE, qty: 1, amount: 1 }, 'an amount on a fixed-price product');
  ok(!one("SELECT id FROM orders WHERE id IN (SELECT order_id FROM order_lines WHERE slug = 'silver-bar-1oz' AND unit_price_cents = 1)"), 'pwyw: no fixed-price line was ever priced from the browser');
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 1, amount: 1500, plan: 1 }], buyer: pwBuyer('pwyw.plan@example.com') }));
  ok(r.status === 400 && JSON.parse(r.text).field === 'lines.plan', 'pwyw: it cannot be bought as a subscription');

  // The totals preview prices the amount and names a bad one.
  r = await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: PW, qty: 2, amount: 1234 }, { slug: WHITE, qty: 1 }] }, origin: W });
  let pv = JSON.parse(r.text);
  const whiteCents = one(`SELECT price_cents FROM products WHERE slug = '${WHITE}'`).price_cents;
  ok(pv.subtotalCents === 2468 + whiteCents && pv.lineErrors.length === 0, 'pwyw: the totals preview prices the chosen amount', r.text);
  r = await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: PW, qty: 1, amount: 1 }] }, origin: W });
  pv = JSON.parse(r.text);
  ok(pv.subtotalCents === 0 && pv.lineErrors[0]?.slug === PW, 'pwyw: the preview leaves out and names an amount it would refuse', r.text);

  // Tips: off by default.
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 2, amount: 2000 }], buyer: pwBuyer('pwyw.tipoff@example.com'), tip: { percent: 10 } }));
  ok(r.status === 400 && JSON.parse(r.text).field === 'tip', 'tips: refused while the shop offers none', r.text);
  ok(!(await visitor.get('/shop/checkout')).text.includes('id="tip-box"'), 'tips: no tip box at checkout by default');
  const phone = one("SELECT value v FROM cms_settings WHERE key = 'phone_policy'")?.v ?? 'required';
  const ckText = { checkout_ack: '', abandoned_checkouts: '1', phone_policy: phone };
  await admin.post('/admin/settings/checkout-text', { ...ckText, tips_enabled: '1', tip_percents: '5, 10, 50', tip_custom: '1', tip_max_percent: '20' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'tips_enabled'")?.v !== '1', 'tips: a suggested percentage above the cap is refused');
  await admin.post('/admin/settings/checkout-text', { ...ckText, tips_enabled: '1', tip_percents: '5, 10, 15', tip_custom: '1', tip_max_percent: '20' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'tips_enabled'")?.v === '1' && one("SELECT value v FROM cms_settings WHERE key = 'tip_percents'")?.v === '5,10,15', 'tips: the owner turns them on with three percentages');
  pg = await visitor.get('/shop/checkout');
  ok(pg.text.includes('id="tip-box"') && pg.text.includes('value="p10"') && pg.text.includes('value="custom"') && pg.text.includes('up to 20%'), 'tips: checkout offers no tip, the percentages and a custom amount');

  // Same goods with and without a tip: same shipping and VAT; the tip is its own amount on top.
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 2, amount: 2000 }], buyer: pwBuyer('pwyw.notip@example.com') }));
  const noTip = order(JSON.parse(r.text).orderId);
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 2, amount: 2000 }], buyer: pwBuyer('pwyw.tip@example.com'), tip: { percent: 10 } }));
  const tipId = JSON.parse(r.text).orderId;
  const withTip = tipId ? order(tipId) : null;
  ok(placeOk(r) && withTip.tip_cents === 400 && withTip.total_cents === 4400 && withTip.subtotal_cents === 4000 && withTip.tip_max_pct === 20, 'tips: 10% of the items is added to the order', r.text);
  ok(withTip && withTip.shipping_cents === noTip.shipping_cents && withTip.vat_cents === noTip.vat_cents && withTip.invoice_total_cents === noTip.invoice_total_cents + 400, 'tips: no shipping or VAT on the tip; the invoice grows by exactly the tip', JSON.stringify({ withTip, noTip }));
  ok((await invoice(withTip.btcpay_invoice_id)).amount === (withTip.invoice_total_cents / 100).toFixed(2), 'tips: the BTCPay invoice includes the tip');
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 2, amount: 2000 }], buyer: pwBuyer('pwyw.tip12@example.com'), tip: { percent: 12 } }));
  ok(r.status === 400 && JSON.parse(r.text).field === 'tip', 'tips: a percentage the shop does not offer is refused');
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 2, amount: 2000 }], buyer: pwBuyer('pwyw.tipcap@example.com'), tip: { cents: 801 } }));
  ok(r.status === 400 && JSON.parse(r.text).field === 'tip', 'tips: a custom tip above the cap is refused');
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 2, amount: 2000 }], buyer: pwBuyer('pwyw.tipcap@example.com'), tip: { cents: 800 } }));
  ok(placeOk(r) && order(JSON.parse(r.text).orderId).tip_cents === 800, 'tips: a custom tip at the cap is taken');
  r = await checkout(shopOrder({ lines: [{ slug: PW, qty: 1, amount: 2000 }], buyer: pwBuyer('pwyw.tipneg@example.com'), tip: { cents: -100 } }));
  ok(r.status === 400, 'tips: a negative tip is refused');
  r = await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: PW, qty: 2, amount: 2000 }], tip: { percent: 15 } }, origin: W });
  pv = JSON.parse(r.text);
  ok(pv.tipCents === 600 && pv.totalCents === 4600, 'tips: the preview shows the tip and the total with it', r.text);

  // Order pages, summary, export, webhook body.
  pg = await admin.get(`/admin/orders/${tipId}`);
  ok(pg.text.includes('Tip from the buyer') && pg.text.includes('the buyer chose €20.00 each'), 'admin: the order shows the buyer’s chosen amount and the tip as its own line');
  pg = await new Browser().get(guestLinkFor(tipId));
  ok(pg.text.includes('Your price: €20.00 each') && pg.text.includes('>Tip<'), 'buyer: the order page shows the chosen price and the tip');
  ok((await admin.get('/admin/orders/export.csv')).text.split('\n')[0].includes('tip_cents'), 'admin: the orders export has a tip column');

  // Paid: a refund never exceeds what was paid, tip included.
  await mock(`/_set/${withTip.btcpay_invoice_id}`, { status: 'Settled' });
  await mock(`/_webhook/${withTip.btcpay_invoice_id}`, { type: 'InvoiceSettled' });
  ok(order(tipId).status === 'paid', 'pwyw: the tipped order is paid');
  const paidCents = order(tipId).invoice_total_cents;
  r = await admin.post(`/admin/orders/${tipId}/refund`, { amount: ((paidCents + 1) / 100).toFixed(2) });
  ok(!one(`SELECT id FROM order_refunds WHERE order_id = '${tipId}'`), 'refunds: more than was paid is refused');
  r = await admin.post(`/admin/orders/${tipId}/refund`, { amount: ((paidCents - 100) / 100).toFixed(2) });
  r = await admin.post(`/admin/orders/${tipId}/refund`, { amount: '1.01' });
  r = await admin.post(`/admin/orders/${tipId}/refund`, { amount: '1.00' });
  const refunded = one(`SELECT COALESCE(SUM(amount_cents), 0) n, COUNT(*) c FROM order_refunds WHERE order_id = '${tipId}'`);
  ok(refunded.n === paidCents && refunded.c === 2, 'refunds: the paid amount (tip included) can be refunded, and not a cent more', JSON.stringify(refunded));

  // A tampered amount is caught before any new invoice is created.
  sql(`UPDATE order_lines SET chosen_amount = 100 WHERE order_id = '${pAbove}'`);
  sql(`UPDATE cms_order_meta SET flag = 'invoice_expired' WHERE order_id = '${pAbove}'`);
  const before = (await invoices()).length;
  r = await admin.post(`/admin/orders/${pAbove}/invoice`, { shipping: '0' });
  ok((await invoices()).length === before && one(`SELECT flag FROM cms_order_meta WHERE order_id = '${pAbove}'`).flag === 'needs_attention', 'pwyw: a stored amount that no longer fits its bounds is never re-invoiced; the order needs attention');

  // Abandoned checkout: the recovery link brings back the chosen amount.
  const ckToken = 'pwywCheckoutToken_' + 'a'.repeat(30);
  await visitor.req('POST', '/api/cms/checkouts', { json: { token: ckToken, email: 'pwyw.abandon@example.com', name: 'A', country: 'Germany', lines: [{ slug: PW, qty: 1, amount: 4200 }], discountCode: '' }, origin: W });
  const ck = one(`SELECT id, subtotal_cents, lines FROM checkouts WHERE subtotal_cents = 4200`);
  ok(ck && JSON.parse(ck.lines)[0].amount === 4200, 'abandoned checkouts: the chosen amount is saved and priced', JSON.stringify(ck));

  // BTC-priced pay what you want: the mock serves a rate (BTC_RATE_URL), the amount is in sats.
  await mock('/_rate', { EUR: 90000 });
  r = await admin.post('/admin/products/new', { ...newProduct, slug: 'btc-name-price', name: 'BTC Name Price', price: '0.0001', price_unit: 'btc', status: 'active', mintage: '', pwyw: '1', pwyw_suggested: '0.0005' });
  ok(one("SELECT price_cents, price_unit, pwyw, pwyw_suggested FROM products WHERE slug = 'btc-name-price'")?.pwyw_suggested === 50000, 'pwyw: a BTC-priced product stores its terms in sats');
  sql("UPDATE stock SET qty = 10 WHERE slug = 'btc-name-price'");
  pg = await visitor.get('/shop/btc-name-price');
  ok(pg.text.includes('Name your price (BTC)') && pg.text.includes('value="0.0005"'), 'pwyw: the BTC product page asks for the price in BTC');
  r = await checkout(shopOrder({ lines: [{ slug: 'btc-name-price', qty: 2, amount: 50000 }], buyer: pwBuyer('pwyw.btc@example.com') }));
  const bId = JSON.parse(r.text).orderId;
  const bl = bId ? lineOf(bId) : null;
  ok(placeOk(r) && bl.chosen_unit === 'btc' && bl.chosen_amount === 50000 && bl.unit_price_cents === 4500 && bl.line_cents === 9000 && order(bId).total_cents === 9000, 'pwyw: a BTC-priced product is bought for the chosen sats, invoiced at the rate', r.text);
  r = await checkout(shopOrder({ lines: [{ slug: 'btc-name-price', qty: 1, amount: 9999 }], buyer: pwBuyer('pwyw.btclow@example.com') }));
  ok(r.status === 400 && JSON.parse(r.text).field === 'lines.amount', 'pwyw: below the BTC minimum is refused');
  pg = await admin.get(`/admin/orders/${bId}`);
  ok(pg.text.includes('the buyer chose 0.0005 BTC each'), 'admin: the order shows the BTC amount the buyer chose');
  await mock('/_rate', {});

  await admin.post('/admin/settings/checkout-text', { ...ckText, tips_enabled: '', tip_percents: '5, 10, 15', tip_custom: '1', tip_max_percent: '25' });
}

console.log('Privacy shipping kit');
{
  // A pickup rate whose address must not show anywhere before the order is paid.
  const ADDR = 'Courtyard 9, Hidden Lane 42';
  const HOW = 'Knock at the blue side door';
  const AREA = 'De Pijp, Amsterdam';
  let x;
  sql(`UPDATE stock SET qty = 100 WHERE slug = '${WHITE}'`);
  // Turns abandoned checkouts on and the store-wide phone back to required (the form's default).
  await admin.post('/admin/settings/checkout-text', { checkout_ack: '', abandoned_checkouts: '1' });
  const kRate = (i, kind, name, price, extra = {}) => ({ ...zRate(i, name, price), [`rate_kind_${i}`]: kind, [`rate_area_${i}`]: extra.area ?? '', [`rate_address_${i}`]: extra.address ?? '', [`rate_instructions_${i}`]: extra.instructions ?? '' });
  x = await admin.post('/admin/settings/shipping/new', { name: 'Netherlands', scope: 'list', countries: ['NL'], phone: 'off', ...kRate(0, 'pickup', 'Collect', '0', { address: ADDR }) });
  ok(x.text.includes('a pickup needs an area'), 'kit: a pickup rate needs a public area');
  x = await admin.post('/admin/settings/shipping/new', { name: 'Netherlands', scope: 'list', countries: ['NL'], phone: 'off', ...kRate(0, 'pickup', 'Collect', '0', { area: AREA }) });
  ok(x.text.includes('a pickup needs the pickup address'), 'kit: and the pickup address');
  x = await admin.post('/admin/settings/shipping/new', { name: 'Netherlands', scope: 'list', countries: ['NL'], phone: 'off',
    ...kRate(0, 'ship', 'Standard NL', '9'), ...kRate(1, 'pickup', 'Collect in Amsterdam', '0', { area: AREA, address: ADDR, instructions: HOW }), ...kRate(2, 'locker', 'Parcel locker NL', '3', { area: 'not kept', address: 'not kept' }) });
  const nl = one("SELECT * FROM shipping_zones WHERE name = 'Netherlands'");
  const nlRates = sql(`SELECT id, name, kind, pickup_area, pickup_address, pickup_instructions FROM shipping_rates WHERE zone_id = ${nl?.id} ORDER BY position`);
  ok(x.loc === '/admin/settings/shipping' && nl.phone === 'off' && nlRates.map((r) => r.kind).join() === 'ship,pickup,locker' && nlRates[1].pickup_address === ADDR && nlRates[2].pickup_address === '' && nlRates[2].pickup_area === '', 'kit: a zone with a pickup, a locker and its own phone rule is saved; only a pickup keeps an address', JSON.stringify(nlRates));
  const [shipR, pickR, lockR] = nlRates.map((r) => r.id);
  x = await admin.get(`/admin/settings/shipping/${nl.id}`);
  ok(x.text.includes(`value="${ADDR}"`) && /<option value="off" selected/.test(x.text), 'kit: the zone form shows the pickup address and the zone phone rule to staff');
  x = await admin.get('/admin/settings/shipping');
  ok(x.text.includes(`Pickup · ${AREA}`) && x.text.includes('Phone not asked') && !x.text.includes(ADDR), 'kit: the zone list names the area, not the address');
  const axeZone = await axeScan(admin, `/admin/settings/shipping/${nl.id}`); ok(!axeZone, 'axe: zone form with pickup fields', axeZone);

  // Storefront HTML and structured data, before anything is paid.
  for (const p of ['/', '/shop', `/shop/${WHITE}`, '/shop/cart', '/shop/checkout', '/sitemap.xml', '/pay-with-bitcoin', '/search?q=silver']) {
    const t = (await visitor.get(p)).text;
    ok(!t.includes(ADDR) && !t.includes(HOW), `kit: ${p} never shows the pickup address`);
  }
  x = await visitor.get('/shop/checkout');
  ok(x.text.includes('id="f-locker"') && x.text.includes('id="pickup-note"') && x.text.includes('id="address-fields"'), 'kit: checkout has the locker field and the pickup note, switched by the shipping option');
  // The totals preview (cart and checkout API).
  const prev = await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: WHITE, qty: 1 }], country: 'Netherlands' }, origin: W });
  const pj = JSON.parse(prev.text);
  ok(!prev.text.includes(ADDR) && !prev.text.includes(HOW) && pj.shipping.rates.some((r) => r.kind === 'pickup' && r.area === AREA) && pj.shipping.rates.some((r) => r.kind === 'locker'), 'kit: the checkout preview names the pickup area and the locker option, never the address', prev.text.slice(0, 400));
  ok(pj.shipping.selected === shipR && pj.shipping.phone === 'off', 'kit: by default it picks the rate that ships, and says the zone asks no phone');
  ok(JSON.parse((await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: WHITE, qty: 1 }], country: 'Germany' }, origin: W })).text).shipping.phone === 'required', 'kit: another zone follows the store setting');
  // The checkout script: the shipping option decides which fields are asked, and what leaves the browser.
  {
    const { JSDOM: KDOM, VirtualConsole: KVC } = await import('jsdom');
    const page = await visitor.get('/shop/checkout');
    const kd = new KDOM(page.text, { url: `${W}/shop/checkout`, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new KVC() });
    const kw = kd.window, k$ = kw.document;
    let sentOrder = null;
    kw.fetch = async (u, init = {}) => {
      const path = String(u).replace(W, '');
      // jsdom has no fetch: a small stand-in that forwards to the Worker, and keeps the order to look at instead of sending it.
      const reply = (status, text) => ({ ok: status < 300, status, json: async () => JSON.parse(text), text: async () => text });
      if (path === '/api/cms/orders') { sentOrder = JSON.parse(init.body); return reply(400, JSON.stringify({ error: 'invalid', field: 'body' })); }
      const res = await fetch(W + path, { method: init.method ?? 'GET', headers: { 'content-type': 'application/json', origin: W }, body: init.body });
      return reply(res.status, await res.text());
    };
    kw.localStorage.setItem('bitpifyCart', JSON.stringify({ lines: [{ slug: WHITE, quantity: 1 }] }));
    kw.eval(fs.readFileSync(new URL('../public/js/shop.js', import.meta.url), 'utf8'));
    const until = async (cond) => { for (let i = 0; i < 50 && !cond(); i++) await sleep(50); return cond(); };
    const sel = k$.getElementById('f-country'); sel.value = 'Netherlands'; sel.dispatchEvent(new kw.Event('change', { bubbles: true }));
    const radios = () => [...k$.querySelectorAll('#shipping-options input[name="shipping-rate"]')];
    await until(() => radios().length === 3);
    const phoneBox = () => k$.getElementById('f-phone')?.closest('.field');
    ok(radios().length === 3 && k$.getElementById('shipping-options').textContent.includes(`Pickup · ${AREA}`) && phoneBox()?.hidden === true && !k$.getElementById('address-fields').hidden, 'kit (script): the Netherlands options show, the pickup with its area; the zone hides the phone; shipping asks for the address');
    const pick = radios().find((x) => Number(x.value) === pickR); pick.checked = true; pick.dispatchEvent(new kw.Event('change', { bubbles: true }));
    await sleep(200);
    ok(k$.getElementById('address-fields').hidden && k$.getElementById('locker-fields').hidden && !k$.getElementById('pickup-note').hidden && k$.getElementById('pickup-note').textContent.includes(AREA) && !k$.body.innerHTML.includes(ADDR), 'kit (script): a pickup hides the address fields and names only the area');
    for (const [id, v] of [['f-name', 'Noor Example'], ['f-email', 'kit.script@example.com'], ['f-address', 'Damrak 3'], ['f-city', 'Amsterdam'], ['f-postal', '1012'], ['f-phone', '+31 20 1']]) k$.getElementById(id).value = v;
    k$.getElementById('f-ack-pay').checked = true; k$.getElementById('f-ack-read').checked = true;
    k$.getElementById('order-form').dispatchEvent(new kw.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => sentOrder);
    ok(sentOrder && sentOrder.shippingRate === pickR && !('address' in sentOrder.buyer) && !('city' in sentOrder.buyer) && !('postalCode' in sentOrder.buyer) && sentOrder.buyer.phone === '', 'kit (script): a pickup order sends no street address and no phone', JSON.stringify(sentOrder));
    const lock = radios().find((x) => Number(x.value) === lockR); lock.checked = true; lock.dispatchEvent(new kw.Event('change', { bubbles: true }));
    await sleep(200);
    ok(k$.getElementById('address-fields').hidden && !k$.getElementById('locker-fields').hidden && k$.getElementById('pickup-note').hidden, 'kit (script): a locker asks for the locker id instead of the address');
    sentOrder = null;
    k$.getElementById('order-form').dispatchEvent(new kw.Event('submit', { bubbles: true, cancelable: true }));
    await sleep(200);
    ok(!sentOrder && !k$.getElementById('f-locker-error').hidden, 'kit (script): without a locker id the form is not sent');
    k$.getElementById('f-locker').value = 'LOCK-AMS-0001';
    k$.getElementById('order-form').dispatchEvent(new kw.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => sentOrder);
    ok(sentOrder?.buyer.locker === 'LOCK-AMS-0001' && !('address' in sentOrder.buyer), 'kit (script): a locker order sends the id, not the address');
    sel.value = 'Germany'; sel.dispatchEvent(new kw.Event('change', { bubbles: true }));
    await until(() => radios().length && !radios().some((x) => Number(x.value) === pickR));
    await sleep(100);
    ok(phoneBox()?.hidden === false && k$.getElementById('f-phone').required && !k$.getElementById('address-fields').hidden, 'kit (script): back in a zone that follows the store, the phone is required again and the address is asked');
    kw.close();
  }
  // With a subscription in the cart, only rates that deliver to an address are offered.
  {
    const plan = one("SELECT p.id, p.product_slug FROM subscription_plans p JOIN products x ON x.slug = p.product_slug WHERE p.active = 1 AND x.status = 'active' AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_slug = p.product_slug) LIMIT 1");
    if (plan) {
      const sp = JSON.parse((await visitor.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: plan.product_slug, qty: 1, plan: plan.id }], country: 'Netherlands' }, origin: W })).text);
      ok(sp.shipping && sp.shipping.rates.length > 0 && sp.shipping.rates.every((r) => r.kind === 'ship'), 'kit: with a subscription in the cart, pickup and locker options are left out', JSON.stringify(sp.shipping));
    }
  }
  // A webhook endpoint, to see what it would be sent.
  await admin.post('/admin/settings/webhooks/new', { url: 'https://hooks.example.com/kit', current: 'correct horse battery' });
  const logBefore = fs.readFileSync(LOG, 'utf8').length;
  const nlBuyer = (email, over = {}) => ({ name: 'Noor Example', email, country: 'Netherlands', ...over });
  // Pickup order: no phone (the zone asks none), a street address sent anyway is dropped.
  x = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: nlBuyer('kit.pickup@example.com', { address: 'Damrak 1', city: 'Amsterdam', postalCode: '1012' }), shippingRate: pickR }));
  const pk = JSON.parse(x.text);
  const pko = order(pk.orderId);
  ok(x.status === 201 && pko.shipping_kind === 'pickup' && pko.shipping_rate_id === pickR && /^[0-9a-f]{64}$/.test(pko.pickup_code_idx) && !x.text.includes(ADDR), 'kit: a pickup order is placed without a phone, the response says nothing of the address', x.text.slice(0, 300));
  ok(!JSON.stringify(sql(`SELECT * FROM orders WHERE id = '${pk.orderId}'`)).includes('Damrak') && !JSON.stringify(sql(`SELECT * FROM orders WHERE id = '${pk.orderId}'`)).includes(ADDR), 'kit: the order row holds neither the address sent nor the pickup address');
  x = await visitor.get(`/api/cms/orders/${pk.orderId}/summary?t=${encodeURIComponent(pk.receiptToken)}`);
  ok(x.status === 200 && !x.text.includes(ADDR), 'kit: the order summary API does not show it');
  const guest = guestLinkFor(pk.orderId);
  x = await new Browser().get(guest);
  ok(x.status === 200 && x.text.includes(AREA) && x.text.includes('appear here, and in the payment email, once the order is paid') && !x.text.includes(ADDR) && !x.text.includes(HOW) && !x.text.includes('pickup-code'), 'kit: before payment the order page shows only the area');
  // Staff see the code and the address on the order page; exports and webhooks get neither.
  x = await admin.get(`/admin/orders/${pk.orderId}`);
  const code = (x.text.match(/class="pickup-code">([A-Z0-9]{6})</) || [])[1];
  ok(!!code && x.text.includes(ADDR) && x.text.includes('The buyer sees the address and the pickup code only once the order is paid'), 'kit: staff see the pickup address and the code on the order page');
  x = await admin.get(`/admin/orders/export.csv?ids=${pk.orderId}`);
  ok(x.status === 200 && /,pickup,\d*,[^,]*,\d*,\d*,,,,,,,,,,,0,\r?$/m.test(x.text) && !x.text.includes(ADDR) && !x.text.includes(code), 'kit: the order export has the delivery kind, not the address or code');
  x = await admin.get('/admin/orders/export.csv');
  ok(!x.text.includes(ADDR) && !x.text.includes(code), 'kit: nor does the full export');
  ok(!sql('SELECT payload FROM webhook_deliveries').some((d) => d.payload.includes(ADDR) || d.payload.includes(code)) && sql("SELECT 1 x FROM webhook_deliveries WHERE event = 'order.created'").length > 0, 'kit: order.created is queued without the address or code');
  // Abandoned checkout and its recovery email.
  const ktok = 'tok' + crypto.randomBytes(24).toString('base64url');
  await new Browser().req('POST', '/api/cms/checkouts', { json: { token: ktok, email: 'kit.leaver@example.com', name: 'Kit Leaver', country: 'Netherlands', lines: [{ slug: WHITE, qty: 1 }] } });
  const kck = one(`SELECT id FROM checkouts WHERE email_idx = '${idx('kit.leaver@example.com')}'`);
  sql(`UPDATE checkouts SET updated_at = updated_at - 2 * 3600 * 1000 WHERE id = '${kck?.id}'`);
  x = await admin.follow(await admin.post(`/admin/orders/abandoned/${kck?.id}/email`, {}));
  ok(!!kck && x.text.includes('Recovery email sent'), 'kit: an abandoned checkout to the pickup zone gets its recovery email');
  await fetch(`${W}/__scheduled?cron=*+*+*+*+*`); await sleep(1500);
  const mailBefore = fs.readFileSync(LOG, 'utf8').slice(logBefore);
  ok(!mailBefore.includes(ADDR) && !mailBefore.includes(HOW) && !mailBefore.includes(code), 'kit: no email or log line before payment carries the address, instructions or code');
  // Staff can find the order by its code.
  x = await admin.get(`/admin/orders?q=${code.toLowerCase()}`);
  ok(x.text.includes(pk.orderId), 'kit: the Orders search finds an order by its pickup code');

  // Paid: the address, instructions and code appear on the signed link and in the payment email.
  await admin.post(`/admin/orders/${pk.orderId}/mark-paid`, {});
  ok(order(pk.orderId).status === 'paid', 'kit: the pickup order is paid');
  x = await new Browser().get(guest);
  ok(x.text.includes(ADDR) && x.text.includes(HOW) && x.text.includes(`class="pickup-code">${code}<`) && x.text.includes('We are preparing your order for pickup') && x.text.includes('Preparing for pickup'), 'kit: once paid the order page shows the address, instructions, code and status');
  const paidMail = fs.readFileSync(LOG, 'utf8').slice(logBefore);
  ok(paidMail.includes(ADDR) && paidMail.includes(`Your pickup code: ${code}`), 'kit: the payment email carries the address and the code');
  ok(!sql('SELECT payload FROM webhook_deliveries').some((d) => d.payload.includes(ADDR) || d.payload.includes(code)), 'kit: order.paid is sent without them too');
  // Fulfilment reuses shipped / delivered: ready for pickup, then picked up.
  x = await admin.get(`/admin/orders/${pk.orderId}`);
  ok(x.text.includes('Ready for pickup') && !x.text.includes('Mark as shipped'), 'kit: a paid pickup order offers "Ready for pickup" instead of shipping');
  await admin.post(`/admin/orders/${pk.orderId}/ship`, { carrier: 'other', tracking: 'X123' });
  ok(order(pk.orderId).status === 'paid' && !order(pk.orderId).tracking_number, 'kit: a pickup order cannot be shipped with tracking');
  x = await admin.get(`/admin/orders/${pk.orderId}/address`);
  ok(x.status === 200 && !x.text.includes('name="address"') && !x.text.includes('name="postal"'), 'kit: editing a pickup order asks for no street address');
  await admin.post(`/admin/orders/${pk.orderId}/pickup-ready`, { notify: '1' });
  ok(order(pk.orderId).status === 'shipped' && /subject="Order [^"]+ is ready for pickup"/.test(fs.readFileSync(LOG, 'utf8').slice(logBefore)), 'kit: ready for pickup = shipped without tracking, and the buyer is emailed');
  x = await new Browser().get(guest);
  ok(x.text.includes('Your order is waiting for you') && x.text.includes(code), 'kit: the order page says it is ready, with the code');
  await admin.post(`/admin/orders/${pk.orderId}/delivered`, {});
  x = await new Browser().get(guest);
  ok(!!order(pk.orderId).delivered_at && x.text.includes('Picked up') && !x.text.includes(`class="pickup-code"`), 'kit: picked up = delivered; the code is no longer shown');

  // Locker: the id replaces the street address, and is sealed.
  x = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: nlBuyer('kit.locker@example.com'), shippingRate: lockR }));
  ok(x.status === 400 && JSON.parse(x.text).field === 'buyer.locker', 'kit: a locker rate needs the locker id');
  x = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: nlBuyer('kit.locker@example.com', { locker: 'LOCK-AMS-7731' }), shippingRate: lockR }));
  const lk = JSON.parse(x.text).orderId;
  ok(x.status === 201 && order(lk).shipping_kind === 'locker' && !JSON.stringify(sql(`SELECT * FROM orders WHERE id = '${lk}'`)).includes('LOCK-AMS-7731'), 'kit: a locker order is placed; the id is not stored in the clear', x.text.slice(0, 200));
  ok((await admin.get(`/admin/orders/${lk}`)).text.includes('LOCK-AMS-7731'), 'kit: staff see the locker id');
  x = await new Browser().get(guestLinkFor(lk));
  ok(x.text.includes('Locker or parcel shop') && !x.text.includes('LOCK-AMS-7731'), 'kit: a forwarded order link does not show the locker id');

  // Zone phone rule: Netherlands asks none, Germany still requires one.
  x = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: nlBuyer('kit.phone@example.com', { address: 'Damrak 2', city: 'Amsterdam', postalCode: '1012', phone: '+31 20 0' }), shippingRate: shipR }));
  const ph = JSON.parse(x.text).orderId;
  ok(x.status === 201 && !(await admin.get(`/admin/orders/${ph}`)).text.includes('+31 20 0'), 'kit: in a zone that asks no phone, one sent anyway is not kept');
  x = await checkout(shopOrder({ lines: [{ slug: WHITE, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'kit.de@example.com', phone: undefined } }));
  ok(x.status === 400 && JSON.parse(x.text).field === 'buyer.phone', 'kit: in a zone without its own rule the store setting still requires one');

  // Retention: 30 days after pickup the code and the locker id go with the rest of the buyer's data.
  sql(`UPDATE cms_order_meta SET delivered_at = delivered_at - 31 * 86400000 WHERE order_id = '${pk.orderId}'`);
  sql(`UPDATE orders SET status = 'shipped' WHERE id = '${lk}'; INSERT OR IGNORE INTO cms_order_meta(order_id, source, updated_at) VALUES ('${lk}', 'web', 0); UPDATE cms_order_meta SET shipped_at = 1, delivered_at = 1 WHERE order_id = '${lk}'`);
  await fetch(`${W}/__scheduled?cron=23+*+*+*+*`); await sleep(1500);
  const er = sql(`SELECT o.id, o.buyer_pii, o.pickup_code_idx, m.pii_erased_at FROM orders o JOIN cms_order_meta m ON m.order_id = o.id WHERE o.id IN ('${pk.orderId}', '${lk}')`);
  ok(er.length === 2 && er.every((o) => o.buyer_pii === null && o.pickup_code_idx === null && o.pii_erased_at), 'kit: retention erases the pickup code and the locker id with the buyer data', JSON.stringify(er));
  x = await new Browser().get(guest);
  ok(!x.text.includes(code) && x.text.includes(AREA), 'kit: after erasure the order page keeps the area, not the code');
  ok(!(await admin.get(`/admin/orders/${lk}`)).text.includes('LOCK-AMS-7731'), 'kit: nor does staff see the locker id any more');
  await admin.post(`/admin/settings/webhooks/${sql('SELECT id FROM webhook_endpoints')[0]?.id}/delete`, {});
  await admin.post(`/admin/settings/shipping/${nl.id}/delete`, {});
}

console.log('Page caching (lib/htmlCache.ts)');
{
  const HC = 'x-bitpify-cache';
  const twice = async (b, p) => { const a = await b.get(p); const z = await b.get(p); return [a, z]; };
  let [a, z] = await twice(new Browser(), '/');
  ok(!a.headers.get(HC) && !z.headers.get(HC), 'off by default: pages are not cached');
  let x = await admin.follow(await admin.post('/admin/theme/preferences/caching', { html_cache: '1', html_cache_ttl: '5' }));
  ok(x.text.includes('from 10 to 600') && !one("SELECT value v FROM cms_settings WHERE key = 'html_cache'")?.v, 'a time under 10 seconds is refused');
  x = await admin.follow(await admin.post('/admin/theme/preferences/caching', { html_cache: '1', html_cache_ttl: '60' }));
  ok(x.text.includes('Public pages are kept for up to 60 seconds') && one("SELECT value v FROM cms_settings WHERE key = 'html_cache'")?.v === '1', 'the owner turns page caching on in Preferences');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what LIKE 'Online store: page caching turned on%'"), 'the change is logged');
  const v = new Browser();
  for (const p of ['/', '/shop', '/shop/silver-bar-1oz', '/collections', '/pay-with-bitcoin', '/shop?sort=price-asc']) {
    [a, z] = await twice(v, p);
    ok(a.status === 200 && a.headers.get(HC) === 'miss' && z.headers.get(HC) === 'hit' && z.text === a.text, `${p}: rendered once, then served from the cache`, `${a.headers.get(HC)} ${z.headers.get(HC)}`);
  }
  ok(z.headers.get('cache-control') === 'no-store' && !!z.headers.get('content-security-policy') && !z.headers.get('x-bitpify-cache-stored') && !z.headers.get('set-cookie'), 'a cached page keeps its security headers, tells browsers to keep nothing and sets no cookie');
  for (const p of ['/shop/cart', '/shop/checkout', '/shop/order/received', '/search?q=silver', '/account/login', '/account', '/password', '/health', '/api/cms/me', '/admin/login', '/robots.txt', '/shop?next=/x']) {
    [a, z] = await twice(v, p);
    ok(!a.headers.get(HC) && !z.headers.get(HC), `${p}: never cached`);
  }
  for (const name of ['bp_sess', 'bp_flash', 'bp_storepass', 'bp_admin', 'bp_login_code']) {
    const b = new Browser(); b.jar.set(name, 'x');
    x = await b.get('/');
    ok(x.status === 200 && !x.headers.get(HC), `a request carrying ${name} is never served from the cache`);
  }
  // A change made behind the admin's back stays hidden until the version moves; any admin change moves it.
  const name0 = one("SELECT name FROM products WHERE slug = 'silver-bar-1oz'").name;
  await v.get('/shop/silver-bar-1oz');
  sql("UPDATE products SET name = 'Cache Probe Bar' WHERE slug = 'silver-bar-1oz'");
  x = await v.get('/shop/silver-bar-1oz');
  ok(x.headers.get(HC) === 'hit' && !x.text.includes('Cache Probe Bar'), 'within its time a cached page is served as stored');
  const ver = one("SELECT value v FROM cms_settings WHERE key = 'html_cache_version'")?.v;
  await admin.post('/admin/theme/preferences/caching', { html_cache: '1', html_cache_ttl: '60' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'html_cache_version'")?.v !== ver, 'an admin change moves the cache version');
  x = await v.get('/shop/silver-bar-1oz');
  ok(x.headers.get(HC) === 'miss' && x.text.includes('Cache Probe Bar'), 'and the next visitor gets the page rendered again at once');
  sql(`UPDATE products SET name = '${name0.replace(/'/g, "''")}' WHERE slug = 'silver-bar-1oz'`);
  await admin.post('/admin/theme/preferences/caching', { html_cache: '1', html_cache_ttl: '60' });
  // Password protection, set without the admin (no version change), still stops cached pages at once.
  await v.get('/'); ok((await v.get('/')).headers.get(HC) === 'hit', 'home is cached again');
  sql("INSERT INTO cms_settings(key, value) VALUES ('storefront_lock', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  x = await new Browser().get('/');
  ok(x.status === 302 && !x.headers.get(HC), 'a password-protected store never serves a cached page');
  sql("UPDATE cms_settings SET value = '0' WHERE key = 'storefront_lock'");
  // Turning it off: no cached page from the very next request.
  sql("UPDATE cms_settings SET value = '0' WHERE key = 'html_cache'");
  x = await v.get('/');
  ok(x.status === 200 && !x.headers.get(HC), 'turned off, cached pages stop at once');
}

console.log('UCP catalog for AI agents (routes/ucp.ts)');
{
  const Ajv = (await import('ajv/dist/2020.js')).default, fmt = (await import('ajv-formats')).default;
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const ajv = new Ajv({ strict: false }); fmt(ajv);
  const walk = (d) => readdirSync(d).flatMap((f) => { const q = `${d}/${f}`; return statSync(q).isDirectory() ? walk(q) : q.endsWith('.json') ? [q] : []; });
  for (const f of walk('test/fixtures/ucp/2026-08-25')) ajv.addSchema(JSON.parse(readFileSync(f, 'utf8')));
  const valid = (ref, d) => { const v = ajv.getSchema(`https://ucp.dev/schemas/${ref}`); return !!v && v(d); };
  const H = { 'ucp-agent': 'profile="https://agent.example.com/.well-known/ucp"', 'request-id': 'e2e-1', 'content-type': 'application/json' };
  const call = async (op, body, headers = H) => { const r = await fetch(`${W}/ucp/catalog/${op}`, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, headers: r.headers, json: await r.json().catch(() => null) }; };
  let r = await fetch(`${W}/.well-known/ucp`);
  ok(r.status === 404 && (await call('search', { query: 'silver' })).status === 404, 'off by default: no profile and no catalog');
  let x = await admin.follow(await admin.post('/admin/theme/preferences/agents', { ucp_catalog: '1' }));
  ok(x.text.includes('AI shopping agents can read your catalog') && !!one("SELECT 1 x FROM cms_activity WHERE what = 'Online store: AI shopping agents turned on'"), 'the owner turns it on in Preferences, and it is logged');
  r = await fetch(`${W}/.well-known/ucp`);
  const prof = await r.json();
  ok(r.status === 200 && valid('profile.json', prof) && prof.ucp.services['dev.ucp.shopping'][0].endpoint.endsWith('/ucp'), 'the profile is served and valid');
  // Visitors' view only: drafts never show.
  const draft = 'ucp-draft-probe';
  sql(`INSERT INTO products (slug, name, price_cents, status, sort_key, created_at, updated_at) VALUES ('${draft}', 'Silver UCP Draft', 1000, 'draft', 999, 0, 0)`);
  const bar = one("SELECT slug, name, price_cents FROM products WHERE slug = 'silver-bar-1oz'");
  let s = await call('search', { query: 'silver', pagination: { limit: 50 } });
  ok(s.status === 200 && valid('shopping/catalog_search.json#/$defs/search_response', s.json) && s.headers.get('request-id') === 'e2e-1' && s.headers.get('cache-control') === 'no-store', 'search answers with a valid response', JSON.stringify(s.json).slice(0, 300));
  const hit = s.json.products.find((p) => p.id === 'silver-bar-1oz');
  ok(!!hit && hit.title === bar.name && hit.variants[0].price.amount === bar.price_cents && hit.price_range.min.currency.length === 3, 'prices are the shop’s, in minor units');
  s = await call('lookup', { ids: ['silver-bar-1oz', draft, 'no-such-thing'] });
  ok(s.status === 200 && valid('shopping/catalog_lookup.json#/$defs/lookup_response', s.json) && s.json.products.length === 1 && s.json.messages.every((m) => m.code === 'not_found'), 'lookup finds active products and reports the rest as not found');
  ok(!s.json.products.some((p) => p.id === draft) && !(await call('search', { query: 'silver ucp draft' })).json.products.length, 'a draft is in no search');
  s = await call('product', { id: draft });
  ok(s.status === 200 && s.json.ucp.status === 'error' && s.json.messages[0].code === 'not_found', 'a draft product is not found');
  s = await call('product', { id: 'silver-bar-1oz' });
  ok(s.status === 200 && valid('shopping/catalog_lookup.json#/$defs/get_product_response', s.json), 'product detail is valid');
  ok((await call('search', { query: 'silver' }, { 'content-type': 'application/json' })).status === 400, 'the UCP-Agent and Request-Id headers are required');
  ok((await call('search', {})).status === 400 && (await call('lookup', { ids: Array.from({ length: 51 }, (_, i) => `x${i}`) })).json.messages[0].code === 'request_too_large', 'bad and oversized requests get 400');
  r = await fetch(`${W}/ucp/catalog/search`, { method: 'POST', headers: { ...H, origin: 'https://evil.example.com', cookie: 'bp_admin=x' }, body: '{"query":"silver"}' });
  ok(r.status === 200, 'agents call from their own servers: no same-origin check, cookies ignored');
  sql("INSERT INTO cms_settings(key, value) VALUES ('storefront_lock', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  ok((await call('search', { query: 'silver' })).status === 404 && (await fetch(`${W}/.well-known/ucp`)).status === 404, 'a password-protected store tells agents nothing');
  sql("UPDATE cms_settings SET value = '0' WHERE key = 'storefront_lock'");
  r = await fetch(`${W}/ucp/catalog/search`, { method: 'POST', headers: H, body: JSON.stringify({ query: 'x'.repeat(40_000) }) });
  ok(r.status === 400 && (await r.json()).messages[0].code === 'request_too_large', 'a body over 32 KB is refused');
  // The per-IP budget: 60 calls a minute. Earlier calls in this section count towards it.
  let codes = [];
  for (let i = 0; i < 61; i++) codes.push((await call('lookup', { ids: ['silver-bar-1oz'] })).status);
  ok(codes.includes(429) && codes.indexOf(429) <= 60 && codes.slice(codes.indexOf(429)).every((c) => c === 429), 'past 60 calls a minute from one IP, agents get 429', codes.join(','));
  sql(`DELETE FROM cms_login_attempts WHERE key LIKE 'ucp%'`);
  sql(`DELETE FROM products WHERE slug = '${draft}'`);
  await admin.post('/admin/theme/preferences/agents', {});
  ok((await call('search', { query: 'silver' })).status === 404, 'turned off, it stops at once');
}

console.log('Orders AI assistants prepare (lib/agentCheckout.ts)');
{
  const { profile: mine, shopFor } = await import('../examples/assistant/assistant.mjs');
  const BAR = 'silver-bar-1oz', PREF = '/admin/theme/preferences', AT = 'http://127.0.0.1:9917/';
  const home = http.createServer((_, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(mine)); });
  await new Promise((done) => home.listen(9917, '127.0.0.1', done));
  const H = { 'ucp-agent': `profile="${AT}"`, 'request-id': 'e2e-2', 'content-type': 'application/json' };
  const call = async (method, path, body, headers = {}) => { const r = await fetch(`${W}/ucp${path}`, { method, headers: { ...H, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, headers: r.headers, json: await r.json().catch(() => null) }; };
  await admin.post(`${PREF}/agents`, { ucp_catalog: '1' });
  ok((await call('POST', '/checkout-sessions', { line_items: [] })).status === 404 && !JSON.stringify((await (await fetch(`${W}/.well-known/ucp`)).json())).includes('shopping.checkout'), 'assistants: preparing orders is off by default, also with the catalog on');
  let x = await admin.follow(await admin.post(`${PREF}/agents`, { ucp_catalog: '1', ucp_checkout: '1' }));
  ok(x.text.includes('read your catalog and prepare orders') && !!one("SELECT 1 x FROM cms_activity WHERE what = 'Online store: orders prepared by AI assistants turned on'"), 'assistants: the owner turns it on, and it is logged');
  ok(!(await axeScan(admin, PREF)), 'axe: Preferences with prepared orders');
  sql("DELETE FROM cms_login_attempts");
  const buyer = { first_name: 'Ann', last_name: 'Example', email: 'ann.agent@example.com', phone_number: '+4930123456' }, address = { street_address: 'Example Street 1', address_locality: 'Berlin', postal_code: '10115', address_country: 'DE' };
  const { checkout: c } = await shopFor(W, 'silver bar 1 oz', buyer, address, AT);
  ok(c.status === 'requires_escalation' && c.line_items[0].item.id === BAR && c.line_items[0].item.price === one(`SELECT price_cents n FROM products WHERE slug = '${BAR}'`).n && c.totals.some((t) => t.type === 'fulfillment'), 'assistants: the example finds a product and prepares a checkout at the shop’s price', JSON.stringify(c).slice(0, 500));
  const row = one('SELECT * FROM agent_checkouts ORDER BY created_at DESC LIMIT 1'), kept = JSON.stringify(row);
  ok(!!row.pii && !['Ann', 'ann.agent', 'Example Street', '10115', c.id].some((s) => kept.includes(s)), 'assistants: the buyer is sealed and the id only a hash');
  ok(one('SELECT COUNT(*) n FROM orders WHERE channel = \'agent\'').n === 0 && (await call('POST', `/checkout-sessions/${c.id}/complete`, { payment: { instruments: [] } })).json.status === 'requires_escalation', 'assistants: they cannot place the order');
  const [page, key] = c.continue_url.split('#a.'), v = new Browser();
  x = await v.get(new URL(page).pathname);
  ok(x.status === 200 && x.text.includes('data-open-cart') && !x.text.includes('Ann'), 'assistants: the link opens a page that says nothing about the buyer by itself');
  x = await v.req('POST', '/api/cms/cart/open', { json: { agent: key }, origin: W });
  const o = JSON.parse(x.text);
  ok(x.status === 200 && o.to === 'checkout' && o.fields.address === 'Example Street 1' && o.fields.email === buyer.email && o.country === 'Germany' && o.lines[0].slug === BAR, 'assistants: the shop’s page gets what the assistant filled in', x.text);
  ok((await v.req('POST', '/api/cms/cart/open', { json: { agent: key }, origin: 'https://evil.example' })).status === 403 && (await v.req('POST', '/api/cms/cart/open', { json: { agent: c.id }, origin: W })).status === 404, 'assistants: not from another site, and not with the assistant’s own id');
  ok((await v.get('/shop/checkout')).text.includes('data-agent-note'), 'assistants: the checkout can say who filled it in');
  x = await v.req('POST', '/api/cms/orders', { json: { ...shopOrder(), via: 'agent', lines: [{ slug: BAR, qty: 1 }], buyer: { ...shopOrder().buyer, email: buyer.email } }, origin: W, headers: { 'x-bp-agent': key } });
  const id = JSON.parse(x.text).orderId, after = await call('GET', `/checkout-sessions/${c.id}`);
  ok(x.status === 201 && one(`SELECT channel c FROM orders WHERE id = '${id}'`).c === 'agent' && after.json.status === 'completed' && after.json.order.id === id && !JSON.stringify(after.json).includes('Ann'), 'assistants: once the buyer sent the order, the assistant hears its number and nothing else', x.text);
  ok(one(`SELECT pii p FROM agent_checkouts WHERE order_id = '${id}'`).p === null && (await v.req('POST', '/api/cms/cart/open', { json: { agent: key }, origin: W })).status === 404, 'assistants: what it typed is erased, and the link has done its work');
  ok((await admin.get('/admin/analytics/reports/custom/new')).text.includes('AI assistant'), 'assistants: a sales channel of its own to report on');
  ok((await call('GET', `/checkout-sessions/${c.id}`, undefined, { 'ucp-agent': 'profile="http://169.254.169.254/latest"' })).status === 400, 'assistants: a profile inside a network is not fetched');
  await admin.post(`${PREF}/agents`, {});
  ok((await call('GET', `/checkout-sessions/${c.id}`)).status === 404 && one("SELECT value v FROM cms_settings WHERE key = 'ucp_checkout'").v === '0', 'assistants: turned off, it stops at once');
  sql('DELETE FROM agent_checkouts'); sql('DELETE FROM agent_requests'); sql('DELETE FROM cms_login_attempts');
  home.close();
}

console.log('Storefront API (routes/storefrontApi.ts)');
{
  const A = `${W}/api/storefront/v1`, FRONT = 'https://front.example.com', P = '/admin/theme/preferences', BAR = 'silver-bar-1oz';
  const call = async (path, init = {}) => { const r = await fetch(A + path, init); return { status: r.status, headers: r.headers, json: await r.json().catch(() => null) }; };
  const cart = (body, headers = {}) => call('/cart', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  ok((await call('/products')).status === 404 && (await new Browser().get('/shop/cart/open')).status === 404, 'storefront API: off by default, with its cart page');
  let x = await admin.get(P);
  ok(x.text.includes('id="storefront-api"') && x.text.includes('/api/storefront/v1'), 'storefront API: in Preferences, with its address');
  x = await admin.follow(await admin.post(`${P}/storefront-api`, { storefront_api: '1', storefront_origins: 'front.example.com' }));
  ok(x.text.includes('Nothing was saved. This is not the address of a website: front') && (await call('/products')).status === 404, 'storefront API: an address that is none is named, and nothing is saved');
  x = await admin.follow(await admin.post(`${P}/storefront-api`, { storefront_api: '1', storefront_origins: `${FRONT}/\nhttp://localhost:3000` }));
  ok(x.text.includes('Your shop answers other shop fronts') && !!one("SELECT 1 x FROM cms_activity WHERE what = 'Online store: Storefront API turned on'") && !!one(`SELECT 1 x FROM cms_activity WHERE what LIKE 'Online store: Storefront API websites: ${FRONT},%'`), 'storefront API: turned on with two websites, and logged');
  ok(!(await axeScan(admin, P)), 'axe: Preferences with the Storefront API');
  let r = await call('/products?limit=2', { headers: { origin: FRONT, cookie: 'bp_admin=x' } });
  ok(r.status === 200 && r.headers.get('access-control-allow-origin') === FRONT && !r.headers.get('access-control-allow-credentials') && !r.headers.get('set-cookie') && r.json.products.length === 2 && r.json.total > 2, 'storefront API: a listed website reads products, page by page');
  r = await call('/products', { headers: { origin: 'https://evil.example' } });
  ok(r.status === 403 && !r.headers.get('access-control-allow-origin'), 'storefront API: another website does not');
  r = await call('/cart', { method: 'OPTIONS', headers: { origin: FRONT, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
  ok(r.status === 204 && r.headers.get('access-control-allow-methods').split(', ').includes('POST'), 'storefront API: the browser may ask before it posts a cart');
  r = await call('/shop');
  ok(r.status === 200 && r.json.name.length > 0 && r.json.currency.length === 3 && Array.isArray(r.json.menus.header), 'storefront API: the shop, its currency and its menus');
  const bar = (await call(`/products/${BAR}`)).json.product, cents = one(`SELECT price_cents n FROM products WHERE slug = '${BAR}'`).n;
  ok(bar.price.min.amount === cents && bar.item === BAR && bar.available === true && bar.description.html.length > 0, 'storefront API: a product in full, at the shop’s price');
  for (const p of ['/collections', '/search?q=silver', '/pages', '/blogs', '/policies', '/content']) ok((await call(p)).status === 200, `storefront API: ${p}`);
  ok((await fetch(`${W}/api/storefront/v2/products`)).status === 404 && (await call('/orders')).status === 404, 'storefront API: nothing else answers');
  // A cart priced there, opened here, and ordered here.
  r = await cart({ lines: [{ item: BAR, quantity: 2 }], country: 'DE', returnUrl: `${FRONT}/cart` }, { origin: FRONT });
  ok(r.status === 200 && r.json.ready && r.json.subtotal.amount === cents * 2 && r.json.shipping.rates.length > 0 && r.headers.get('cache-control') === 'no-store', 'storefront API: a cart is priced, with shipping', JSON.stringify(r.json).slice(0, 300));
  const [page, hash] = r.json.links.checkout.split('#'), sent = JSON.parse(Buffer.from(hash, 'base64url').toString());
  ok(new URL(page).pathname === '/shop/cart/open' && !page.includes(BAR) && sent.to === 'checkout', 'storefront API: the link keeps the cart after the #, where no server sees it');
  const v = new Browser();
  x = await v.get(new URL(page).pathname);
  strictCsp(x, 'cart/open');
  ok(x.status === 200 && x.text.includes('data-open-cart') && x.headers.get('referrer-policy') === 'no-referrer' && !(await axeScan(v, '/shop/cart/open')), 'storefront API: the page that opens a cart');
  x = await v.req('POST', '/api/cms/cart/open', { json: sent, origin: W });
  const opened = JSON.parse(x.text);
  ok(x.status === 200 && opened.all && opened.lines.length === 1 && opened.lines[0].quantity === 2 && opened.returnUrl === `${FRONT}/cart` && opened.country === 'Germany', 'storefront API: the shop checks the cart it is sent', x.text);
  ok((await v.req('POST', '/api/cms/cart/open', { json: sent, origin: 'https://evil.example' })).status === 403, 'storefront API: another site cannot fill a cart in the background');
  x = await v.req('POST', '/api/cms/orders', { json: { ...shopOrder(), via: 'storefront', lines: [{ slug: BAR, qty: 2 }], buyer: { ...shopOrder().buyer, email: 'front@example.com' } }, origin: W });
  const id = JSON.parse(x.text).orderId;
  ok(x.status === 201 && one(`SELECT channel c FROM orders WHERE id = '${id}'`).c === 'storefront', 'storefront API: the order is marked as coming from the shop front', x.text);
  ok((await admin.get('/admin/analytics/reports/custom/new')).text.includes('Own shop front'), 'storefront API: and a sales channel of its own to report on');
  x = await v.req('POST', '/api/cms/orders', { json: { ...shopOrder(), via: 'pos', lines: [{ slug: BAR, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'front2@example.com' } }, origin: W });
  ok(x.status === 201 && one(`SELECT channel c FROM orders WHERE id = '${JSON.parse(x.text).orderId}'`).c === null, 'storefront API: a page cannot claim another channel');
  sql("INSERT INTO cms_settings(key, value) VALUES ('storefront_lock', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  ok((await call('/products')).status === 404, 'storefront API: a password-protected store says nothing');
  sql("UPDATE cms_settings SET value = '0' WHERE key = 'storefront_lock'");
  let codes = [];
  for (let i = 0; i < 61; i++) codes.push((await cart({ lines: [] })).status);
  ok(codes.includes(429) && codes.slice(codes.indexOf(429)).every((c) => c === 429) && (await call('/pages')).status === 200, 'storefront API: past 60 carts a minute from one address it answers 429; reading goes on');
  await admin.post(`${P}/storefront-api`, { storefront_origins: `${FRONT}` });
  ok((await call('/products')).status === 404 && one("SELECT value v FROM cms_settings WHERE key = 'storefront_origins'").v === FRONT, 'storefront API: turned off, it stops at once and keeps the list');
  sql("DELETE FROM cms_login_attempts WHERE key LIKE '%'");
}

console.log('Checkout questions and rules (core/checkoutParts.ts)');
{
  sql('DELETE FROM cms_login_attempts');
  const HOME = '/admin/settings/checkout-blocks', BAR = 'silver-bar-1oz', v = new Browser(), id = (what) => one(`SELECT id, updated_at t FROM checkout_parts WHERE json_extract(content, '$.${what[0]}') = '${what[1]}'`), key = (r) => `${r.id}-${Math.round(r.t).toString(36)}`;
  const look = async (over = {}) => JSON.parse((await v.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug: BAR, qty: 1 }], country: 'Germany', ...over }, origin: W })).text);
  const send = (over = {}, email = 'parts@example.com') => v.req('POST', '/api/cms/orders', { json: { ...shopOrder(), lines: [{ slug: BAR, qty: 1 }], ...over, buyer: { ...shopOrder().buyer, email, ...over.buyer } }, origin: W });
  let x = await admin.get(HOME);
  ok(x.text.includes('Nothing added yet') && (await admin.get('/admin/settings')).text.includes(HOME) && !(await v.get('/shop/checkout')).text.includes('data-part='), 'checkout blocks: none to start with');
  ok((await staff.get(HOME)).status !== 200, 'checkout blocks: only an owner opens them');
  for (const q of ['kind=text', 'kind=question', 'kind=tick', 'kind=stop', 'kind=hide', 'start=gift', 'start=heard']) ok((await admin.get(`${HOME}/new?${q}`)).status === 200, `checkout blocks: the form for ${q}`);
  ok((await admin.get(`${HOME}/new?start=gift`)).text.includes('value="Gift message"') && (await admin.get(`${HOME}/new?start=constructor`)).status === 303, 'checkout blocks: examples to start from');
  ok(!(await axeScan(admin, `${HOME}/new?kind=hide`)) && !(await axeScan(admin, `${HOME}/new?kind=question`)), 'axe: the forms of a rule and a question');
  // A text, a question for Germany only, and a tick box with a link that has to be ticked.
  await admin.post(`${HOME}/new?kind=text`, { text: 'Closed until **5 January**. <script>x</script>', notice: '1', place: 'top' });
  r = await admin.post(`${HOME}/new?kind=question`, { label: 'Frame', input: 'choice', choices: 'Oak', place: 'details', required: '1' });
  ok(r.status === 200 && r.text.includes('Enter 2 to 30 choices') && r.text.includes('value="Frame"'), 'checkout blocks: a mistake is named and nothing typed is lost');
  await admin.post(`${HOME}/new?kind=question`, { label: 'Frame', input: 'choice', choices: 'Oak\nPine', place: 'details', required: '1', countries: 'DE', land: 'in' });
  await admin.post(`${HOME}/new?kind=question`, { label: 'Gift message', input: 'long', place: 'details' });
  await admin.post(`${HOME}/new?kind=tick`, { label: 'I read the [house rules](/pages/rules)', place: 'send', required: '1' });
  x = await admin.get(HOME);
  ok(x.text.includes('When the buyer is in Germany.') && x.text.includes('On every order.') && !(await axeScan(admin, HOME)) && one("SELECT COUNT(*) n FROM cms_activity WHERE what LIKE 'checkout % added: %'").n === 4, 'checkout blocks: listed in words, and logged');
  const frame = key(id(['label', 'Frame'])), gift = key(id(['label', 'Gift message'])), rules = key(one("SELECT id, updated_at t FROM checkout_parts WHERE kind = 'tick'"));
  x = await v.get('/shop/checkout');
  strictCsp(x, 'checkout with blocks');
  ok(x.text.includes('<strong>5 January</strong>') && !x.text.includes('<script>x') && x.text.includes('href="/pages/rules" target="_blank"') && new RegExp(`data-part="${frame}"[^>]*hidden`).test(x.text) && !new RegExp(`data-part="${gift}"[^>]*hidden`).test(x.text) && !(await axeScan(v, '/shop/checkout')), 'checkout blocks: on the page, those with a condition hidden until it holds');
  let p = await look(), us = await look({ country: 'United States' });
  ok(p.blocks.includes(frame) && !us.blocks.includes(frame) && us.blocks.includes(gift) && p.asks.join() === 'Frame,I read the house rules', 'checkout blocks: the server says which ones this order sees', JSON.stringify([p.blocks, us.blocks, p.asks]));
  r = await send();
  ok(r.status === 400 && JSON.parse(r.text).field === 'answers' && JSON.parse(r.text).part === frame, 'checkout blocks: a required question is checked on the server', r.text);
  ok(JSON.parse((await send({ answers: { [frame]: 'Gold', [rules]: true } })).text).part === frame && JSON.parse((await send({ answers: { [frame]: 'Oak', [rules]: false } })).text).part === rules, 'checkout blocks: so are a choice that is none and a box that has to be ticked');
  r = await send({ answers: { [frame]: 'Oak', [rules.replace(/-.*/, '-1')]: true } });
  ok(r.status === 409 && JSON.parse(r.text).error === 'checkout_changed', 'checkout blocks: an answer to older words is not kept as an answer to the new ones', r.text);
  r = await send({ answers: { [frame]: 'Oak', [gift]: '=Happy birthday,\nAnn', [rules]: true, 999: 'not asked' } });
  const no = JSON.parse(r.text).orderId, raw = JSON.stringify(one(`SELECT * FROM orders WHERE id = '${no}'`) ?? {});
  ok(r.status === 201 && !raw.includes('birthday') && !raw.includes('Oak'), 'checkout blocks: the order is placed, and the answers are only stored sealed', r.text);
  x = await admin.get(`/admin/orders/${no}`);
  ok(x.text.includes('Asked at checkout') && x.text.includes('=Happy birthday,\nAnn') && x.text.includes('Ticked') && x.text.includes('I read the house rules') && !x.text.includes('not asked'), 'checkout blocks: the owner reads them on the order');
  x = await admin.get(`/admin/orders/export.csv?ids=${no}`);
  ok(x.text.split('\n')[0].endsWith(',checkout_answers') && x.text.includes('Frame: Oak; Gift message: =Happy birthday, / Ann; I read the house rules: Yes'), 'checkout blocks: and in the orders file', x.text.slice(0, 900));
  x = await admin.get(`/admin/orders/print?ids=${no}&doc=slip`);
  ok(x.text.includes('Happy birthday') && x.text.includes('Frame') && !x.text.includes('house rules'), 'checkout blocks: the packing slip has the answers, not the ticks');
  await admin.post(`/admin/orders/${no}/address`, { name: 'New Name', country: 'Germany', address: '2 Street', city: 'Berlin', postal: '10115', phone: '1' });
  x = await admin.get(`/admin/orders/${no}`);
  ok(x.text.includes('New Name') && x.text.includes('=Happy birthday'), 'checkout blocks: a new address keeps the answers');
  // Rules: stop an order, and hide a delivery option.
  r = await admin.post(`${HOME}/new?kind=stop`, { name: 'Max', message: 'At most 2 bars. Please lower the quantity.' });
  ok(r.status === 200 && r.text.includes('would stop every order'), 'checkout rules: one that would stop every order is refused');
  await admin.post(`${HOME}/new?kind=stop`, { name: 'Max', message: 'At most 2 bars. Please lower the quantity.', products: BAR, min_quantity: '3' });
  p = await look({ lines: [{ slug: BAR, qty: 3 }] });
  ok(p.stops.length === 1 && p.stops[0].startsWith('At most 2 bars') && !(await look()).stops.length, 'checkout rules: the buyer reads why before sending', JSON.stringify(p.stops));
  ok((await look({ lines: [{ slug: BAR, qty: 3 }], country: undefined })).stops.length === 1, 'checkout rules: already in the cart');
  const held = one(`SELECT qty n FROM stock WHERE slug = '${BAR}'`).n;
  r = await send({ lines: [{ slug: BAR, qty: 3 }], answers: { [frame]: 'Oak', [rules]: true } });
  ok(r.status === 409 && JSON.parse(r.text).error === 'order_stopped' && one(`SELECT qty n FROM stock WHERE slug = '${BAR}'`).n === held, 'checkout rules: and the server refuses the order, holding nothing', r.text);
  const all = (await look()).shipping.rates, gone = all.find((q) => q.id === (all.length > 1 ? (all.find((y) => y.id !== p.shipping.selected) ?? all[0]).id : all[0].id));
  await admin.post(`${HOME}/new?kind=hide`, { name: 'Not that one', rates: String(gone.id), countries: 'DE', land: 'in' });
  p = await look({ shippingRate: gone.id });
  ok(!p.shipping.rates.some((q) => q.id === gone.id) && p.shipping.rates.length === all.length - 1 && p.shipping.selected !== gone.id, 'checkout rules: a hidden delivery option is not offered', JSON.stringify([all, p.shipping]));
  r = await send({ shippingRate: gone.id, answers: { [frame]: 'Oak', [rules]: true } });
  ok(r.status === 400 && ['shippingRate', 'buyer.country'].includes(JSON.parse(r.text).field), 'checkout rules: nor accepted', r.text);
  sql("UPDATE checkout_parts SET content = '{\"name\":\"All\",\"ways\":[\"ship\",\"local\",\"pickup\",\"locker\"]}' WHERE kind = 'hide'");
  p = await look();
  ok(!p.shipping.rates.length && p.shipping.error.startsWith('No delivery option is offered') && JSON.parse((await send({ answers: { [frame]: 'Oak', [rules]: true } })).text).field === 'buyer.country', 'checkout rules: with none left the buyer is told, and nothing is sent');
  await admin.post(`${HOME}/${one("SELECT id FROM checkout_parts WHERE kind = 'hide'").id}/off`, {});
  ok((await look()).shipping.rates.length === all.length, 'checkout rules: turned off, it stops at once');
  // The other ways in follow them too.
  await admin.post('/admin/theme/preferences/storefront-api', { storefront_api: '1' });
  r = await fetch(`${W}/api/storefront/v1/cart`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lines: [{ item: BAR, quantity: 3 }], country: 'DE' }) });
  const f = await r.json();
  ok(f.ready === false && f.stopped[0].startsWith('At most 2 bars'), 'checkout rules: a front end of your own is told as well', JSON.stringify(f).slice(0, 200));
  await admin.post('/admin/theme/preferences/storefront-api', {});
  // An app's words: shown to the owner, and at checkout only after the yes.
  const words = JSON.stringify({ place: 'details', label: 'Insure my parcel' }), waits = JSON.stringify({ content: JSON.parse(words) });
  sql(`INSERT INTO checkout_parts (app_id, ext_id, kind, content, conditions, pending, position, enabled, created_at, updated_at) VALUES (NULL, 'ins', 'tick', '${words}', '{}', '${waits}', 1000, 0, 1, 1)`);
  const ins = one("SELECT id FROM checkout_parts WHERE ext_id = 'ins'").id;
  x = await admin.get(HOME);
  ok(x.text.includes(`data-waiting="${ins}"`) && x.text.includes('Insure my parcel') && !(await v.get('/shop/checkout')).text.includes('Insure my parcel') && !(await axeScan(admin, HOME)), 'checkout blocks: what an app wants to say waits for the owner');
  await admin.post(`${HOME}/${ins}/yes`, { seen: JSON.stringify({ content: { place: 'details', label: 'Something else' } }) });
  ok(one(`SELECT enabled e FROM checkout_parts WHERE id = ${ins}`).e === 0 && (await admin.post(`${HOME}/${ins}/on`, {})).status === 404 && (await admin.get(`${HOME}/${ins}`)).status === 404, 'checkout blocks: a yes counts only for the words that were read, and it can’t be edited here');
  await admin.post(`${HOME}/${ins}/yes`, { seen: waits });
  ok((await v.get('/shop/checkout')).text.includes('Insure my parcel') && !!one("SELECT 1 x FROM cms_activity WHERE what = 'checkout block of an app approved: Insure my parcel'"), 'checkout blocks: approved, it is at checkout, and logged');
  sql(`DELETE FROM checkout_parts WHERE id = ${ins}`);
  // Another language: what the buyer reads, while the owner keeps their own words.
  const langs = one("SELECT value v FROM cms_settings WHERE key = 'languages'")?.v;
  sql("INSERT INTO cms_settings (key, value) VALUES ('languages', 'de') ON CONFLICT (key) DO UPDATE SET value = 'de'");
  x = await admin.get(`${HOME}/text/translate?lang=de`);
  const box = (t) => x.text.match(new RegExp(`for="tr-(x\\.[0-9a-f]+)">${t}`))?.[1];
  ok(x.status === 200 && !!box('Oak') && !!box('Frame'), 'checkout blocks: their texts can be translated');
  await admin.post(`${HOME}/text/translate`, { lang: 'de', [box('Oak')]: 'Eiche', [box('Frame')]: 'Rahmen', [box('At most 2 bars. Please lower the quantity.') ?? 'x']: 'Höchstens 2 Barren.' });
  x = await v.get('/de/shop/checkout');
  ok(x.text.includes('Rahmen') && x.text.includes('<option value="Oak">Eiche</option>'), 'checkout blocks: the buyer reads the translation, the owner keeps their own words');
  sql("DELETE FROM text_translations WHERE lang = 'de'");
  sql(langs === undefined ? "DELETE FROM cms_settings WHERE key = 'languages'" : `UPDATE cms_settings SET value = '${langs}' WHERE key = 'languages'`);
  for (const q of sql("SELECT id FROM checkout_parts ORDER BY id")) await admin.post(`${HOME}/${q.id}/delete`, {});
  ok(one('SELECT COUNT(*) n FROM checkout_parts').n === 0 && (await admin.get(`/admin/orders/${no}`)).text.includes('=Happy birthday'), 'checkout blocks: deleted, the answers stay with their order');
  await admin.post(`/admin/orders/${no}/erase`, {});
  ok(!(await admin.get(`/admin/orders/${no}`)).text.includes('Happy birthday'), 'checkout blocks: and go when the buyer’s details do');
  sql('DELETE FROM cms_login_attempts');
}

console.log('Product feed (routes/productFeed.ts)');
{
  const F = `${W}/product-feed.xml`;
  let r = await fetch(F);
  ok(r.status === 404 && r.headers.get('cache-control') === 'no-store', 'the product feed is off by default');
  let x = await admin.follow(await admin.post('/admin/theme/preferences/feed', { product_feed: '1' }));
  ok(x.text.includes('The product feed is published') && !!one("SELECT 1 x FROM cms_activity WHERE what = 'Online store: product feed turned on'"), 'the owner turns it on; logged');
  const get = async () => { const r = await fetch(F); return { status: r.status, headers: r.headers, text: await r.text() }; };
  r = await get();
  ok(r.status === 200 && r.headers.get('content-type').startsWith('application/xml') && r.headers.get('cache-control') === 'public, max-age=60' && !r.headers.get('set-cookie'), 'served as XML, cached briefly, no cookie');
  const item = (xml, id) => xml.split('<item>').find((i) => i.includes(`<g:id>${id}</g:id>`)) ?? '';
  const bar = item(r.text, 'silver-bar-1oz');
  ok(/<link>https?:\/\/[^<]+\/shop\/silver-bar-1oz<\/link>/.test(bar) && /<g:image_link>https?:\/\/[^<]+<\/g:image_link>/.test(bar) && /<g:price>\d+\.\d\d EUR<\/g:price>/.test(bar), 'absolute links and a price in the store currency', bar.slice(0, 300));
  const state = () => item(feedText, 'silver-bar-1oz').match(/<g:availability>(\w+)</)?.[1];
  let feedText = r.text;
  const had = one("SELECT qty v FROM stock WHERE slug = 'silver-bar-1oz'").v;
  sql("UPDATE stock SET qty = 0 WHERE slug = 'silver-bar-1oz'");
  sql("UPDATE cms_settings SET value = 'feed-probe-1' WHERE key = 'html_cache_version'");
  feedText = (await get()).text;
  ok(state() === 'out_of_stock', 'sold out is said as sold out', String(state()));
  sql(`UPDATE stock SET qty = ${had} WHERE slug = 'silver-bar-1oz'`);
  sql("UPDATE products SET status = 'draft' WHERE slug = 'silver-bar-1oz'");
  sql("UPDATE cms_settings SET value = 'feed-probe-2' WHERE key = 'html_cache_version'");
  ok(!(await get()).text.includes('silver-bar-1oz'), 'a draft product is not in it');
  sql("UPDATE products SET status = 'active' WHERE slug = 'silver-bar-1oz'");
  sql("UPDATE cms_settings SET value = 'feed-probe-3' WHERE key = 'html_cache_version'");
  sql("INSERT INTO cms_settings(key, value) VALUES ('storefront_lock', '1') ON CONFLICT(key) DO UPDATE SET value = '1'");
  r = await get();
  ok(r.status === 404 && !r.text.includes('<item>'), 'a password-protected store publishes no feed');
  sql("UPDATE cms_settings SET value = '0' WHERE key = 'storefront_lock'");
  ok((await fetch(`${W}/fr/product-feed.xml`)).status === 404, 'there is one feed, without a language prefix');
  const codes = [];
  for (let i = 0; i < 31; i++) codes.push((await fetch(F)).status);
  ok(codes.includes(429) && codes.slice(codes.indexOf(429)).every((c) => c === 429), 'past 30 requests a minute from one IP: 429', codes.join(','));
  sql(`DELETE FROM cms_login_attempts WHERE key LIKE 'feed%'`);
  await admin.post('/admin/theme/preferences/feed', {});
  ok((await get()).status === 404, 'turned off, it stops at once');
}

console.log('Languages (src/i18n)');
{
  const P = '/shop/silver-bar-1oz';
  const v = new Browser();
  let x = await v.get(`/fr${P}`);
  ok(x.status === 404, 'off by default: /fr/ pages do not exist');
  x = await v.get(P);
  ok(x.text.includes('<html lang="en"') && !x.text.includes('hreflang=') && !x.text.includes('lang-switch') && !x.text.includes('id="bp-i18n"'), 'off by default: one language, no alternates, no switcher');
  x = await admin.follow(await admin.post('/admin/theme/preferences/languages', { default_language: 'en', languages: ['fr', 'en', 'xx'], language_switcher: '1' }));
  ok(x.text.includes('Saved. The shop is in') && one("SELECT value v FROM cms_settings WHERE key = 'languages'")?.v === 'fr', 'the owner turns French on in Preferences; the default and unknown codes are dropped');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what LIKE 'Online store: languages%'"), 'the change is logged');
  x = await v.get(`/fr${P}`);
  ok(x.status === 200 && x.text.includes('<html lang="fr"') && x.text.includes('data-lang-prefix="/fr"') && x.text.includes('data-number-locale="fr-FR"'), '/fr/ serves the page in French');
  ok(x.text.includes('Ajouter au panier') && !x.text.includes('>Add to cart<'), 'the shop text is translated');
  ok(/<script type="application\/json" id="bp-i18n">\{[^<]*"Sold out":"Épuisé"/.test(x.text), 'the cart script gets its French text');
  ok(/<link rel="canonical" href="[^"]*\/fr\/shop\/silver-bar-1oz"/.test(x.text) && /<meta property="og:url" content="[^"]*\/fr\/shop\/silver-bar-1oz"/.test(x.text), 'canonical and og:url point at the French page');
  ok(/hreflang="en" href="[^"]*\/shop\/silver-bar-1oz"/.test(x.text) && /hreflang="fr" href="[^"]*\/fr\/shop\/silver-bar-1oz"/.test(x.text) && /hreflang="x-default" href="[^"]*[^r]\/shop\/silver-bar-1oz"/.test(x.text), 'hreflang links list both languages and x-default');
  ok(x.text.includes('href="/fr/shop"') && !/href="\/shop[/"?]/.test(x.text.split('<nav class="lang-switch"')[0]) && x.text.includes('src="/js/shop.js"') && !x.text.includes('/fr/js/') && !x.text.includes('/fr/media/'), 'store links keep the language; scripts and media do not');
  ok(/<nav class="lang-switch" aria-label="Langue"><a href="\/shop\/silver-bar-1oz" hreflang="en" lang="en">English<\/a><a aria-current="true" lang="fr">Français<\/a><\/nav>/.test(x.text), 'the switcher links to this page in English and marks French');
  strictCsp(x, `/fr${P}`); cspCheck('/fr/ product page');
  x = await v.get(P);
  ok(x.status === 200 && x.text.includes('<html lang="en"') && x.text.includes('>Add to cart<') && !x.text.includes('id="bp-i18n"') && /hreflang="fr" href="[^"]*\/fr\/shop\/silver-bar-1oz"/.test(x.text) && x.text.includes('href="/fr/shop/silver-bar-1oz" hreflang="fr"'), 'the English page keeps its address and links to the French one');
  x = await v.get('/fr');
  ok(x.status === 200 && x.text.includes('<html lang="fr"'), '/fr is the French home page');
  x = await v.get('/en/shop?sort=price-asc');
  ok(x.status === 301 && x.loc === '/shop?sort=price-asc', 'the default language under a prefix moves to its plain address');
  for (const p of ['/en//evil.example.com', '/en/%2F%2Fevil.example.com', '/en/%5Cevil.example.com', '/fr//evil.example.com']) {
    x = await v.get(p);
    ok((x.status === 404 || x.status === 400) && !x.loc, `${p}: no redirect to another site`, `${x.status} ${x.loc}`);
  }
  for (const p of ['/fr/admin', '/fr/api/cms/me', '/fr/media/x.webp', '/fr/health', '/de/shop', '/xx/shop']) ok((await v.get(p)).status === 404, `${p}: not found`);
  await admin.post('/admin/redirects/new', { from: '/de/products/old-bar', to: '/shop/silver-bar-1oz', status: '301' });
  await admin.post('/admin/redirects/new', { from: '/fr/products/old-bar', to: '/shop/silver-bar-1oz', status: '301' });
  x = await v.get('/de/products/old-bar');
  ok(x.status === 301 && x.loc === '/shop/silver-bar-1oz', 'a redirect from a previous shop under a language code that is not on still works', `${x.status} ${x.loc}`);
  x = await v.get('/fr/products/old-bar');
  ok(x.status === 301 && x.loc === '/shop/silver-bar-1oz', 'and under one that is on, for an address that is not a store page', `${x.status} ${x.loc}`);
  sql("DELETE FROM redirects WHERE from_path IN ('/de/products/old-bar', '/fr/products/old-bar')");
  x = await v.get('/fr/account');
  ok(x.status >= 300 && x.status < 400 && x.loc?.startsWith('/fr/account/login'), 'a redirect keeps the language', `${x.status} ${x.loc}`);
  x = await v.get('/fr/account/login');
  ok(x.status === 200 && x.text.includes('<html lang="fr"') && x.text.includes('Mot de passe oublié') && x.text.includes('data-lang-prefix="/fr"') && x.text.includes('href="/fr/shop"') && !x.text.includes('rel="alternate" hreflang='), 'account pages are in French, keep the prefix in their links, and are not listed for search engines');
  x = await v.get(`/fr${guestLinkFor(A)}`);
  ok(x.status === 200 && x.text.includes('<html lang="fr"') && x.text.includes('Passée le') && !x.text.includes('Placed '), 'the order status page is in French');
  x = await v.get('/fr/search?q=silver');
  ok(x.status === 200 && x.text.includes('Rechercher'), 'search works under the prefix');
  x = await v.get('/sitemap.xml');
  ok(x.text.includes('xmlns:xhtml=') && x.text.includes('/fr/shop/silver-bar-1oz') && /<xhtml:link rel="alternate" hreflang="fr" href="[^"]*\/fr\/shop\/silver-bar-1oz"\/>/.test(x.text), 'the sitemap lists each page in each language with alternates');
  // Cached pages are kept per language.
  const HC = 'x-bitpify-cache';
  await admin.post('/admin/theme/preferences/caching', { html_cache: '1', html_cache_ttl: '60' });
  await v.get('/shop'); const en = await v.get('/shop');
  const fr1 = await v.get('/fr/shop'), fr2 = await v.get('/fr/shop');
  ok(en.headers.get(HC) === 'hit' && fr1.headers.get(HC) === 'miss' && fr1.text.includes('<html lang="fr"') && fr2.headers.get(HC) === 'hit' && fr2.text.includes('<html lang="fr"') && en.text.includes('<html lang="en"'), 'each language has its own cached copy', `${en.headers.get(HC)} ${fr1.headers.get(HC)} ${fr2.headers.get(HC)}`);
  sql("UPDATE cms_settings SET value = '0' WHERE key = 'html_cache'");
  // Checkout still posts to the API, unprefixed.
  x = await v.get('/fr/shop/checkout');
  ok(x.status === 200 && x.text.includes('Envoyer la demande de commande') && x.text.includes('href="/fr/shop/cart"'), 'checkout is in French and its links keep the language');
  // Content translations (core/translations.ts, routes/admin/translations.tsx).
  x = await admin.get('/admin/products/silver-bar-1oz');
  ok(x.text.includes('href="/admin/products/silver-bar-1oz/translate"'), 'the product page has a Translate button while a second language is on');
  x = await admin.get('/admin/products/silver-bar-1oz/translate');
  ok(x.status === 200 && x.text.includes('Translate: ') && x.text.includes('name="lang" value="fr"'), 'the Translate page opens on French');
  x = await admin.post('/admin/products/silver-bar-1oz/translate', { lang: 'fr', name: 'Lingot en argent 1 oz', description: 'Une once en argent fin.' });
  ok(x.status === 303 && one("SELECT value v FROM translations WHERE entity = 'product' AND entity_id = 'silver-bar-1oz' AND lang = 'fr' AND field = 'name'")?.v === 'Lingot en argent 1 oz', 'the owner saves a French name and description');
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what = 'product translated: silver-bar-1oz (fr)'"), 'the translation is logged');
  x = await admin.post('/admin/products/silver-bar-1oz/translate', { lang: 'de', name: 'Silberbarren' });
  ok(!one("SELECT 1 x FROM translations WHERE lang = 'de'"), 'a language that is not on cannot be saved');
  ok((await admin.get('/admin/products/no-such-product/translate')).status === 404, 'an unknown product has no Translate page');
  x = await v.get(`/fr${P}`);
  ok(x.text.includes('Lingot en argent 1 oz') && x.text.includes('Une once en argent fin.'), 'the French product page shows the translation');
  ok(!(await v.get(P)).text.includes('Lingot'), 'the English page keeps the original');
  ok((await v.get('/fr/search?q=lingot')).text.includes('Lingot en argent 1 oz'), 'French search finds the translated name');
  await admin.post('/admin/theme/preferences/caching', { html_cache: '1', html_cache_ttl: '60' });
  await v.get(`/fr${P}`); ok((await v.get(`/fr${P}`)).headers.get('x-bitpify-cache') === 'hit', 'the French page is cached');
  await admin.post('/admin/products/silver-bar-1oz/translate', { lang: 'fr', name: 'Lingot fin 1 oz' });
  ok((await v.get(`/fr${P}`)).text.includes('Lingot fin 1 oz'), 'a saved translation shows at once, cache or not');
  // Short texts (core/textTranslations.ts): options, add-ons, details and the theme, by the text itself.
  {
    const TEE = 'words-tee', tr = `/admin/products/${TEE}/translate`;
    await admin.post('/admin/products/new', { ...newProduct, name: 'Words Tee', slug: TEE, price: '20.00', status: 'active' });
    await admin.post(`/admin/products/${TEE}/options`, { name_0: 'Size', values_0: 'Small, Large' });
    await admin.post(`/admin/products/${TEE}/addons`, { was: '[]', name_0: 'Gift note', kind_0: 'text', max_0: '20', help_0: 'Up to you' });
    const big = one(`SELECT id FROM product_variants WHERE product_slug = '${TEE}' AND option1 = 'Large'`).id;
    sql(`UPDATE stock SET qty = 5 WHERE slug LIKE '${TEE}:%'`);
    let f = await admin.get(`${tr}?lang=fr`);
    // The box of a text: its label is the text itself.
    const boxFor = (html, text) => (html.match(new RegExp(`<label for="tr-(x\\.[0-9a-f]{32})">${text} <span`)) || [])[1];
    const F = Object.fromEntries(['Size', 'Large', 'Gift note', 'Up to you', 'Metal', 'Copper'].map((w) => [w, boxFor(f.text, w)]));
    ok(Object.values(F).every(Boolean), 'short texts: the Translate page has a box for each option, value, add-on and detail', JSON.stringify(F));
    await admin.post(tr, { lang: 'fr', [F.Size]: 'Taille', [F.Large]: 'Grand', [F['Gift note']]: 'Mot cadeau', [F.Copper]: 'Cuivre', 'x.00000000000000000000000000000000': 'nope' });
    ok(sql("SELECT 1 FROM text_translations WHERE scope = 'catalog'").length === 4, 'short texts: saved, and a box the page did not have is ignored');
    x = await v.get(`/fr/shop/${TEE}?variant=${big}`);
    ok(x.text.includes('<legend>Taille<span class="muted" data-opt-value="0">: Grand</span>') && /value="Large"[^>]*data-opt="0"[^>]*\/?>\s*<span>Grand<\/span>/.test(x.text) && x.text.includes('Mot cadeau') && x.text.includes('<dd>Cuivre</dd>'), 'short texts: the French page shows them, and a pill keeps the value it is found by');
    ok(x.text.includes('"variant":"Grand"') && !(await v.get(`/shop/${TEE}`)).text.includes('Grand'), 'short texts: the cart data is French too, the English page is as before');
    ok(JSON.parse((await v.get(`/api/cms/cart-lines?lang=fr&keys=${TEE}:${big}`)).text).products[`${TEE}:${big}`].variant === 'Grand' && JSON.parse((await v.get(`/api/cms/cart-lines?lang=de&keys=${TEE}:${big}`)).text).products[`${TEE}:${big}`].variant === 'Large', 'short texts: the cart drawer is given names in the language of its page, when that language is on');
    ok(/name="o\.Size" value="Large"[^>]*\/?>\s*Grand/.test((await v.get('/fr/shop')).text), 'short texts: the filter reads Grand and asks for Large');
    r = await checkout(shopOrder({ lines: [{ slug: `${TEE}:${big}`, qty: 1 }], lang: 'fr', buyer: { ...shopOrder().buyer, email: 'mots@example.com' } }));
    const o = JSON.parse(r.text);
    ok(r.status === 201 && one(`SELECT variant_title t FROM order_lines WHERE order_id = '${o.orderId}'`).t === 'Large', 'short texts: the order keeps the shop’s own word', r.text);
    ok((await v.get(`/fr${guestLinkFor(o.orderId)}`)).text.includes('Words Tee — Grand') && (await admin.get(`/admin/orders/${o.orderId}`)).text.includes('Words Tee — Large'), 'short texts: the buyer reads theirs on the order page, staff the shop’s');
    ok(JSON.parse((await v.get(`/api/cms/orders/${o.orderId}/summary?lang=fr&t=${encodeURIComponent(o.receiptToken)}`)).text).lines[0].name === 'Words Tee — Grand', 'short texts: also right after ordering');
    await admin.post(`/admin/orders/${o.orderId}/cancel`, {});
    await admin.post(tr, { lang: 'fr', [F.Large]: '', [`had_${F.Large}`]: '1' });
    ok((await v.get(`/fr/shop/${TEE}`)).text.includes('<span>Large</span>'), 'short texts: emptied, the value shows as the shop wrote it');

    // The theme and its menus.
    const page = '/admin/theme/text/translate';
    ok((await admin.get('/admin/theme')).text.includes(`href="${page}"`), 'theme text: a Translate button on Themes');
    f = await admin.get(`${page}?lang=fr`);
    const words = [...f.text.matchAll(/<label for="tr-(x\.[0-9a-f]{32})">([^<]+) <span/g)].map((m) => [m[1], m[2]]);
    const home = (await v.get('/')).text, [key, text] = words.find(([, w]) => home.includes(`>${w}<`)) ?? [];
    ok(!!key, 'theme text: the page lists what the storefront shows', words.slice(0, 5).join(' | '));
    await admin.post(page, { lang: 'fr', [key]: 'Texte de la boutique' });
    ok((await v.get('/fr/')).text.includes('Texte de la boutique') && (await v.get('/')).text.includes(`>${text}<`), 'theme text: shown on the French page only');
    ok(!!one("SELECT 1 x FROM cms_activity WHERE what = 'theme translated: text (fr)'"), 'theme text: logged');
    ok((await admin.get('/admin/theme/other/translate')).status === 404, 'theme text: there is one such page');
    ok((await new Browser().get(page)).loc === '/admin/login', 'theme text: staff only');
    sql('DELETE FROM text_translations');
  }
  // 1.4.1: the switcher never links to another site, and a POST under a language that is off is a plain 404.
  for (const evil of ['//evil.example/x', '/%5Cevil.example']) {
    x = await v.get(evil);
    const nav = x.text.split('<nav class="lang-switch"')[1] ?? '';
    ok(nav.includes('href="/fr/"') && !/href="[^"]*evil\.example/.test(x.text), `the switcher on ${evil} links to each language's home page, not to that address`);
  }
  x = await v.post('/de/account/login', { email: 'a@example.com', password: 'x' });
  ok(x.status === 404, 'a POST under a language that is off answers 404');
  // The monthly machine translation limit: the owner's, set on Translate missing text.
  x = await admin.follow(await admin.post('/admin/theme/translate/limit', { machine_translation_monthly_chars: '12000' }));
  ok(one("SELECT value v FROM cms_settings WHERE key = 'machine_translation_monthly_chars'")?.v === '12000' && x.text.includes('Limit saved') && !!one("SELECT 1 x FROM cms_activity WHERE what = 'Machine translation limit: 12000 characters a month'"), 'the owner sets the monthly machine translation limit (logged)');
  x = await admin.follow(await admin.post('/admin/theme/translate/limit', { machine_translation_monthly_chars: '-5' }));
  ok(one("SELECT value v FROM cms_settings WHERE key = 'machine_translation_monthly_chars'")?.v === '12000' && x.text.includes('Enter a whole number'), 'a bad limit is refused');
  x = await staff.post('/admin/theme/translate/limit', { machine_translation_monthly_chars: '0' });
  ok(x.status === 403 && one("SELECT value v FROM cms_settings WHERE key = 'machine_translation_monthly_chars'")?.v === '12000', 'staff cannot change the limit');
  // With a key saved and the month's limit used up, a press is refused before anything is sent, and nothing is saved.
  await admin.post('/admin/settings/integrations/translate', { GOOGLE_TRANSLATE_API_KEY: 'AIza' + 'x'.repeat(35), current: 'correct horse battery' });
  sql("INSERT INTO machine_translation_usage (month, chars) VALUES (strftime('%Y-%m', 'now'), 12000) ON CONFLICT (month) DO UPDATE SET chars = 12000");
  x = await admin.post('/admin/products/silver-bar-1oz/translate/machine', { lang: 'fr', redo: '1' });
  ok(x.status === 303 && (await admin.follow(x)).text.includes('pass the shop&#39;s machine translation limit') && one("SELECT chars c FROM machine_translation_usage")?.c === 12000, 'at the limit, Translate with Google is refused and nothing is reserved');
  ok((await admin.get('/admin/products/silver-bar-1oz/translate?lang=fr')).text.includes('12,000 of 12,000 characters used this month'), 'the Translate page shows this month’s usage');
  await admin.post('/admin/settings/integrations/translate', { clear_GOOGLE_TRANSLATE_API_KEY: '1', current: 'correct horse battery' });
  sql("DELETE FROM machine_translation_usage");
  sql("DELETE FROM cms_settings WHERE key = 'machine_translation_monthly_chars'");
  sql("UPDATE cms_settings SET value = '0' WHERE key = 'html_cache'");
  x = await admin.post('/admin/products/silver-bar-1oz/translate', { lang: 'fr', name: '' });
  ok(one("SELECT value v FROM translations WHERE entity = 'product' AND entity_id = 'silver-bar-1oz' AND lang = 'fr' AND field = 'name'")?.v === 'Lingot fin 1 oz' && (await admin.follow(x)).text.includes('Nothing to save'), 'a form with no fields changes nothing and says so');
  // Machine translation (lib/machineTranslate.ts): off without a Google key; approval hides unapproved drafts.
  ok((await admin.get('/admin/settings/notifications')).text.includes('name="GOOGLE_TRANSLATE_API_KEY"'), 'the integrations page takes a Google Cloud Translation key');
  x = await admin.get('/admin/products/silver-bar-1oz/translate?lang=fr');
  ok(!x.text.includes('Translate with Google'), 'without a key there is no Translate with Google button');
  x = await admin.post('/admin/products/silver-bar-1oz/translate/machine', { lang: 'fr' });
  ok(x.status === 303 && (await admin.follow(x)).text.includes('Machine translation is off'), 'and the endpoint says machine translation is off');
  ok((await admin.get('/admin/theme/translate')).text.includes('Add a Google Cloud Translation API key'), 'Translate missing text asks for the key first');
  sql(`INSERT INTO translations (entity, entity_id, field, lang, value, source, updated_at) VALUES ('product', 'silver-bar-1oz', 'description', 'fr', 'Brouillon machine.', 'machine', 1)
    ON CONFLICT (entity, entity_id, lang, field) DO UPDATE SET value = excluded.value, source = 'machine'`);
  ok((await v.get(`/fr${P}`)).text.includes('Brouillon machine.'), 'a machine translation shows by default');
  x = await admin.get('/admin/products/silver-bar-1oz/translate?lang=fr');
  ok(x.text.includes('Machine translation') && x.text.includes('name="approve_description"'), 'the Translate page marks it and offers approval');
  await admin.post('/admin/theme/preferences/languages', { default_language: 'en', languages: ['fr'], language_switcher: '1', machine_translation_approval: '1' });
  ok(!(await v.get(`/fr${P}`)).text.includes('Brouillon machine.') && !!one("SELECT 1 x FROM cms_activity WHERE what = 'Online store: machine translations need approval'"), 'with approval required, the draft is hidden (and the change is logged)');
  await admin.post('/admin/products/silver-bar-1oz/translate', { lang: 'fr', name: 'Lingot fin 1 oz', description: 'Brouillon machine.', had_name: '1', had_description: '1' });
  ok(one("SELECT source s FROM translations WHERE entity_id = 'silver-bar-1oz' AND lang = 'fr' AND field = 'description'")?.s === 'machine', 'saving the form without ticking approve keeps it a machine translation');
  await admin.post('/admin/products/silver-bar-1oz/translate', { lang: 'fr', name: 'Lingot fin 1 oz', description: 'Brouillon machine.', had_name: '1', had_description: '1', approve_description: '1' });
  ok(one("SELECT source s FROM translations WHERE entity_id = 'silver-bar-1oz' AND lang = 'fr' AND field = 'description'")?.s === 'manual' && (await v.get(`/fr${P}`)).text.includes('Brouillon machine.'), 'approved, it shows');
  await admin.post('/admin/theme/preferences/languages', { default_language: 'en', languages: ['fr'], language_switcher: '1' });
  await admin.post('/admin/pages/new', { title: 'About us', handle: 'about-tr', body: 'We sell silver.', status: 'published' });
  await admin.post('/admin/pages/about-tr/translate', { lang: 'fr', title: 'Qui sommes-nous', body: 'Nous vendons de l argent.' });
  x = await v.get('/fr/pages/about-tr');
  ok(x.status === 200 && x.text.includes('Qui sommes-nous') && x.text.includes('Nous vendons de l argent.') && /hreflang="fr" href="[^"]*\/fr\/pages\/about-tr"/.test(x.text), 'a translated page shows in French and lists its alternates');
  ok(/<loc>[^<]*\/fr\/pages\/about-tr<\/loc>/.test((await v.get('/sitemap.xml')).text), 'the shop’s own pages are in the sitemap once per language');
  await admin.post('/admin/pages/about-tr/translate', { lang: 'fr', title: '', body: '' });
  ok(!!one("SELECT 1 x FROM translations WHERE entity = 'page' AND entity_id = 'about-tr' AND field = 'title'"), 'an empty box does not erase a translation the form did not show (someone else saved it meanwhile)');
  x = await admin.post('/admin/pages/about-tr/translate', { lang: 'fr', title: '', body: '', had_title: '1', had_body: '1' });
  ok(!one("SELECT 1 x FROM translations WHERE entity = 'page' AND entity_id = 'about-tr'") && (await v.get('/fr/pages/about-tr')).text.includes('About us'), 'emptied, the page falls back to English');
  await admin.post('/admin/pages/about-tr/delete', {});
  // A content entry, with its own page in French.
  await admin.post('/admin/content/types/new', { name: 'Casters', pages: '1', label_0: 'Place', type_0: 'text', label_1: 'Constructor', type_1: 'text' });
  ok(!(await admin.get('/admin/content/types/casters/new')).text.includes('native code'), 'a field may have any name');
  await admin.post('/admin/content/types/casters/new', { title: 'Ann the caster', ef_place: 'Works in Bonn' });
  await admin.post('/admin/content/entries/casters~ann-the-caster/translate', { lang: 'fr', [(await admin.get('/admin/content/entries/casters~ann-the-caster/translate?lang=fr')).text.match(/for="tr-(x\.[0-9a-f]+)">Ann the caster/)?.[1]]: 'Ann la fondeuse' });
  x = await v.get('/fr/info/casters/ann-the-caster');
  ok(x.status === 200 && x.text.includes('Ann la fondeuse') && x.text.includes('Works in Bonn') && !x.text.includes('native code') && /hreflang="fr" href="[^"]*\/fr\/info\/casters\/ann-the-caster"/.test(x.text) && /<loc>[^<]*\/fr\/info\/casters\/ann-the-caster<\/loc>/.test((await v.get('/sitemap.xml')).text), 'a content entry has its page in French', `${x.status}`);
  await admin.post('/admin/content/types/casters/delete', {});
  await admin.post('/admin/theme/preferences/languages', { default_language: 'en', languages: ['fr'] });
  ok(!(await v.get(`/fr${P}`)).text.includes('lang-switch'), 'the switcher can be turned off');
  await admin.post('/admin/theme/preferences/languages', { default_language: 'en', language_switcher: '1' });
  x = await v.get(`/fr${P}`);
  ok(x.status === 404 && !(await v.get(P)).text.includes('hreflang='), 'turned off, the French addresses answer not found and the alternates go');
  ok(!(await admin.get('/admin/products/silver-bar-1oz')).text.includes('/translate"'), 'with one language, no Translate button');
  sql("DELETE FROM translations");
}

console.log('Store credit');
{
  sql("DELETE FROM cms_login_attempts");
  const pay = async (id) => { await mock(`/_set/${id}`, { status: 'Settled' }); await mock(`/_webhook/${id}`, { type: 'InvoiceSettled' }); };
  const slug = 'credit-coin';
  await admin.post('/admin/products/new', { ...newProduct, slug, name: 'Credit Coin', price: '40.00', status: 'active', mintage: '' });
  sql(`UPDATE stock SET qty = 20 WHERE slug = '${slug}'`);
  const EMAIL = 'credit.cust@example.com', CPW = 'a-very-long-password';
  const cc = new Browser();
  await cc.post('/account/register', { email: EMAIL, password: CPW, first_name: 'Cara', last_name: 'Credit' });
  const link = lastLink('http://localhost:8787/account/verify\\?t=[\\w-]+');
  await cc.post('/account/verify', { t: new URL(link).searchParams.get('t'), password: CPW });
  const cuId = one(`SELECT id FROM cms_customers WHERE email = '${idx(EMAIL)}'`).id;
  const balance = () => one(`SELECT COALESCE(SUM(amount_cents), 0) n FROM ledger_entries WHERE account = 'credit:${cuId}'`).n;
  const order_ = (over = {}) => shopOrder({ lines: [{ slug, qty: 1 }], buyer: { ...shopOrder().buyer, email: EMAIL }, ...over });
  const place = (over) => cc.req('POST', '/api/cms/orders', { json: order_(over), origin: W });

  // Off by default: nothing anywhere, and it can't be asked for.
  let x = await cc.get('/account');
  ok(!x.text.includes('href="/account/credit"') && (await cc.get('/account/credit')).status === 404 && !(await cc.get('/shop/checkout')).text.includes('id="use-credit"'), 'store credit is off by default: no page, no checkout box');
  ok((await place({ useCredit: true })).status === 409, 'off: asking to use credit is refused');
  await admin.post('/admin/settings/store-credit', { store_credit: '1' });
  ok(one("SELECT value v FROM cms_settings WHERE key = 'store_credit'")?.v === '1' && !!one("SELECT 1 x FROM cms_activity WHERE what = 'Store credit: on'"), 'the owner turns it on (logged)');

  // Staff add it, with a reason.
  const view = `/admin/customers/view?k=${idx(EMAIL)}`;
  x = await admin.get(view);
  ok(x.text.includes('name="reason"') && x.text.includes('Save store credit'), 'the customer page offers to change their credit');
  await admin.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'add', amount: '10.00', reason: '', once: 'e2e-0' });
  ok(balance() === 0, 'a reason is required');
  await admin.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'add', amount: '10.00', reason: 'late parcel', once: 'e2e-1' });
  await admin.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'add', amount: '10.00', reason: 'late parcel', once: 'e2e-1' });
  ok(balance() === 1000 && !!one(`SELECT 1 x FROM cms_activity WHERE what LIKE 'Store credit: added%account ${cuId}'`), 'added once, although the form was sent twice, and logged');
  await admin.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'remove', amount: '10.01', reason: 'too much', once: 'e2e-2' });
  ok(balance() === 1000, 'more than the balance cannot be removed');
  await admin.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'add', amount: '500.01', reason: 'too much', once: 'e2e-cap' });
  ok(balance() === 1000, 'one entry adds at most 500.00');
  await admin.post('/admin/settings/staff/add', { email: 'till@example.com', password: 'till password 123', name: 'Till', perm: ['customers', 'credit'] });
  const till = new Browser();
  await till.post('/admin/login', { email: 'till@example.com', password: 'till password 123' });
  await till.post('/admin/settings/staff/password', { current: 'till password 123', password: 'till new password 9' });
  x = await till.get(view);
  ok(x.text.includes('value="remove"') && !x.text.includes('value="add">Add') && x.text.includes('Only the owner can add credit'), 'staff with the permission are offered removal only', `${x.status} ${x.loc}`);
  ok((await till.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'add', amount: '1.00', reason: 'mine', once: 'e2e-till-1' })).status === 403 && balance() === 1000, 'and cannot add it');
  await till.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'remove', amount: '1.00', reason: 'mistake', once: 'e2e-till-2' });
  ok(balance() === 900, 'but can remove it');
  await admin.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'add', amount: '1.00', reason: 'put back', once: 'e2e-till-3' });
  x = await cc.get('/account/credit');
  ok(x.status === 200 && x.text.includes('€10.00') && !x.text.includes('late parcel'), 'the customer sees the balance, not the staff reason');
  ok((await cc.get('/shop/checkout')).text.includes('id="use-credit"'), 'the checkout offers it');
  x = await cc.req('POST', '/api/cms/discounts/preview', { json: { lines: [{ slug, qty: 1 }], country: 'Germany', useCredit: true }, origin: W });
  const prev = JSON.parse(x.text);
  ok(prev.creditCents === 1000 && prev.dueCents === prev.grandTotalCents - 1000, 'the preview shows what credit pays and what is left', x.text);

  // Part credit: the invoice is for the rest, and cancelling gives it back.
  x = await place({ useCredit: true });
  const part = JSON.parse(x.text).orderId;
  let o = order(part);
  ok(x.status === 201 && o.tender_cents === 1000 && balance() === 0, 'the credit is held when the order is placed', x.text);
  let inv = await invoice(o.btcpay_invoice_id);
  ok(inv.amount === (o.invoice_total_cents / 100).toFixed(2) && o.invoice_total_cents === o.total_cents + o.shipping_cents + (o.vat_mode === 'exclusive' ? o.vat_cents : 0) - 1000, 'the invoice is for the remainder', JSON.stringify(o));
  x = await admin.get(`/admin/orders/${part}`);
  ok(x.text.includes('Paid from a balance') && x.text.includes('Order total'), 'the order page shows both parts');
  x = await admin.get(`/admin/orders/print?doc=invoice&ids=${part}`);
  ok(x.text.includes('<td>Store credit</td>') && x.text.includes('<td>To pay in bitcoin</td>') && x.text.includes('Not paid yet'), 'an unpaid invoice shows the credit and what is left to pay in bitcoin');
  await admin.post(`/admin/orders/${part}/close`, { to: 'cancelled' });
  ok(order(part).status === 'cancelled' && balance() === 1000, 'cancelling returns the credit');

  // All credit: paid with no invoice.
  await admin.post(`/admin/customers/credit?k=${idx(EMAIL)}`, { action: 'add', amount: '200.00', reason: 'gift', once: 'e2e-3' });
  const before = (await invoices()).length;
  x = await place({ useCredit: true });
  const full = JSON.parse(x.text);
  o = order(full.orderId);
  ok(x.status === 201 && o.status === 'paid' && !o.btcpay_invoice_id && (await invoices()).length === before && balance() === 21000 - o.tender_cents, 'covered in full: paid, no invoice', x.text);
  ok((await cc.get(pathOf(full.checkoutUrl))).text.includes('Balance applied'), 'the order page shows what credit paid');
  x = await admin.get(`/admin/orders/print?doc=invoice&ids=${full.orderId}`);
  ok(x.status === 200 && x.text.includes('<td>Store credit</td>') && x.text.includes('Paid in full by store credit') && !x.text.includes('BTCPay invoice') && !x.text.includes('<td>Gift card</td>'), 'the printed invoice shows that store credit paid it');
  const spent = o.tender_cents;
  await admin.post(`/admin/orders/${full.orderId}/refund`, { amount: (spent / 100).toFixed(2), note: 'back', method: 'bitcoin' });
  ok(!one(`SELECT 1 x FROM order_refunds WHERE order_id = '${full.orderId}'`), 'an order paid with credit is never refunded in bitcoin');
  x = await admin.follow(await admin.post(`/admin/orders/${full.orderId}/refund`, { amount: (spent / 100).toFixed(2), note: 'back', method: 'credit' }));
  ok(balance() === 21000 && one(`SELECT method FROM order_refunds WHERE order_id = '${full.orderId}'`)?.method === 'credit', 'refunded to store credit');
  await admin.post(`/admin/orders/${full.orderId}/refund`, { amount: '0.01', method: 'credit' });
  ok(balance() === 21000, 'and never more than was paid');

  // A bitcoin order can be refunded to credit too.
  x = await place({});
  const btc = JSON.parse(x.text).orderId;
  await pay(order(btc).btcpay_invoice_id);
  ok(order(btc).status === 'paid' && order(btc).tender_cents === 0 && balance() === 21000, 'credit is only used when ticked');
  await admin.post(`/admin/orders/${btc}/refund`, { amount: '5.00', method: 'credit' });
  ok(balance() === 21500, 'part of a bitcoin order goes to store credit');

  // With exchanges: what a balance paid counts as paid, and an exchange uses it up like money.
  x = await place({ useCredit: true });
  const xo = JSON.parse(x.text).orderId;
  await admin.post(`/admin/orders/${xo}/ship`, { carrier: 'usps', tracking: 'CREDIT-X' });
  ok(order(xo).status === 'shipped' && order(xo).tender_cents > 0 && !order(xo).btcpay_invoice_id, 'an order paid from credit ships', JSON.stringify(order(xo)));
  const swap = { [`ret_${slug}`]: '1', key_0: slug, qty_0: '1', reason: 'other' };
  x = await admin.post(`/admin/orders/${xo}/exchange`, { ...swap, step: 'preview' });
  const xh = Object.fromEntries([...x.text.matchAll(/name="(expect_due|expect_credit|seen)" value="(\d+)"/g)].map((m) => [m[1], m[2]]));
  ok(xh.expect_due === '0' && xh.expect_credit === '4000', 'exchange: an equal swap of a credit-paid item costs nothing', JSON.stringify(xh));
  await admin.post(`/admin/orders/${xo}/exchange`, { ...swap, ...xh, step: 'confirm' });
  const paidFor = order(xo).tender_cents;
  await admin.post(`/admin/orders/${xo}/refund`, { amount: (paidFor / 100).toFixed(2), method: 'credit' });
  ok(!one(`SELECT 1 x FROM order_refunds WHERE order_id = '${xo}'`), 'exchange: what it used cannot also be refunded to credit');

  // Turned off again: hidden, and kept.
  await admin.post('/admin/settings/store-credit', {});
  ok((await cc.get('/account/credit')).status === 404 && !(await cc.get('/shop/checkout')).text.includes('id="use-credit"') && balance() === 21500 - paidFor, 'turned off: hidden from customers, balances kept');
}

console.log('Gift cards');
{
  sql("DELETE FROM cms_login_attempts");
  const pay = async (id) => { await mock(`/_set/${id}`, { status: 'Settled' }); await mock(`/_webhook/${id}`, { type: 'InvoiceSettled' }); };
  const slug = 'gift-e2e', goods = 'gift-goods';
  const EMAIL = 'gift.buyer@example.com';
  const buyer = { ...shopOrder().buyer, email: EMAIL };
  const shopper = new Browser();
  const place = (lines, over = {}) => shopper.req('POST', '/api/cms/orders', { json: shopOrder({ lines, buyer, ...over }), origin: W });
  const buys = [{ slug, qty: 1 }], wants = [{ slug: goods, qty: 1 }];
  await admin.post('/admin/products/new', { ...newProduct, slug: goods, name: 'Gift Goods', price: '40.00', status: 'active', mintage: '' });
  sql(`UPDATE stock SET qty = 20 WHERE slug = '${goods}'`);

  // Off by default.
  ok(!(await admin.get('/admin/products/new')).text.includes('value="gift"') && !(await shopper.get('/shop/checkout')).text.includes('id="gift-code"'), 'gift cards are off by default: no product kind, no code box');
  await admin.post('/admin/settings/gift-cards', { gift_cards: '1' });
  ok(!!one("SELECT 1 x FROM cms_activity WHERE what = 'Gift cards: on'") && (await admin.get('/admin/products/new')).text.includes('value="gift"'), 'the owner turns them on (logged)');
  await admin.post('/admin/products/new', { ...newProduct, slug, name: 'Gift Card', price: '100.00', status: 'active', mintage: '', kind: 'gift' });
  sql(`UPDATE stock SET qty = 20 WHERE slug = '${slug}'`);
  ok(one(`SELECT kind || gift_card v FROM products WHERE slug = '${slug}'`)?.v === 'digital1', 'a gift card product is saved');

  // Bought: nothing exists until it is paid.
  let x = await place(buys);
  const bought = JSON.parse(x.text).orderId;
  ok(x.status === 201 && !one(`SELECT 1 x FROM gift_cards WHERE order_id = '${bought}'`), 'no card when the order is placed', x.text);
  await pay(order(bought).btcpay_invoice_id);
  const code = lastLink('\\b(?:[0-9A-Z]{5}-){3}[0-9A-Z]{5}\\b');
  const card = one(`SELECT * FROM gift_cards WHERE order_id = '${bought}'`);
  const balance = () => one(`SELECT COALESCE(SUM(amount_cents), 0) n FROM ledger_entries WHERE account = 'gift:${card.id}'`).n;
  ok(!!code && card?.last4 === code.slice(-4) && balance() === 10000 && !JSON.stringify(card).includes(code.replace(/-/g, '')), 'paid: one card, emailed, only a hash kept', JSON.stringify(card));
  ok((await shopper.get('/shop/checkout')).text.includes('id="gift-code"'), 'the checkout has a code box');
  x = await place(buys, { giftCard: code });
  ok(x.status === 400 && JSON.parse(x.text).field === 'balance', 'a gift card cannot buy a gift card', x.text);

  // Spent: preview, then part of an order.
  const preview = async (giftCard) => JSON.parse((await shopper.req('POST', '/api/cms/discounts/preview', { json: { lines: wants, country: 'Germany', giftCard }, origin: W })).text);
  let p = await preview(code.toLowerCase());
  ok(p.giftCents === p.grandTotalCents && p.dueCents === 0, 'the preview shows what the card pays', JSON.stringify(p));
  p = await preview('AAAAA-AAAAA-AAAAA-AAAAA');
  ok(p.giftError === 'invalid' && !p.giftCents, 'a wrong code is refused', JSON.stringify(p));
  x = await place(wants, { giftCard: code });
  const full = JSON.parse(x.text).orderId;
  let o = order(full);
  ok(x.status === 201 && o.status === 'paid' && !o.btcpay_invoice_id && balance() === 10000 - o.tender_cents, 'covered in full: paid with no invoice, the rest stays on the card', x.text);
  const spent = o.tender_cents;
  await admin.post(`/admin/orders/${full}/refund`, { amount: (spent / 100).toFixed(2), method: 'bitcoin' });
  ok(!one(`SELECT 1 x FROM order_refunds WHERE order_id = '${full}'`), 'never refunded in bitcoin');
  x = await admin.get(`/admin/orders/print?doc=invoice&ids=${full}`);
  ok(x.status === 200 && x.text.includes('<td>Gift card</td>') && x.text.includes('Paid in full by gift card'), 'the printed invoice shows what the gift card paid');
  await admin.post(`/admin/orders/${full}/refund`, { amount: (spent / 100).toFixed(2), method: 'gift' });
  ok(balance() === 10000, 'refunded back onto the card');

  // Staff disable it; the answer is the same as for a wrong code.
  await admin.post(`/admin/gift-cards/${card.id}/disable`, {});
  x = await place(wants, { giftCard: code });
  ok(x.status === 400 && JSON.parse(x.text).field === 'giftCard' && balance() === 10000, 'a disabled card cannot be spent', x.text);
  await admin.post(`/admin/gift-cards/${card.id}/enable`, {});
  x = await admin.get('/admin/gift-cards');
  ok(x.status === 200 && x.text.includes(card.last4) && !x.text.includes(code), 'the list shows the last 4 characters only');

  // Refunding the purchase: void first.
  await admin.post(`/admin/orders/${bought}/refund`, { amount: '100.00', method: 'bitcoin' });
  ok(!one(`SELECT 1 x FROM order_refunds WHERE order_id = '${bought}'`), 'the purchase is not refunded while the card can be spent');
  await admin.post(`/admin/gift-cards/${card.id}/void`, {});
  ok(balance() === 0 && !!one(`SELECT 1 x FROM cms_activity WHERE what LIKE 'Gift card%voided%'`), 'voided (logged)');

  // With stacked discounts and exchanges: a card is never discounted, and its value can't also pay for a replacement.
  await admin.post('/admin/discounts/new?type=order', dForm({ method: 'automatic', title: 'GiftTen', value: '10' }));
  x = await place([...buys, ...wants]);
  const mixed = JSON.parse(x.text).orderId;
  ok(x.status === 201 && order(mixed).discount_cents === 400, 'a discount skips the gift card line', JSON.stringify(order(mixed)));
  sql("DELETE FROM discounts WHERE title = 'GiftTen'");
  await pay(order(mixed).btcpay_invoice_id);
  await admin.post(`/admin/orders/${mixed}/ship`, { carrier: 'usps', tracking: 'GIFT-X' });
  const goodsRefund = order(mixed).invoice_total_cents - 10000;
  await admin.post(`/admin/orders/${mixed}/refund`, { amount: (goodsRefund / 100).toFixed(2), method: 'bitcoin' });
  ok(one(`SELECT SUM(amount_cents) n FROM order_refunds WHERE order_id = '${mixed}'`)?.n === goodsRefund, 'everything but the card value is refundable', String(goodsRefund));
  x = await admin.post(`/admin/orders/${mixed}/exchange`, { [`ret_${goods}`]: '1', key_0: goods, qty_0: '1', reason: 'other', step: 'preview' });
  ok(/name="expect_credit" value="0"/.test(x.text) && /name="expect_due" value="4000"/.test(x.text), 'exchange: after the goods were refunded, the card value pays for nothing');

  // Guessing is limited.
  sql("DELETE FROM cms_login_attempts");
  let last;
  for (let i = 0; i < 11; i++) last = await preview(`AAAAA-AAAAA-AAAAA-AAAA${i % 10}`);
  ok(last.giftError === 'rate', 'wrong codes are rate limited', JSON.stringify(last));
  sql("DELETE FROM cms_login_attempts");
  await admin.post('/admin/settings/gift-cards', {});
}

console.log('Changing a paid order');
{
  sql("DELETE FROM cms_login_attempts");
  const slug = 'change-coin', other = 'change-bar';
  await admin.post('/admin/products/new', { ...newProduct, slug, name: 'Change Coin', price: '40.00', status: 'active', mintage: '' });
  await admin.post('/admin/products/new', { ...newProduct, slug: other, name: 'Change Bar', price: '25.00', status: 'active', mintage: '' });
  sql(`UPDATE stock SET qty = 10 WHERE slug IN ('${slug}', '${other}')`);
  const pay = async (id) => { await mock(`/_set/${id}`, { status: 'Settled' }); await mock(`/_webhook/${id}`, { type: 'InvoiceSettled' }); };
  const shopper = new Browser();
  const x0 = await shopper.req('POST', '/api/cms/orders', { json: shopOrder({ lines: [{ slug, qty: 2 }], buyer: { ...shopOrder().buyer, email: 'change.buyer@example.com' } }), origin: W });
  const id = JSON.parse(x0.text).orderId;
  await pay(order(id).btcpay_invoice_id);
  const paid = order(id).invoice_total_cents;
  let x = await admin.get(`/admin/orders/${id}`);
  ok(order(id).status === 'paid' && x.text.includes(`/admin/orders/${id}/change"`), 'a paid order offers Change items');

  const hidden = (t) => Object.fromEntries([...t.matchAll(/name="(expect_due|expect_owed|expect_value|seen)" value="(\d+)"/g)].map((m) => [m[1], m[2]]));
  const preview = async (form) => { const r = await admin.post(`/admin/orders/${id}/change`, { ...form, step: 'preview' }); return { r, h: hidden(r.text) }; };

  // Costs more: an invoice for the difference; nothing ships until it is paid.
  const add = { [`qty_${slug}`]: '2', key_0: other, add_0: '1' };
  let p = await preview(add);
  ok(p.h.expect_due === '2500' && qty(other) === 10 && !one(`SELECT 1 x FROM order_edits WHERE order_id = '${id}'`), 'the preview shows the difference and changes nothing', JSON.stringify(p.h));
  const count = (await invoices()).length;
  await admin.post(`/admin/orders/${id}/change`, { ...add, ...p.h, step: 'confirm' });
  await admin.post(`/admin/orders/${id}/change`, { ...add, ...p.h, step: 'confirm' });
  const edit = one(`SELECT * FROM order_edits WHERE order_id = '${id}'`);
  ok((await invoices()).length === count + 1 && edit?.status === 'pending' && qty(other) === 9, 'confirmed twice: one invoice, stock held once', JSON.stringify(edit));
  ok((await invoice(edit.invoice_id)).amount === '25.00', 'the second invoice is for the difference only');
  await admin.post(`/admin/orders/${id}/ship`, { carrier: 'usps', tracking: 'CHANGE-1' });
  ok(order(id).status === 'paid' && !one(`SELECT 1 x FROM order_shipments WHERE order_id = '${id}'`), 'it cannot ship while the difference is unpaid');
  await admin.post(`/admin/orders/${id}/refund`, { amount: '1.00', method: 'bitcoin' });
  await admin.post(`/admin/orders/${id}/close`, { to: 'cancelled' });
  ok(!one(`SELECT 1 x FROM order_refunds WHERE order_id = '${id}'`) && order(id).status === 'paid', 'nor be refunded or cancelled');
  x = await shopper.get(guestLinkFor(id));
  ok(x.text.includes('Pay the difference') && x.text.includes(edit.checkout_link), 'the buyer\'s order page asks for the difference');
  await pay(edit.invoice_id);
  await mock(`/_webhook/${edit.invoice_id}`, { type: 'InvoiceSettled' });
  ok(one(`SELECT status v FROM order_edits WHERE order_id = '${id}'`).v === 'applied' && one(`SELECT quantity v FROM order_lines WHERE order_id = '${id}' AND slug = '${other}'`)?.v === 1
    && order(id).invoice_total_cents === paid + 2500 && order(id).flag === '' && qty(other) === 9, 'paid: the items change once, the total paid grows', JSON.stringify(order(id)));

  // Costs less: applies at once and the difference is owed.
  const less = { [`qty_${slug}`]: '1', [`qty_${other}`]: '1' };
  p = await preview(less);
  ok(p.h.expect_owed === '4000' && p.h.expect_due === '0', 'removing an item: the difference is owed', JSON.stringify(p.h));
  x = await admin.follow(await admin.post(`/admin/orders/${id}/change`, { ...less, ...p.h, step: 'confirm', notify: '1' }));
  ok(qty(slug) === 9 && order(id).invoice_total_cents === paid + 2500 && x.text.includes('is owed to the buyer') && x.text.includes('value="40.00"'), 'stock back, and the refund form starts with what is owed');
  await admin.post(`/admin/orders/${id}/refund`, { amount: ((paid + 2500) / 100 + 0.01).toFixed(2), method: 'bitcoin' });
  ok(!one(`SELECT 1 x FROM order_refunds WHERE order_id = '${id}'`), 'never more refunded than paid');
  await admin.post(`/admin/orders/${id}/refund`, { amount: '40.00', method: 'bitcoin' });
  ok(one(`SELECT amount_cents v FROM order_refunds WHERE order_id = '${id}'`)?.v === 4000, 'the difference is refunded by pull payment');
  x = await admin.follow(await admin.get(`/admin/orders/${id}/change`));
  ok(x.text.includes('after a refund'), 'no further change after a refund');

  // Staff with the Orders area cannot; a cancelled change leaves the order as it was.
  const x1 = await shopper.req('POST', '/api/cms/orders', { json: shopOrder({ lines: [{ slug, qty: 1 }], buyer: { ...shopOrder().buyer, email: 'change.two@example.com' } }), origin: W });
  const id2 = JSON.parse(x1.text).orderId;
  await pay(order(id2).btcpay_invoice_id);
  const two = { [`qty_${slug}`]: '1', key_0: other, add_0: '1' };
  const r2 = await admin.post(`/admin/orders/${id2}/change`, { ...two, step: 'preview' });
  await admin.post(`/admin/orders/${id2}/change`, { ...two, ...hidden(r2.text), step: 'confirm' });
  const e2 = one(`SELECT * FROM order_edits WHERE order_id = '${id2}'`);
  const held = qty(other);
  await admin.post(`/admin/orders/${id2}/change/cancel`, {});
  ok(one(`SELECT status v FROM order_edits WHERE order_id = '${id2}'`).v === 'cancelled' && qty(other) === held + 1 && (await invoice(e2.invoice_id)).status === 'Invalid', 'cancelled: invoice voided, stock back');
}

console.log('Custom fields');
{
  const slug = WHITE;
  ok(!(await admin.get(`/admin/products/${slug}`)).text.includes('name="cf_') && !(await visitor.get(`/shop/${slug}`)).text.includes('custom-fields'), 'without definitions nothing changes');
  const add = (resource, type, label, key) => admin.post('/admin/settings/custom-fields', { resource, type, label, key, show: '1' });
  await add('product', 'text', 'Alloy <b>', 'alloy');
  await add('product', 'url', 'Data sheet', 'sheet');
  await add('product', 'date', 'Minted on', 'minted');
  await add('product', 'yes_no', 'Boxed', 'boxed');
  await add('collection', 'long_text', 'Collector notes', 'notes');
  ok(one('SELECT COUNT(*) n FROM custom_field_defs').n === 5 && !!one("SELECT 1 x FROM cms_activity WHERE what = 'custom field added: product alloy (text)'"), 'the owner defines fields (logged)');
  await add('product', 'text', 'Again', 'alloy');
  await add('product', 'script', 'Bad type', 'bad');
  ok(one('SELECT COUNT(*) n FROM custom_field_defs').n === 5, 'a taken key or an unknown type adds nothing');
  ok((await staff.get('/admin/settings/custom-fields')).status === 403 && (await staff.post('/admin/settings/custom-fields', { resource: 'product', type: 'text', label: 'Staff' })).status === 403, 'staff cannot define fields');

  // The product form posts every field it shows; these are the ones this check needs.
  const current = one(`SELECT name, price_cents, status, description FROM products WHERE slug = '${slug}'`);
  const form = { name: current.name, price: (current.price_cents / 100).toFixed(2), status: current.status, description: current.description, sort: '1', mintage: '', weight: '', specs: '', tags: '', ptype: '' };
  await admin.post(`/admin/products/${slug}`, { ...form, cf_alloy: '<script>alert(1)</script>', cf_sheet: 'javascript:alert(1)' });
  ok(one('SELECT COUNT(*) n FROM custom_field_values').n === 0, 'a javascript: address is refused and nothing is saved');
  await admin.post(`/admin/products/${slug}`, { ...form, cf_alloy: '<script>alert(1)</script>', cf_sheet: 'https://example.com/sheet.pdf', cf_minted: '2026-03-31', cf_boxed: 'no' });
  r = await visitor.get(`/shop/${slug}`);
  ok(r.text.includes('Alloy &lt;b&gt;') && r.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !r.text.includes('<script>alert(1)') && r.text.includes('<a href="https://example.com/sheet.pdf" rel="noopener noreferrer">example.com/sheet.pdf</a>') && r.text.includes('31 March 2026'), 'the product page shows them, escaped', r.text.slice(r.text.indexOf('custom-fields') - 100, r.text.indexOf('custom-fields') + 500));
  strictCsp(r, `/shop/${slug}`);
  cspCheck('custom fields');
  // Whatever is in the database, an unsafe address never becomes a link.
  sql("UPDATE custom_field_values SET value = 'javascript:alert(2)' WHERE key = 'sheet'");
  ok(!(await visitor.get(`/shop/${slug}`)).text.includes('href="javascript'), 'a stored unsafe address is shown as text, not linked');
  sql("UPDATE custom_field_values SET value = 'https://example.com/sheet.pdf' WHERE key = 'sheet'");

  await admin.post('/admin/collections/new', { title: 'Fielded', handle: 'fielded', kind: 'manual', status: 'active', sort: 'manual', cf_notes: 'First line.\r\n\r\nSecond <i>.' });
  r = await visitor.get('/collections/fielded');
  ok(r.text.includes('Collector notes') && r.text.includes('<p>First line.</p><p>Second &lt;i&gt;.</p>'), 'a collection page shows its fields');

  // A theme section places one field wherever the owner wants it, listed on the page or not.
  await admin.post('/admin/settings/custom-fields/product/alloy', { label: 'Alloy', position: '0' });
  const tf = JSON.parse(JSON.stringify(t4));
  tf.groups.product.push({ id: 'cfx', type: 'custom-field', settings: { field: 'product:alloy', heading: 'Made of' } });
  await admin.req('POST', '/admin/theme/draft', { json: tf });
  await admin.post('/admin/theme/publish', {});
  r = await visitor.get(`/shop/${slug}`);
  ok(r.text.includes('Made of') && r.text.includes('data-field="alloy"') && !r.text.includes('<dt>Alloy</dt>'), 'the custom field section shows a field kept off the list');
  await admin.req('POST', '/admin/theme/draft', { json: t4 });
  await admin.post('/admin/theme/publish', {});
  ok((await admin.get('/admin/theme/editor')).text.includes('"value":"product:alloy"'), 'the editor offers the fields');

  // CSV.
  r = await admin.get('/admin/products/export.csv');
  ok(r.text.split('\r\n')[0].endsWith('field:alloy,field:sheet,field:minted,field:boxed') && r.text.includes(',https://example.com/sheet.pdf,2026-03-31,no'), 'the export has a column per field');
  const upload = async (text) => { const fd = new FormData(); fd.append('file', new Blob([text], { type: 'text/csv' }), 'f.csv'); return admin.multipart('/admin/products/import', fd); };
  r = await upload(`handle,field:sheet\n${slug},data:text/html;x\n`);
  ok(r.text.includes('Nothing was imported') && r.text.includes('field:sheet must be a web address'), 'an unsafe address in a file stops the import', r.text.slice(r.text.indexOf('flash-err'), r.text.indexOf('flash-err') + 400));
  await admin.post('/admin/products/import/apply', { csv: `handle,field:boxed\n${slug},yes\n` });
  ok(one(`SELECT value v FROM custom_field_values WHERE entity_id = '${slug}' AND key = 'boxed'`).v === '1', 'and a good file sets the values');

  // Deleting a field takes its values; a language page shows yes/no in that language.
  await admin.post('/admin/settings/custom-fields/product/alloy/delete', {});
  ok(!one("SELECT 1 x FROM custom_field_values WHERE key = 'alloy'"), 'deleting a field deletes its values');
  for (const k of ['sheet', 'minted', 'boxed']) await admin.post(`/admin/settings/custom-fields/product/${k}/delete`, {});
  await admin.post('/admin/settings/custom-fields/collection/notes/delete', {});
  await admin.post('/admin/collections/fielded/delete', {});
}

console.log('Admin API');
{
  const PW = 'correct horse battery';
  const api = async (method, path, token, body, headers = {}) => {
    const res = await fetch(`${W}/api/admin/v1${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, headers: res.headers, text: await res.clone().text(), json: await res.json().catch(() => null) };
  };
  sql('DELETE FROM cms_login_attempts');
  const create = { name: 'e2e sync', scope_products: 'write', scope_inventory: 'write', scope_orders: 'read', days: '30' };
  const tokenIn = (html) => html.match(/bp_api_[A-Za-z0-9_-]{43}/)?.[0] ?? null;

  ok((await api('GET', '/products')).status === 404 && (await api('GET', '/products', `bp_api_${'a'.repeat(43)}`)).status === 404, 'the API is off on a shop that never turned it on');
  r = await admin.post('/admin/settings/api', { ...create, current: PW });
  ok(!tokenIn(r.text) && one('SELECT COUNT(*) n FROM api_tokens').n === 0, 'no token is made while it is off');
  await admin.post('/admin/settings/api/on', { current: 'wrong password here' });
  await admin.post('/admin/settings/api/on', {});
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'api_enabled' AND value = '1'"), 'turning it on needs the password, even just after signing in');
  ok((await staff.get('/admin/settings/api')).status === 403 && (await staff.post('/admin/settings/api/on', { current: PW })).status === 403 && (await staff.post('/admin/settings/api', { ...create, current: PW })).status === 403, 'staff have no part in it');
  ok((await admin.post('/admin/settings/api/on', { current: PW }, { origin: 'https://evil.example' })).status === 403, 'and another site cannot post it');
  await admin.post('/admin/settings/api/on', { current: PW });
  r = await admin.post('/admin/settings/api', create);
  ok(!tokenIn(r.text) && one('SELECT COUNT(*) n FROM api_tokens').n === 0, 'creating a token needs the password');
  r = await admin.post('/admin/settings/api', { ...create, current: PW });
  const token = tokenIn(r.text);
  ok(r.status === 200 && !!token && r.headers.get('cache-control') === 'no-store', 'the owner gets the token once', r.text.slice(0, 200));
  strictCsp(r, '/admin/settings/api');
  cspCheck('API access page');
  r = await admin.get('/admin/settings/api');
  ok(!tokenIn(r.text) && r.text.includes('e2e sync') && !sql('SELECT * FROM api_tokens').some((row) => JSON.stringify(row).includes(token)), 'it is not shown again and only its hash is stored');
  r = await admin.post('/admin/settings/api', { ...create, current: PW });
  ok(!tokenIn(r.text) && one('SELECT COUNT(*) n FROM api_tokens').n === 1, 'sending the form again does not make a second one');

  r = await api('GET', '/products');
  ok(r.status === 401 && r.json.error === 'missing_token' && r.headers.get('www-authenticate') === 'Bearer', 'no token: 401');
  ok((await api('GET', '/products', `bp_api_${'a'.repeat(43)}`)).json.error === 'invalid_token', 'a wrong token: 401');
  const cookie = [...admin.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  ok((await api('GET', '/products', null, null, { cookie })).status === 401, 'the owner’s admin session is no token');
  ok((await new Browser().get('/admin/settings/api', { headers: { authorization: `Bearer ${token}` } })).status !== 200, 'and a token is no admin session');
  r = await api('GET', '', token);
  ok(r.status === 200 && r.json.token.name === 'e2e sync' && r.headers.get('cache-control') === 'no-store' && !r.headers.get('set-cookie') && !r.headers.get('access-control-allow-origin'), 'a live token answers, with no cookie and no CORS');
  for (const path of ['/settings', '/staff', '/customers', '/gift-cards', '/store-credit']) ok((await api('GET', path, token)).status === 404, `there is no ${path}`);
  ok((await api('POST', '/orders/x/refund', token, {})).status === 404 && (await api('OPTIONS', '/products')).status !== 204, 'nor refunds, nor a preflight answer');

  const price = one(`SELECT price_cents p FROM products WHERE slug = '${WHITE}'`).p;
  await visitor.get(`/shop/${WHITE}`);
  r = await api('GET', '/products/secret-tee', token);
  ok(r.json?.product?.variants?.length === 2 && !/7391[34]/.test(r.text) && !/7391[34]/.test((await api('GET', '/products', token)).text), 'what a product or a variant costs the shop is not in the API', r.text.slice(0, 300));
  r = await api('PATCH', `/products/${WHITE}`, token, { price_cents: price + 100 });
  ok(r.status === 200 && r.json.product.price_cents === price + 100, 'a price change through the API', r.text);
  r = await visitor.get(`/shop/${WHITE}`);
  ok(r.text.includes(((price + 100) / 100).toFixed(2)), 'the shop shows the new price at once');
  await api('PATCH', `/products/${WHITE}`, token, { price_cents: price });
  const units = qty(WHITE);
  r = await api('PATCH', `/inventory/${WHITE}`, token, { adjust: 3 });
  ok(r.status === 200 && r.json.available === units + 3 && qty(WHITE) === units + 3, 'stock is adjusted');
  r = await api('PATCH', `/inventory/${WHITE}`, token, { available: units, expected: units });
  ok(r.status === 409 && qty(WHITE) === units + 3, 'a count set from a stale reading is refused');
  await api('PATCH', `/inventory/${WHITE}`, token, { available: units, expected: units + 3 });
  ok(qty(WHITE) === units && !!one(`SELECT 1 x FROM cms_activity WHERE what = 'stock ${WHITE}: ${units + 3} → ${units}'`), 'and every change is in the activity log');

  r = await api('GET', '/orders?limit=100', token);
  ok(r.status === 200 && r.json.orders.length > 0 && !/@|buyer|address|phone|Market Street|Adler/i.test(r.text), 'orders come without any buyer data', r.text.match(/.{40}(@|buyer|address|phone|Market Street|Adler).{40}/i)?.[0]);
  r = await admin.get('/admin/settings/api');
  ok(r.text.includes(`price_cents ${price} → ${price + 100}`) && r.text.includes('GET /orders'), 'the owner sees what the token did');

  await admin.post('/admin/settings/api/off', {});
  ok((await api('GET', '/products', token)).status === 404, 'turned off, the token does nothing');
  await admin.post('/admin/settings/api/on', { current: PW });
  sql('UPDATE api_tokens SET expires_at = 1');
  ok((await api('GET', '/products', token)).json.error === 'token_expired', 'an expired token is refused');
  sql(`UPDATE api_tokens SET expires_at = ${Date.now() + 86_400_000}`);
  await admin.post(`/admin/settings/api/${one('SELECT id FROM api_tokens').id}/revoke`, {});
  r = await api('PATCH', `/products/${WHITE}`, token, { price_cents: 1 });
  ok(r.status === 401 && r.json.error === 'token_revoked' && one(`SELECT price_cents p FROM products WHERE slug = '${WHITE}'`).p === price, 'a revoked token is refused at once');
  const reader = tokenIn((await admin.post('/admin/settings/api', { name: 'e2e reader', scope_orders: 'read', days: '7', current: PW })).text);
  // A program that ships.
  const shipper = tokenIn((await admin.post('/admin/settings/api', { name: 'e2e shipper', scope_orders: 'write', scope_buyers: 'read', days: '7', current: PW })).text);
  const toShip = one("SELECT o.id FROM orders o WHERE o.status = 'paid' AND COALESCE(o.shipping_kind, 'ship') = 'ship' AND o.balance_open = 0 AND COALESCE(o.channel, 'web') <> 'pos' AND o.local_delivery IS NULL AND NOT EXISTS (SELECT 1 FROM shipping_labels l WHERE l.order_id = o.id) AND NOT EXISTS (SELECT 1 FROM order_shipments s WHERE s.order_id = o.id) LIMIT 1")?.id;
  ok(!!toShip, 'there is a paid order to ship');
  ok((await api('GET', `/orders/${toShip}/buyer`, reader)).status === 403, 'reading orders does not open the buyer');
  const seenBefore = one('SELECT COUNT(*) n FROM cms_pii_access').n;
  r = await api('GET', `/orders/${toShip}/buyer`, shipper);
  ok(r.status === 200 && r.json.buyer?.email.includes('@') && one('SELECT COUNT(*) n FROM cms_pii_access').n === seenBefore + 1, 'the buyer of one order, in the access log', r.text);
  r = await api('POST', `/orders/${toShip}/parcels`, shipper, { tracking_number: 'APIPARCEL1', notify: true });
  ok(r.status === 200 && r.json.order.status === 'shipped' && !r.text.includes('APIPARCEL1'), 'a program ships an order', r.text.slice(0, 300));
  ok((await api('POST', `/orders/${toShip}/parcels`, shipper, { tracking_number: 'APIPARCEL1' })).status === 409, 'and not twice');
  await api('POST', `/orders/${toShip}/notes`, shipper, { text: 'Packed by <b>robot</b>' });
  r = await admin.get(`/admin/orders/${toShip}`);
  ok(r.text.includes('APIPARCEL1') && r.text.includes('API “e2e shipper”') && r.text.includes('Packed by &lt;b&gt;robot'), 'staff see what the program did');
  ok((await admin.get('/admin/settings/privacy')).text.includes('Read a buyer through the API'), 'and the owner sees whose details it read');
  r = await api('PATCH', `/inventory/${WHITE}`, reader, { adjust: 1 });
  ok(r.status === 403 && r.json.error === 'insufficient_scope' && (await api('GET', '/products', reader)).status === 403 && qty(WHITE) === units, 'a token stays inside its scopes');
  await admin.post('/admin/settings/api/off', {});
  sql('DELETE FROM cms_login_attempts');
}

console.log('Apps');
{
  sql('DELETE FROM cms_login_attempts');
  const PW = 'correct horse battery', H = '/admin/settings/apps', A = 'http://127.0.0.1:9922/bitpify-app.json';
  const { serve } = await import('../examples/app/server.mjs');
  const store = new Map(), appServer = await serve(9922, { store, fetchImpl: (url, init) => fetch(url.replace(/^https?:\/\/[^/]+/, W), init) });
  ok((await staff.get(H)).status === 403 && (await staff.post(`${H}/review`, { url: A })).status === 403, 'apps: for the owner only');
  r = await admin.follow(await admin.post(`${H}/review`, { url: 'https://127.0.0.1/x.json' }));
  ok(r.text.includes('Use a public host name') && r.text.includes('value="https://127.0.0.1/x.json"'), 'apps: an internal address is refused, and stays in the field');
  ok((await admin.follow(await admin.post(`${H}/review`, { url: 'http://127.0.0.1:9911/prices' }))).text.includes('answer'), 'apps: an address without an app');
  r = await admin.post(`${H}/review`, { url: A });
  const hash = r.text.match(/name="hash" value="([0-9a-f]{64})"/)?.[1];
  ok(r.status === 200 && !!hash && r.text.includes('Let Order counter into your shop?') && r.text.includes('127.0.0.1:9922') && r.text.includes('Never refund') && r.text.includes('To tag an order above 500') && one('SELECT COUNT(*) n FROM apps').n === 0, 'apps: what it asks for, before anything is connected');
  strictCsp(r, `${H}/review`);
  r = await admin.post(`${H}/add`, { url: A, hash, current: 'wrong password here' });
  ok(r.text.includes('Let Order counter') && one('SELECT COUNT(*) n FROM apps').n === 0, 'apps: not without the password');
  r = await admin.post(`${H}/add`, { url: A, hash: '0'.repeat(64), current: PW });
  ok(r.text.includes('changed what it asks for') && one('SELECT COUNT(*) n FROM apps').n === 0, 'apps: not when it is no longer what was read');
  r = await admin.post(`${H}/add`, { url: A, hash, current: PW });
  const at = r.loc, id = at?.split('/').pop();
  r = await admin.follow(r);
  ok(/apps\/\w{16}$/.test(at ?? '') && r.text.includes('Order counter is connected') && store.size === 1, 'apps: connected, and the app has checked us', r.text.slice(0, 200));
  ok(!(await axeScan(admin, H)) && !(await axeScan(admin, at)), 'axe: apps');
  const token = store.get(id).token;
  ok(!(await admin.get('/admin/settings/api')).text.includes('Order counter</b>') && !(await admin.get('/admin/settings/webhooks')).text.includes('9922'), 'apps: apart from the owner\'s own tokens and webhooks');
  const api = (path, init = {}) => fetch(`${W}/api/admin/v1${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
  ok(!one("SELECT 1 x FROM cms_settings WHERE key = 'api_enabled' AND value = '1'") && (await api('/orders?limit=1')).status === 200 && (await api('/products')).status === 403, 'apps: works while the API is off, inside its rights');
  // Told about a paid order, it answers through the API.
  const big = one("SELECT id FROM orders WHERE status = 'reserved' AND COALESCE(channel, 'web') <> 'pos' LIMIT 1").id;
  sql(`UPDATE orders SET total_cents = 90000, subtotal_cents = 90000 WHERE id = '${big}'`);
  await admin.post(`/admin/orders/${big}/mark-paid`, {});
  await waitFor(() => !!one(`SELECT 1 x FROM order_tags WHERE order_id = '${big}' AND tag = 'big'`), 20_000, 'the app to tag the order');
  ok(!!one(`SELECT 1 x FROM order_tags WHERE order_id = '${big}' AND tag = 'big'`) && !!one(`SELECT 1 x FROM cms_activity WHERE admin = 'App “Order counter”' AND what LIKE 'order ${big}: tagged big%'`), 'apps: told about a paid order, it tags it, under its own name');
  // Its button on the order.
  r = await admin.get(`/admin/orders/${big}`);
  ok(r.text.includes(`/admin/apps/${id}/order/0/${big}`) && !r.text.includes('sig='), 'apps: a button on the order');
  r = await admin.get(`/admin/apps/${id}/order/0/${big}`);
  ok(r.status === 303 && r.loc.startsWith('http://127.0.0.1:9922/?') && (await (await fetch(r.loc)).text()).includes(`You came from order ${big}`), 'apps: it opens signed, and the app believes it', r.loc);
  ok((await admin.get(`/admin/apps/${id}/order/0/EXM-20200101-00000000`)).status === 404 && (await admin.get(`/admin/apps/${id}/product/0/${WHITE}`)).status === 404 && (await staff.get(`/admin/apps/${id}/open`)).status === 403, 'apps: only for what is there, and Open for the owner');
  ok((await admin.follow(await admin.post(`${at}/check`, {}))).text.includes('You have the newest version'), 'apps: no new version');
  await admin.post(`${at}/pause`, {});
  ok((await api('/orders')).status === 403 && !(await admin.get(`/admin/orders/${big}`)).text.includes('/admin/apps/'), 'apps: paused, it can do nothing');
  await admin.post(`${at}/resume`, {});
  ok((await api('/orders')).status === 200, 'apps: and goes on');
  await admin.post(`${at}/remove`, {});
  ok((await api('/orders')).status === 404 && one('SELECT (SELECT COUNT(*) FROM apps) + (SELECT COUNT(*) FROM api_tokens WHERE app_id IS NOT NULL) + (SELECT COUNT(*) FROM webhook_endpoints WHERE app_id IS NOT NULL) n').n === 0, 'apps: removed, with everything it had');
  await waitFor(() => store.size === 0, 10_000, 'the app to forget the shop');
  ok(store.size === 0, 'apps: and it was told');
  await new Promise((done) => { appServer.closeAllConnections(); appServer.close(done); });
  sql('DELETE FROM cms_login_attempts');
}

console.log('Directory of apps and themes');
{
  sql('DELETE FROM cms_login_attempts');
  const H = '/admin/settings/apps', L = '/admin/theme/library', A = 'http://127.0.0.1:9924/bitpify-app.json', D = 'http://127.0.0.1:9923', PW = 'correct horse battery';
  const { serve } = await import('../examples/app/server.mjs');
  const appServer = await serve(9924, { store: new Map(), fetchImpl: (url, init) => fetch(url.replace(/^https?:\/\/[^/]+/, W), init) });
  const kept = JSON.stringify({ format: 'bitpify-theme', version: 1, name: 'Calm', about: 'Quiet.', author: 'Example', theme: { v: 1, settings: { custom_css: '.x{color:red}' }, schemes: [], groups: { home: [{ id: 'rt', type: 'rich-text', settings: {}, blocks: [] }] } }, pages: [], assets: {} });
  const picture = fs.readFileSync('public/products/silver-bar.png'), manifest = await (await fetch(A)).json();
  const listing = { format: 'bitpify-directory', version: 1, name: 'Test', site: `${D}/apps`, withdrawn: [], apps: [{ url: A, reviewed: '2027-01-10', manifest }],
    themes: [{ id: 'calm', name: 'Calm', about: 'A quiet one.', author: 'Example', license: 'CC0', url: `${D}/calm.json`, picture: `${D}/calm.png`, sha256: crypto.createHash('sha256').update(kept).digest('hex'), bytes: kept.length, code: true, reviewed: '2027-01-10' }] };
  let index = JSON.stringify(listing), file = kept; const asked = [];
  const directory = http.createServer((q, a) => { asked.push(q); const f = { '/directory/v1/index.json': index, '/calm.json': file, '/calm.png': picture }[q.url]; a.statusCode = f ? 200 : 404; a.end(f ?? ''); });
  await new Promise((done) => directory.listen(9923, '127.0.0.1', done));
  ok((await staff.get(`${H}/directory`)).status === 403 && (await visitor.get(`${L}/directory`)).loc?.startsWith('/admin/login'), 'directory: apps for the owner, themes for staff with the theme');
  r = await admin.get(`${H}/directory`);
  strictCsp(r, `${H}/directory`);
  ok(r.text.includes('Order counter') && r.text.includes('Reviewed 10 Jan 2027') && r.text.includes('Look twice: it can mark orders as shipped') && (await admin.get(H)).text.includes(`${H}/directory`) && !(await axeScan(admin, `${H}/directory`)), 'directory: an app, who made it, and what to look at twice', r.text.match(/data-app[\s\S]{0,900}/)?.[0]);
  ok(asked.every((q) => !q.headers.cookie && !q.headers.referer && !JSON.stringify(q.headers).includes('8787')), 'directory: the request holds nothing about the shop or the person');
  r = await admin.post(`${H}/review`, { url: A });
  ok(r.text.includes('It is in the Test directory, and asks for nothing else than it did then') && !r.text.includes('Nobody at Bitpify has checked'), 'directory: the page before an app is let in says it was reviewed');
  index = JSON.stringify({ ...listing, apps: [{ url: A, reviewed: '2027-01-10', manifest: { ...manifest, scopes: ['orders:read'], why: {} } }] });
  ok((await admin.post(`${H}/review`, { url: A })).text.includes('It asks for something else than when it was reviewed'), 'directory: and when it asks for more than it did');
  index = JSON.stringify({ ...listing, apps: [] });
  ok((await admin.post(`${H}/review`, { url: A })).text.includes('Nobody at Bitpify has checked this app'), 'directory: an app that is not in it');
  // Let in, then taken out of the directory.
  const hash = (await admin.post(`${H}/review`, { url: A })).text.match(/name="hash" value="([0-9a-f]{64})"/)[1];
  const at = (await admin.post(`${H}/add`, { url: A, hash, current: PW })).loc;
  index = JSON.stringify(listing);
  ok((await admin.get(`${H}/directory`)).text.includes('You have it'), 'directory: an app you have is marked');
  sql("UPDATE apps SET withdrawn = 'It kept more than it said.'");
  ok((await admin.get(at)).text.includes('It kept more than it said.') && (await admin.get(H)).text.includes('Taken out of the directory') && one('SELECT status s FROM apps').s === 'on', 'directory: an app that was taken out is marked, and still yours to decide');
  await admin.post(`${at}/remove`, {});
  // Themes: from the directory, by link, and never another file than the one that was looked at.
  r = await admin.get(`${L}/directory`);
  strictCsp(r, `${L}/directory`);
  ok(r.text.includes('A quiet one.') && r.text.includes('It has custom code') && !r.text.includes(`src="${D}`) && !(await axeScan(admin, `${L}/directory`)) && (await admin.get('/admin/theme')).text.includes(`${L}/directory`), 'directory: themes, with nothing loaded from elsewhere');
  r = await admin.get(`${L}/directory/calm/picture`);
  ok(r.status === 200 && r.headers.get('content-type') === 'image/png' && (await admin.get(`${L}/directory/none/picture`)).status === 404, 'directory: a picture comes through the shop');
  const had = one('SELECT COUNT(*) n FROM theme_library').n;
  file = kept.replace('Quiet.', 'Other.');
  r = await admin.follow(await admin.post(`${L}/directory/calm`, {}));
  ok(r.text.includes('This is not the file that was reviewed') && one('SELECT COUNT(*) n FROM theme_library').n === had, 'directory: a theme file that changed is refused');
  file = kept;
  r = await admin.follow(await admin.post(`${L}/directory/calm`, {}));
  ok(r.text.includes('The directory on 127.0.0.1:9923, made by Example') && r.text.includes('Take its custom code along') && one('SELECT origin o FROM theme_library ORDER BY id DESC LIMIT 1').o === 'directory 127.0.0.1:9923', 'directory: a theme goes into your themes, its code left out');
  r = await admin.follow(await admin.post(`${L}/link`, { url: `${D}/calm.json` }));
  ok(r.text.includes('A link on 127.0.0.1:9923') && !!one("SELECT 1 x FROM cms_activity WHERE what = 'theme added from a link: Calm'"), 'themes: added by link, and logged');
  r = await admin.follow(await admin.post(`${L}/link`, { url: 'https://10.0.0.1/x.json' }));
  ok(r.text.includes('Use a public host name') && r.text.includes('value="https://10.0.0.1/x.json"') && !(await axeScan(admin, `${L}/add`)), 'themes: an internal address is refused, and stays in the field');
  directory.close(); directory.closeAllConnections();
  r = await admin.get(`${L}/directory`);
  ok(r.status === 200 && r.text.includes('can’t be reached right now') && (await admin.post(`${H}/review`, { url: A })).text.includes('can’t say whether the app was reviewed'), 'directory: out of reach, the page says so and the rest works');
  sql(`DELETE FROM theme_library WHERE origin <> ''`); sql('DELETE FROM cms_login_attempts');
  appServer.close(); appServer.closeAllConnections?.();
}

console.log('Bundles');
{
  sql('DELETE FROM cms_login_attempts');
  const product = { description: 'For the bundle checks.', status: 'active', sort: '0', mintage: '', weight: '', specs: '', tags: '', ptype: '' };
  await admin.post('/admin/products/new', { ...product, name: 'Kit Coin', slug: 'kit-coin', price: '10.00', weight: '30' });
  await admin.post('/admin/products/new', { ...product, name: 'Kit Case', slug: 'kit-case', price: '5.00' });
  await admin.post('/admin/products/new', { ...product, name: 'Gift Kit', slug: 'gift-kit', price: '22.00' });
  await admin.post('/admin/stock', { 'qty_kit-coin': '7', 'qty_kit-case': '4', 'qty_gift-kit': '9' });
  ok(!(await visitor.get('/shop/gift-kit')).text.includes('This bundle contains'), 'before a merchant makes a bundle, a product page lists no contents');
  let x = await admin.get('/admin/products/gift-kit');
  ok(x.text.includes('Make this product a bundle') && x.text.includes('name="item_0"'), 'the product page offers to make it a bundle');
  strictCsp(x, '/admin/products/gift-kit');
  x = await admin.post('/admin/products/gift-kit/bundle', { item_0: 'kit-coin', qty_0: '3', item_1: 'kit-case', qty_1: '1' });
  ok(x.status === 303 && sql("SELECT 1 FROM bundle_items WHERE bundle_slug = 'gift-kit'").length === 2 && qty('gift-kit') === 0, 'a bundle is saved and gives up its own stock count');
  ok((await admin.follow(x)).text.includes('its own stock of 9 set to 0'), 'the count it gave up is said');
  cspCheck('bundle editor');
  x = await visitor.get('/shop/gift-kit');
  ok(x.text.includes('This bundle contains') && x.text.includes('href="/shop/kit-coin"') && x.text.includes('Kit Case') && x.text.includes('2 units available'), 'the product page lists the contents and what they allow');
  ok((await admin.get('/admin/stock')).text.includes('Bundle: from its items'), 'the Stock page shows a bundle as following its items');
  await admin.post('/admin/products/kit-case', { ...product, name: 'Kit Case', price: '5.00', status: 'draft' });
  x = await visitor.get('/shop/gift-kit');
  ok(x.status === 200 && !x.text.includes('Kit Case') && !x.text.includes('This bundle contains') && x.text.includes('Sold out'), 'an item taken back to draft is not named on the bundle’s page, and the bundle is sold out');
  ok((await admin.follow(await admin.post('/admin/products/gift-kit/bundle', { item_0: 'kit-case', qty_0: '1' }))).text.includes('is a draft'), 'a draft can’t be put in a bundle');
  await admin.post('/admin/products/kit-case', { ...product, name: 'Kit Case', price: '5.00' });
  const refusedWith = async (res, words) => (await admin.follow(res)).text.includes(words);
  ok(await refusedWith(await admin.post('/admin/products/kit-coin/bundle', { item_0: 'kit-case', qty_0: '1' }), 'bundle can’t contain a bundle'), 'a bundle’s item can’t become a bundle');
  ok(await refusedWith(await admin.post('/admin/products/gift-kit', { ...product, name: 'Gift Kit', price: '22.00', kind: 'digital' }), 'can’t be digital'), 'a bundle can’t be made digital');
  ok(await refusedWith(await admin.post('/admin/products/kit-coin', { ...product, name: 'Kit Coin', price: '10.00', preorder: 'Ships later' }), 'part of “Gift Kit”'), 'an item can’t become a pre-order');
  ok(await refusedWith(await admin.post('/admin/products/kit-coin/options', { name_0: 'Finish', values_0: 'Proof' }), 'would remove an item'), 'an item can’t get options that drop it');
  ok(await refusedWith(await admin.post('/admin/products/gift-kit/plans', { interval: 'month', interval_count: '1', discount_pct: '0' }), 'can’t be sold as a subscription'), 'a bundle can’t be a subscription');
  ok(await refusedWith(await admin.post('/admin/products/kit-coin/delete', {}), 'Take it out of the bundle first'), 'an item can’t be deleted');

  const bundleOrder = (lines, email) => checkout(shopOrder({ lines, buyer: { ...shopOrder().buyer, email } }));
  x = await bundleOrder([{ slug: 'gift-kit', qty: 2 }, { slug: 'kit-coin', qty: 2 }], 'kit1@example.com');
  ok(x.status === 409 && qty('kit-coin') === 7 && qty('kit-case') === 4, 'a bundle and its item that together are too many are refused, holding nothing', x.text);
  x = await bundleOrder([{ slug: 'gift-kit', qty: 2 }, { slug: 'kit-coin', qty: 1 }], 'kit2@example.com');
  const kitId = x.status === 201 ? JSON.parse(x.text).orderId : null;
  ok(!!kitId && qty('kit-coin') === 0 && qty('kit-case') === 2, 'checkout takes the items’ stock', x.text);
  ok((await admin.get(`/admin/orders/${kitId}`)).text.includes('Each contains 3 × Kit Coin, 1 × Kit Case'), 'the order page shows what each bundle contains');
  ok((await admin.get(`/admin/orders/print?ids=${kitId}&doc=slip`)).text.includes('6 × Kit Coin'), 'the packing slip lists what to pick');
  ok((await visitor.get('/shop/gift-kit')).text.includes('Sold out'), 'the bundle sells out with its item');
  // The bundle is edited after the order: cancelling still returns what was ordered.
  await admin.post('/admin/products/gift-kit/bundle', { item_0: 'kit-case', qty_0: '2' });
  await admin.post(`/admin/orders/${kitId}/close`, { to: 'cancelled' });
  ok(qty('kit-coin') === 7 && qty('kit-case') === 4, 'cancelling returns the items as ordered, not as the bundle is now');
  await admin.post('/admin/products/gift-kit/bundle', { item_0: '', item_1: '' });
  ok(!(await visitor.get('/shop/gift-kit')).text.includes('This bundle contains') && !sql("SELECT 1 FROM bundle_items WHERE bundle_slug = 'gift-kit'").length, 'emptied, it is an ordinary product again');
  sql('DELETE FROM cms_login_attempts');
}

console.log('Setup cards');
{
  const setting = (k, v) => sql(`INSERT INTO cms_settings(key, value) VALUES ('${k}', '${v}') ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  const unset = (k) => sql(`DELETE FROM cms_settings WHERE key = '${k}'`);
  const saved = { products: sql('SELECT COUNT(*) AS n FROM products')[0].n, rates: sql('SELECT COUNT(*) AS n FROM shipping_rates')[0].n };
  unset('setup_cards'); unset('sells');
  ok(!(await admin.get('/admin')).text.includes('class="setup"'), 'setup cards: hidden while the setting is off');
  // Everything else may already be done by earlier tests, so leave one job (shipping) undone.
  sql('DELETE FROM shipping_rates; DELETE FROM shipping_zones');
  setting('setup_cards', '1');
  let x = await admin.get('/admin');
  ok(x.text.includes('class="setup"') && x.text.includes('Let’s set up ') && x.text.includes('Set shipping rates') && x.text.includes('href="/admin/settings/shipping"'), 'setup cards: shown with cards when on');
  strictCsp(x, '/admin (setup cards)');
  ok(saved.products > 0 && !x.text.includes('Add a product'), 'setup cards: a card whose job is done disappears (products exist)');
  setting('sells', 'digital');
  ok(!(await admin.get('/admin')).text.includes('Set shipping rates'), 'setup cards: no shipping card when the shop sells only digital goods');
  setting('sells', 'physical,digital');
  ok((await admin.get('/admin')).text.includes('Set shipping rates'), 'setup cards: …but shipping stays when it sells physical goods too');
  x = await staff.get('/admin');
  ok(x.status === 200 && !x.text.includes('Add a product') && !x.text.includes('Hide setup'), 'setup cards: staff without access to a page do not see its card, and see no Hide link');
  ok((await staff.post('/admin/setup-cards/hide', {})).status === 403 && one("SELECT value FROM cms_settings WHERE key = 'setup_cards'").value === '1', 'setup cards: a non-owner cannot hide the section');
  ok((await admin.get('/admin')).text.includes('Hide setup'), 'setup cards: the owner sees Hide setup');
  const cacheBefore = one("SELECT value FROM cms_settings WHERE key = 'html_cache_version'")?.value;
  x = await new Browser().post('/admin/setup-cards/hide', {});
  ok(x.loc === '/admin/login' && one("SELECT value FROM cms_settings WHERE key = 'setup_cards'").value === '1', 'setup cards: hide needs a signed-in admin');
  x = await admin.post('/admin/setup-cards/hide', {}, { origin: 'https://evil.example' });
  ok(x.status === 403 && one("SELECT value FROM cms_settings WHERE key = 'setup_cards'").value === '1', 'setup cards: hide refuses a cross-origin request');
  x = await admin.post('/admin/setup-cards/hide', {});
  ok(x.loc === '/admin' && one("SELECT value FROM cms_settings WHERE key = 'setup_cards'").value === '0' && !(await admin.get('/admin')).text.includes('class="setup"'), 'setup cards: Hide setup turns the section off');
  ok(one("SELECT COUNT(*) n FROM cms_activity WHERE what = 'Setup cards hidden'").n === 1, 'setup cards: Hide writes an activity entry');
  ok(one("SELECT value FROM cms_settings WHERE key = 'html_cache_version'")?.value === cacheBefore, 'setup cards: Hide leaves the storefront cache alone');
  unset('setup_cards'); unset('sells');
}

// Settings: a list of sections beside every settings page.
{
  const samId2 = one("SELECT id FROM cms_admins WHERE email = 'staff@example.com'").id;
  let x = await admin.get('/admin/settings/limits');
  ok(x.text.includes('class="set-list"') && /<a href="\/admin\/settings\/limits" class="on" aria-current="page">Order limits<\/a>/.test(x.text) && x.text.includes('href="/admin/settings/staff"'), 'settings: a page lists the sections, the current one highlighted');
  ok((await admin.get('/admin/settings')).text.includes('set-list'), 'settings: the index has the list too');
  await admin.post(`/admin/settings/staff/${samId2}`, { perm: ['settings'] });
  x = await staff.get('/admin/settings/general');
  ok(x.text.includes('href="/admin/settings/limits"') && !x.text.includes('href="/admin/settings/shipping"') && !x.text.includes('href="/admin/settings/webhooks"'), 'settings: staff see only the sections they can open');
  ok((await staff.get('/admin/settings/webhooks')).status === 403 && (await staff.get('/admin/settings/shipping')).status === 403, 'settings: staff cannot open a section they have no permission for');
  await admin.post(`/admin/settings/staff/${samId2}`, { perm: ['orders'] });
}

// Exit only once stdout has drained: in CI stdout is a pipe, and process.exit() right after a large
// console.log cut the report at the pipe buffer (64 KiB), hiding the summary and every later ✘ line.
process.stdout.write(`${out.join('\n')}\n\n${pass} passed, ${fail} failed\n`, () => process.exit(fail ? 1 : 0));

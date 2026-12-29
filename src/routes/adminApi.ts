// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The admin API (docs/api.md): products, inventory and orders for the owner's own systems. Off by default.
 *
 * Signed in with a bearer token only (lib/apiTokens.ts). Mounted before the same-origin check and never reads a
 * cookie, so an admin session means nothing here and a token means nothing in the admin. No CORS headers are sent,
 * so a web page on another site cannot call it. There are no routes for settings, staff, secrets, customers, making refunds,
 * store credit or gift cards. Order answers select no column that holds buyer data: that has one route, a scope and a daily limit
 * of its own, and goes in the same access log as when staff open an order.
 */
import { isLocal, timeOf } from '../core/localDelivery';
import { balanceCents, fullValue } from '../core/deposits';
import { addonsJson, orderAddons, parseAddons } from '../core/addons';
import { publishAtFor, scheduleError } from '../core/schedule';
import { quantityText, settingError, type QuantitySetting } from '../core/quantityRules';
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../types';
import { CURRENCY, getProduct, loadProducts, MAX_VARIANTS, purchaseKeys, SLUG_RE, splitKey, STOCK_KEY_RE, PRODUCT_STATUSES, type Product, type ProductStatus } from '../core/catalog';
import { fieldStatements, fieldValuesOf, allFieldValues, loadFieldDefs, parseFieldValue, type FieldDef } from '../core/customFields';
import { htmlCacheBump } from '../core/htmlCacheVersion';
import { readCapped } from '../core/http';
import { claimIpSlot } from '../core/placeOrder';
import { cleanBarcode } from '../core/pricing';
import { ensureStockRows, isOrderId, readAllStock } from '../core/stock';
import { fillStatement, readBackorderDates, today } from '../core/backorders';
import { cancelOrder, markDelivered, outForDelivery, physicalLines, readyForPickup, shipParcel, type Refused } from '../lib/fulfillment';
import { carrierOf } from '../lib/carrierChoice';
import { addEvent, ERASED, getLines, getOrder } from '../lib/orders';
import { addOrderTags, orderTagsOf, removeOrderTags } from '../lib/orderTags';
import { listShipments } from '../core/shipments';
import { MAX_TAGS_PER_ACTION, MAX_TAGS_PER_ORDER, parseOrderTags, splitTagList } from '../core/orderTags';
import type { OrderView } from '../types';
import { SHOP_URL } from '../core/store';
import { actorOf, API_BASE, findToken, hasScope, logPath, logStatement, TOKEN_RE, type ApiScope, type ApiToken } from '../lib/apiTokens';
import { ipKey } from '../lib/auth';
import { parseBands } from '../core/orderTax';
import { partJson, PART_LIMITS, readPart, wayOf, type Part, type PartDraft } from '../core/checkoutParts';
import { countParts, knownFor, programParts, replaceParts } from '../lib/checkoutParts';
import { shippingZones } from '../lib/shipping';

/** Requests a minute per token, and of those, changes. */
export const API_PER_MIN = 120;
export const API_WRITES_PER_MIN = 60;
/** Refused sign-ins per address in 15 minutes before it gets 429 instead of 401. */
export const API_FAILS = 30;
/** Orders whose buyer one token can read in 24 hours, so a stolen one can't empty the shop's customer list in an afternoon. */
export const API_BUYERS_PER_DAY = 500;
const FAIL_WINDOW = 15 * 60_000;
const MAX_BODY = 256 * 1024;
const MAX_PRICE_CENTS = 100_000_000;
const MAX_STOCK = 100_000;
const MAX_PAGE = 100;

type ApiEnv = { Bindings: AppEnv['Bindings']; Variables: AppEnv['Variables'] & { apiToken: ApiToken; apiLogged: boolean } };
type Ctx = Context<ApiEnv>;
type Status = 200 | 400 | 401 | 403 | 404 | 405 | 409 | 415 | 429 | 500;

const fail = (c: Ctx, status: Status, error: string, message: string, headers: Record<string, string> = {}) => c.json({ error, message }, status, headers);
/** The same context as the shared helpers type it. */
const app = (c: Ctx) => c as unknown as Context<AppEnv>;

const api = new Hono<ApiEnv>();

api.use('*', async (c, next) => {
  await next();
  c.header('cache-control', 'no-store');
  c.header('x-content-type-options', 'nosniff');
  c.header('x-robots-tag', 'noindex, nofollow');
  c.header('referrer-policy', 'no-referrer');
  c.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
  c.header('strict-transport-security', 'max-age=31536000');
});

/** A refused sign-in: counted per address, so guessing turns into 429. */
async function refuse(c: Ctx, error: string, message: string, known?: ApiToken): Promise<Response> {
  const slot = await claimIpSlot(c.env.DB, await ipKey(app(c), 'api'), API_FAILS, Date.now(), FAIL_WINDOW);
  if (slot === null) return fail(c, 429, 'rate_limited', 'Too many refused requests. Try again in 15 minutes.', { 'retry-after': '900' });
  // A dead token still in use is worth showing the owner; the per-address budget bounds how much of this is written.
  if (known) await logStatement(c.env.DB, { tokenId: known.id, tokenName: known.name, method: c.req.method, path: c.req.path, status: 401 }).run();
  return fail(c, 401, error, message, { 'www-authenticate': 'Bearer error="invalid_token"' });
}

api.use('*', async (c, next) => {
  const header = c.req.header('authorization') ?? '';
  // Off: say nothing, not even that there is an API. An app the owner let in works all the same.
  const off = !c.var.settings.api_enabled, nothing = () => fail(c, 404, 'not_found', 'Not found.');
  if (!header) return off ? nothing() : fail(c, 401, 'missing_token', 'Send the token as "Authorization: Bearer <token>".', { 'www-authenticate': 'Bearer' });
  const sent = /^Bearer[ ]+(\S+)$/i.exec(header)?.[1] ?? '';
  const token = TOKEN_RE.test(sent) ? await findToken(c.env.DB, sent) : null;
  if (off && !token?.app) return nothing();
  if (!token || !token.ownerStillThere) return refuse(c, 'invalid_token', 'This token is not valid.');
  if (token.revokedAt !== null) return refuse(c, 'token_revoked', 'This token was revoked.', token);
  if (token.expiresAt <= Date.now()) return refuse(c, 'token_expired', 'This token has expired.', token);
  if (token.app?.status === 'paused') return fail(c, 403, 'app_paused', 'The shop has paused this app.');
  const now = Date.now();
  if ((await claimIpSlot(c.env.DB, `api:tok:${token.id}`, API_PER_MIN, now, 60_000)) === null) {
    // One log line a minute, not one for every refused request.
    if ((await claimIpSlot(c.env.DB, `api:lim:${token.id}`, 1, now, 60_000)) !== null) {
      await logStatement(c.env.DB, { tokenId: token.id, tokenName: token.name, method: c.req.method, path: c.req.path, status: 429 }).run();
    }
    return fail(c, 429, 'rate_limited', `At most ${API_PER_MIN} requests a minute per token.`, { 'retry-after': '60' });
  }
  c.set('apiToken', token);
  await next();
  // Every use is logged. A change already wrote its line inside its own batch.
  if (!c.var.apiLogged) {
    try {
      await c.env.DB.batch([
        logStatement(c.env.DB, { tokenId: token.id, tokenName: token.name, method: c.req.method, path: c.req.path, status: c.res.status }),
        touched(c.env.DB, token.id),
      ]);
    } catch {
      // No log, no answer: what was read must not leave without a trace.
      console.error('api log not written');
      c.res = undefined;
      c.res = new Response(JSON.stringify({ error: 'unavailable', message: 'Try again.' }), { status: 500, headers: { 'content-type': 'application/json' } });
    }
  }
});

const touched = (db: D1Database, id: string) =>
  db.prepare('UPDATE api_tokens SET last_used_at = ?1 WHERE id = ?2 AND (last_used_at IS NULL OR last_used_at < ?1 - 60000)').bind(Date.now(), id);

api.onError((err, c) => {
  console.error('api', err instanceof Error ? err.name : 'Error');
  return c.json({ error: 'unavailable', message: 'Something went wrong. Try again.' }, 500);
});

/** The scope of a route; writes have their own, smaller budget. */
const need = (scope: ApiScope) => async (c: Ctx, next: () => Promise<void>) => {
  if (!hasScope(c.var.apiToken.scopes, scope)) return fail(c, 403, 'insufficient_scope', `This token does not have the ${scope} scope.`);
  if (scope.endsWith(':write') && (await claimIpSlot(c.env.DB, `api:w:${c.var.apiToken.id}`, API_WRITES_PER_MIN, Date.now(), 60_000)) === null) {
    return fail(c, 429, 'rate_limited', `At most ${API_WRITES_PER_MIN} changes a minute per token.`, { 'retry-after': '60' });
  }
  await next();
};

async function jsonBody(c: Ctx): Promise<Record<string, unknown> | Response> {
  if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return fail(c, 415, 'unsupported_media_type', 'Send the body as application/json.');
  const text = await readCapped(c.req.raw, MAX_BODY);
  if (text === null) return fail(c, 400, 'request_too_large', 'The request body is too large.');
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch { /* below */ }
  return fail(c, 400, 'invalid_request', 'The body must be a JSON object.');
}

const limitOf = (c: Ctx) => {
  const n = Number(c.req.query('limit') || 50);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_PAGE) : 50;
};

/** Statements that record a change, to run inside the change's own batch: the API log and the admin's activity log. */
function record(c: Ctx, change: string): D1PreparedStatement[] {
  const t = c.var.apiToken;
  return [
    logStatement(c.env.DB, { tokenId: t.id, tokenName: t.name, method: c.req.method, path: c.req.path, status: 200, change }),
    c.env.DB.prepare('INSERT INTO cms_activity (at, admin_id, admin, what) VALUES (?1, ?2, ?3, ?4)').bind(Date.now(), t.id, actorOf(t), change.slice(0, 300)),
    touched(c.env.DB, t.id),
  ];
}
/** Aborts the batch unless the statement before changed one row. */
const oneRow = (db: D1Database) => db.prepare('INSERT INTO api_write_guard (sentinel) SELECT 1 WHERE changes() <> 1');
const conflict = (e: unknown) => String(e instanceof Error ? e.message : e).includes('sentinel = 0');

api.get('/', (c) => {
  const t = c.var.apiToken;
  return c.json({ shop: { name: c.var.settings.store_name, url: SHOP_URL }, token: { name: t.name, scopes: t.scopes, expires_at: new Date(t.expiresAt).toISOString() }, currency: CURRENCY });
});

// ── Products ─────────────────────────────────────────────────────────────
/** Prices are minor units of the store currency, or satoshis for a product priced in BTC. Cost per item is left out. */
function productJson(p: Product, custom: Record<string, string>, defs: readonly FieldDef[]) {
  const btc = p.priceUnit === 'btc';
  const prices = (cents: number | null, sats: number | null, compareCents: number | null, compareSats: number | null) => (btc
    ? { price_sats: sats, compare_at_price_sats: compareSats }
    : { price_cents: cents, compare_at_price_cents: compareCents });
  return {
    slug: p.slug, name: p.name, status: p.status, publish_at: p.publishAt ? new Date(p.publishAt).toISOString() : null, kind: p.giftCard ? 'gift_card' : p.kind, description: p.description,
    price_unit: btc ? 'btc' : 'currency', currency: CURRENCY,
    ...prices(p.priceCents, p.priceSats, p.compareAtCents, p.compareAtSats),
    // Only on a bundle: what one unit contains. Its stock is what the items allow.
    ...(p.bundle ? { bundle_items: p.bundle.items.map((i) => ({ key: i.key, quantity: i.quantity })) } : {}),
    pay_what_you_want: !!p.pwyw, barcode: p.barcode, vendor: p.vendor, product_type: p.productType, tags: p.tags,
    options: p.options.map((o) => o.name),
    preorder_note: p.preorderNote || null, deposit_percent: p.depositPct || null,
    // How many a buyer can order at once; max_quantity null: the shop's own limit.
    min_quantity: p.minQty, case_size: p.qtyStep, max_quantity: p.maxQty,
    // Only companies with it in their catalog see it.
    company_only: p.companyOnly,
    // Read only here; set up in the admin. Prices are in the product's own price unit.
    addons: parseAddons(p.addonsRaw).map(({ id, kind, name, required, price, max, choices }) => ({ id, kind, name, required, ...(kind === 'choice' ? { choices } : { price }), ...(kind === 'text' ? { max_length: max } : {}) })),
    variants: p.variants.map((v) => ({ id: v.id, key: v.key, title: v.title, sku: v.sku, barcode: v.barcode, ...prices(v.priceCents, v.priceSats, v.compareAtCents, v.compareAtSats) })),
    custom_fields: Object.fromEntries(defs.filter((d) => custom[d.key] !== undefined).map((d) => [d.key, d.type === 'yes_no' ? custom[d.key] === '1' : d.type === 'entries' ? custom[d.key]!.split(',') : custom[d.key]])),
    updated_at: new Date(p.updatedAt).toISOString(),
  };
}

api.get('/products', need('products:read'), async (c) => {
  const status = c.req.query('status');
  if (status && !(PRODUCT_STATUSES as readonly string[]).includes(status)) return fail(c, 400, 'invalid_request', `status is one of ${PRODUCT_STATUSES.join(', ')}.`);
  const after = c.req.query('after') ?? '';
  const limit = limitOf(c);
  const all = (await loadProducts(c.env.DB, status ? { status: status as ProductStatus } : {}))
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)).filter((p) => !after || p.slug > after);
  const page = all.slice(0, limit);
  const [defs, values] = await Promise.all([loadFieldDefs(c.env.DB, 'product'), allFieldValues(c.env.DB, 'product')]);
  return c.json({ products: page.map((p) => productJson(p, values.get(p.slug) ?? {}, defs)), next_after: all.length > page.length ? page[page.length - 1].slug : null });
});

const oneProduct = async (c: Ctx, slug: string) => (SLUG_RE.test(slug) ? getProduct(c.env.DB, slug) : null);

api.get('/products/:slug', need('products:read'), async (c) => {
  const p = await oneProduct(c, c.req.param('slug') ?? '');
  if (!p) return fail(c, 404, 'not_found', 'No such product.');
  return c.json({ product: productJson(p, await fieldValuesOf(c.env.DB, 'product', p.slug), await loadFieldDefs(c.env.DB, 'product')) });
});

const PRODUCT_KEYS = ['name', 'description', 'status', 'publish_at', 'price_cents', 'compare_at_price_cents', 'min_quantity', 'case_size', 'max_quantity', 'company_only', 'custom_fields', 'variants', 'if_updated_at'];
const VARIANT_KEYS = ['id', 'price_cents', 'compare_at_price_cents', 'sku', 'barcode'];
const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_PRICE_CENTS;
const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

type Sets = [column: string, value: string | number | null][];
type Planned = { ok: true; sets: Sets; variants: { id: string; sets: Sets }[]; custom: Record<string, string | null>; changes: string[] } | { ok: false; status: 400 | 403; error: string; message: string };

/** What a PATCH would change, or why it is refused. Nothing is written here. */
function planProduct(p: Product, body: Record<string, unknown>, defs: readonly FieldDef[], stored: Record<string, string>): Planned {
  const bad = (message: string): Planned => ({ ok: false, status: 400, error: 'invalid_request', message });
  const locked = (message: string): Planned => ({ ok: false, status: 403, error: 'not_allowed', message });
  if (p.giftCard) return locked('Gift card products can only be changed in the admin.');
  const unknown = Object.keys(body).filter((k) => !PRODUCT_KEYS.includes(k));
  if (unknown.length) return bad(`Unknown field: ${unknown.slice(0, 5).join(', ').slice(0, 100)}.`);
  const sets: Sets = [];
  const changes: string[] = [];
  const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);

  if (has(body, 'name')) {
    const name = typeof body.name === 'string' ? oneLine(body.name) : '';
    if (!name || name.length > 120) return bad('name is required, up to 120 characters.');
    if (name !== p.name) { sets.push(['name', name]); changes.push('name'); }
  }
  if (has(body, 'description')) {
    if (typeof body.description !== 'string') return bad('description is text.');
    const d = body.description.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
    if (d.length > 5000) return bad('description is limited to 5,000 characters.');
    if (d !== p.description) { sets.push(['description', d]); changes.push('description'); }
  }
  if (has(body, 'status')) {
    if (!(PRODUCT_STATUSES as readonly unknown[]).includes(body.status)) return bad(`status is one of ${PRODUCT_STATUSES.join(', ')}.`);
    if (body.status !== p.status) { sets.push(['status', body.status as string]); changes.push(`status ${p.status} → ${body.status}`); }
  }
  // When a draft goes live. Any other status drops the date, and so does putting a product back to draft (core/schedule.ts).
  const status = (has(body, 'status') ? body.status : p.status) as ProductStatus;
  let publishAt: number | null | undefined;
  if (has(body, 'publish_at')) {
    if (body.publish_at === null) publishAt = null;
    else {
      publishAt = typeof body.publish_at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(body.publish_at) ? Date.parse(body.publish_at) : NaN;
      if (!Number.isFinite(publishAt)) return bad('publish_at is a time with its offset, like 2027-03-31T09:00:00Z, or null.');
      const wrong = publishAt === p.publishAt ? null : scheduleError(publishAt);
      if (wrong) return bad(`publish_at: ${wrong}`);
      if (status !== 'draft') return bad('publish_at is for a draft: send "status": "draft" with it.');
    }
  }
  const goesLive = publishAtFor(status, publishAt, p);
  if (goesLive !== (p.publishAt ?? null)) { sets.push(['publish_at', goesLive]); changes.push(`publish_at ${p.publishAt ? new Date(p.publishAt).toISOString() : null} → ${goesLive ? new Date(goesLive).toISOString() : null}`); }
  // A date that has passed but is not written down yet (core/catalog.ts publishDueProducts) must not outlive a new status.
  else if (has(body, 'status') && sets.some(([k]) => k === 'status')) sets.push(['publish_at', goesLive]);

  if (has(body, 'company_only')) {
    if (typeof body.company_only !== 'boolean') return bad('company_only is true or false.');
    if (body.company_only !== p.companyOnly) { sets.push(['company_only', body.company_only ? 1 : 0]); changes.push(body.company_only ? 'for companies only' : 'for everyone'); }
  }
  // How many a buyer can order at once (core/quantityRules.ts). null puts one back to its default.
  if (has(body, 'min_quantity') || has(body, 'case_size') || has(body, 'max_quantity')) {
    const given = (k: string, now: number | null, none: number | null) => (!has(body, k) ? now : body[k] === null ? none : typeof body[k] === 'number' ? (body[k] as number) : NaN);
    const q: QuantitySetting = { minQty: given('min_quantity', p.minQty, 1)!, qtyStep: given('case_size', p.qtyStep, 1)!, maxQty: given('max_quantity', p.maxQty, null) };
    const wrong = settingError(q, p);
    if (wrong) return bad(wrong);
    if (quantityText(q) !== quantityText(p)) { sets.push(['min_qty', q.minQty], ['qty_step', q.qtyStep], ['max_qty', q.maxQty]); changes.push(`quantity ${quantityText(p)} → ${quantityText(q)}`); }
  }

  const btc = p.priceUnit === 'btc';
  /** The two price columns of the product or of one variant: the new pair must still make sense together. */
  const prices = (input: Record<string, unknown>, now: { price: number; compare: number | null }, label: string): Planned | Sets => {
    if (!has(input, 'price_cents') && !has(input, 'compare_at_price_cents')) return [];
    if (btc) return locked('This product is priced in BTC: change its prices in the admin.');
    if (p.pwyw) return locked('This product is pay what you want: change its prices in the admin.');
    let price = now.price, compare = now.compare;
    if (has(input, 'price_cents')) {
      if (!isPrice(input.price_cents)) return bad(`${label}price_cents is a whole number of minor units from 1 to ${MAX_PRICE_CENTS}.`);
      price = input.price_cents;
    }
    if (has(input, 'compare_at_price_cents')) {
      if (input.compare_at_price_cents !== null && !isPrice(input.compare_at_price_cents)) return bad(`${label}compare_at_price_cents is a whole number of minor units, or null.`);
      compare = input.compare_at_price_cents as number | null;
    }
    if (compare !== null && compare <= price) return bad(`${label}compare_at_price_cents must be higher than price_cents, or null.`);
    const out: Sets = [];
    if (price !== now.price) { out.push(['price_cents', price]); changes.push(`${label}price_cents ${now.price} → ${price}`); }
    if (compare !== now.compare) { out.push(['compare_at_cents', compare]); changes.push(`${label}compare_at_price_cents ${now.compare} → ${compare}`); }
    return out;
  };

  if (p.options.length && (has(body, 'price_cents') || has(body, 'compare_at_price_cents'))) return bad('This product has variants: set prices under "variants".');
  const own = prices(body, { price: p.priceCents, compare: p.compareAtCents }, '');
  if (!Array.isArray(own)) return own;
  sets.push(...own);

  const variants: { id: string; sets: Sets }[] = [];
  if (has(body, 'variants')) {
    if (!Array.isArray(body.variants) || body.variants.length > MAX_VARIANTS) return bad(`variants is a list of up to ${MAX_VARIANTS}.`);
    const seen = new Set<string>();
    for (const raw of body.variants as unknown[]) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('Each variant is an object with an id.');
      const input = raw as Record<string, unknown>;
      const odd = Object.keys(input).filter((k) => !VARIANT_KEYS.includes(k));
      if (odd.length) return bad(`Unknown variant field: ${odd.slice(0, 5).join(', ').slice(0, 100)}.`);
      const v = p.variants.find((x) => x.id === input.id);
      if (!v || seen.has(v.id)) return bad('Each variant needs the id of one of this product’s variants, once.');
      seen.add(v.id);
      const label = `variant ${v.id} `;
      const own = prices(input, { price: v.priceCents, compare: v.compareAtCents }, label);
      if (!Array.isArray(own)) return own;
      for (const [key, clean] of [['sku', (x: string) => oneLine(x)], ['barcode', cleanBarcode]] as const) {
        if (!has(input, key)) continue;
        const x = input[key];
        if (typeof x !== 'string' || x.length > 60) return bad(`${label}${key} is text, up to 60 characters.`);
        const value = clean(x);
        if (value !== v[key]) { own.push([key, value]); changes.push(`${label}${key}`); }
      }
      if (own.length) variants.push({ id: v.id, sets: own });
    }
  }

  const custom: Record<string, string | null> = {};
  if (has(body, 'custom_fields')) {
    const input = body.custom_fields;
    if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('custom_fields is an object of key and value.');
    for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
      const d = defs.find((x) => x.key === key);
      if (!d) return bad(`No custom field with the key “${key.slice(0, 40)}”.`);
      const list = d.type === 'entries' && Array.isArray(raw) && raw.every((x) => typeof x === 'string');
      if (raw !== null && !list && !['string', 'number', 'boolean'].includes(typeof raw)) return bad(`custom_fields.${key} is ${d.type === 'entries' ? 'a list of entry handles or null' : 'text, a number, true, false or null'}.`);
      const r = parseFieldValue(d.type, raw === null ? '' : Array.isArray(raw) ? raw.join(',') : String(raw), d.content?.choices);
      if (!r.ok) return bad(`custom_fields.${key} ${r.error}.`);
      if (r.value !== (stored[key] ?? null)) { custom[key] = r.value; changes.push(`custom field ${key}`); }
    }
  }
  return { ok: true, sets, variants, custom, changes };
}

const setSql = (sets: Sets, from: number) => sets.map(([col], i) => `${col} = ?${from + i}`);

api.patch('/products/:slug', need('products:write'), async (c) => {
  const p = await oneProduct(c, c.req.param('slug') ?? '');
  if (!p) return fail(c, 404, 'not_found', 'No such product.');
  const body = await jsonBody(c);
  if (body instanceof Response) return body;
  const db = c.env.DB;
  const [defs, stored] = await Promise.all([loadFieldDefs(db, 'product'), fieldValuesOf(db, 'product', p.slug)]);
  const plan = planProduct(p, body, defs, stored);
  if (!plan.ok) return fail(c, plan.status, plan.error, plan.message);
  const changedMeanwhile = () => fail(c, 409, 'conflict', 'The product changed since it was read. Read it again.');
  if (body.if_updated_at !== undefined && body.if_updated_at !== new Date(p.updatedAt).toISOString()) return changedMeanwhile();

  if (plan.changes.length) {
    const now = Math.max(Date.now(), p.updatedAt + 1);
    // Columns come from planProduct, never from the request.
    const stmts: D1PreparedStatement[] = [
      db.prepare(`UPDATE products SET ${[...setSql(plan.sets, 4), 'updated_at = ?1'].join(', ')} WHERE slug = ?2 AND updated_at = ?3`)
        .bind(now, p.slug, p.updatedAt, ...plan.sets.map(([, v]) => v)),
      oneRow(db),
      ...plan.variants.flatMap((v) => [
        db.prepare(`UPDATE product_variants SET ${setSql(v.sets, 3).join(', ')} WHERE product_slug = ?1 AND id = ?2`).bind(p.slug, v.id, ...v.sets.map(([, x]) => x)),
        oneRow(db),
      ]),
      ...fieldStatements(db, 'product', p.slug, plan.custom, now),
      htmlCacheBump(db),
      ...record(c, `product ${p.slug}: ${plan.changes.join(', ')}`),
    ];
    try {
      await db.batch(stmts);
    } catch (e) {
      if (conflict(e)) return changedMeanwhile();
      throw e;
    }
    c.set('apiLogged', true);
  }
  const after = (await getProduct(db, p.slug))!;
  return c.json({ product: productJson(after, await fieldValuesOf(db, 'product', p.slug), defs), changed: plan.changes });
});

// ── Inventory ────────────────────────────────────────────────────────────
type StockRow = { key: string; product: string; variant_id: string | null; sku: string | null; title: string | null; available: number | null; backorder_date?: string };
/** Ship dates that are still ahead: the keys that sell on backorder today. */
const backorderNow = async (db: D1Database) => Object.fromEntries(Object.entries(await readBackorderDates(db)).filter(([, d]) => d >= today()));
const stockRows = (products: Product[], stock: Record<string, number>, backorder: Record<string, string>): StockRow[] => products.flatMap((p): StockRow[] => (p.variants.length
  ? p.variants.map((v) => ({ key: v.key, product: p.slug, variant_id: v.id, sku: v.sku, title: v.title, available: stock[v.key] ?? null }))
  : [{ key: p.slug, product: p.slug, variant_id: null, sku: null, title: null, available: stock[p.slug] ?? null }])
  .map((r) => (p.kind === 'physical' && backorder[r.key] ? { ...r, backorder_date: backorder[r.key] } : r)));

api.get('/inventory', need('inventory:read'), async (c) => {
  const after = c.req.query('after') ?? '';
  const limit = limitOf(c);
  const all = stockRows(await loadProducts(c.env.DB), await readAllStock(c.env.DB), await backorderNow(c.env.DB))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).filter((r) => !after || r.key > after);
  const page = all.slice(0, limit);
  return c.json({ inventory: page, next_after: all.length > page.length ? page[page.length - 1].key : null });
});

/** The product a stock key belongs to, when the key is one that is sold. */
async function stockKey(c: Ctx, key: string): Promise<Product | null> {
  if (!STOCK_KEY_RE.test(key)) return null;
  const p = await getProduct(c.env.DB, splitKey(key).slug);
  return p && purchaseKeys(p).includes(key) ? p : null;
}

api.get('/inventory/:key', need('inventory:read'), async (c) => {
  const key = c.req.param('key') ?? '';
  const p = await stockKey(c, key);
  if (!p) return fail(c, 404, 'not_found', 'No such stock key.');
  return c.json(stockRows([p], await readAllStock(c.env.DB), await backorderNow(c.env.DB)).find((r) => r.key === key)!);
});

const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

api.patch('/inventory/:key', need('inventory:write'), async (c) => {
  const key = c.req.param('key') ?? '';
  const p = await stockKey(c, key);
  if (!p) return fail(c, 404, 'not_found', 'No such stock key.');
  if (p.giftCard) return fail(c, 403, 'not_allowed', 'Gift card products can only be changed in the admin.');
  if (p.bundle) return fail(c, 403, 'not_allowed', 'A bundle has no stock of its own: change the stock of its items.');
  const body = await jsonBody(c);
  if (body instanceof Response) return body;
  const keys = Object.keys(body).sort().join(',');
  const adjust = keys === 'adjust' && whole(body.adjust, -MAX_STOCK, MAX_STOCK) && body.adjust !== 0 ? body.adjust as number : null;
  const set = keys === 'available,expected' && whole(body.available, 0, MAX_STOCK) && whole(body.expected, 0, Number.MAX_SAFE_INTEGER) ? { to: body.available as number, from: body.expected as number } : null;
  if (adjust === null && !set) return fail(c, 400, 'invalid_request', `Send {"adjust": n} to add or remove units, or {"available": n, "expected": m} to set a count from 0 to ${MAX_STOCK} that is applied only while it is still m.`);

  const db = c.env.DB;
  await ensureStockRows(db);
  const iso = new Date().toISOString();
  const t = c.var.apiToken;
  // The log line is built from the row inside the batch, so it says what really happened.
  const before = set ? 'CAST(?5 AS INTEGER)' : 'CAST(qty - ?5 AS INTEGER)';
  const change = `'stock ' || slug || ': ' || ${before} || ' → ' || qty`;
  const delta = set ? set.from : adjust!;
  const stmts: D1PreparedStatement[] = [
    set
      ? db.prepare('UPDATE stock SET qty = ?1, updated_at = ?2 WHERE slug = ?3 AND qty = ?4 RETURNING qty').bind(set.to, iso, key, set.from)
      : db.prepare('UPDATE stock SET qty = qty + ?1, updated_at = ?2 WHERE slug = ?3 AND qty + ?1 BETWEEN 0 AND ?4 RETURNING qty').bind(adjust, iso, key, MAX_STOCK),
    oneRow(db),
    db.prepare(`INSERT INTO api_token_log (at, token_id, token_name, method, path, status, change)
      SELECT ?1, ?2, ?3, 'PATCH', ?4, 200, ${change} FROM stock WHERE slug = ?6`).bind(Date.now(), t.id, t.name, logPath(c.req.path), delta, key),
    db.prepare(`INSERT INTO cms_activity (at, admin_id, admin, what) SELECT ?1, ?2, ?3, ${change} FROM stock WHERE slug = ?4 AND ?5 IS NOT NULL`)
      .bind(Date.now(), t.id, actorOf(t), key, delta),
    touched(db, t.id),
    htmlCacheBump(db),
    // Last: new units go to waiting backorders before anyone can buy them.
    fillStatement(db),
  ];
  let available: number;
  try {
    const res = await db.batch<{ qty: number; slug?: string; quantity?: number }>(stmts);
    // Answer with what is left to sell.
    available = res[0].results[0].qty - (res[res.length - 1].results ?? []).reduce((n, r) => n + (r.slug === key ? r.quantity! : 0), 0);
  } catch (e) {
    if (!conflict(e)) throw e;
    const now = (await readAllStock(db))[key] ?? 0;
    return c.json({ error: 'conflict', message: set ? 'The count is no longer the expected one (an order may have taken units).' : `The count would go below 0 or above ${MAX_STOCK}.`, available: now }, 409);
  }
  c.set('apiLogged', true);
  return c.json({ key, available });
});

// ── Orders ───────────────────────────────────────────────────
// Named columns only. Buyer name, email, address, phone, note, tracking and receipt data are never selected.
const ORDER_SQL = `SELECT o.id, o.status, o.company_id, o.currency, o.total_cents, o.subtotal_cents, o.discount_cents, COALESCE(o.tip_cents, 0) AS tip_cents, o.tender_cents,
    o.vat_cents, o.vat_rate_bps, o.vat_mode, o.vat_reverse, o.vat_relief_cents, o.vat_bands, COALESCE(o.shipping_kind, 'ship') AS shipping_kind, o.local_delivery, o.buyer_country, o.created_at, o.updated_at,
    m.shipping_cents, m.invoice_total_cents, m.paid_at, m.shipped_at, m.delivered_at, COALESCE(o.channel, 'web') AS channel,
    (SELECT GROUP_CONCAT(t.tag) FROM (SELECT tag FROM order_tags WHERE order_id = o.id ORDER BY tag) t) AS tags,
    (SELECT COALESCE(SUM(r.amount_cents), 0) FROM order_refunds r WHERE r.order_id = o.id) AS refunded_cents, o.deposit_cents, o.balance_open, o.shipping_quote_cents, o.terms_days, o.owed_less_cents, o.po_number, o.duty_cents, o.market_id, o.buyer_currency, o.buyer_rate, b.due_at
  FROM orders o LEFT JOIN cms_order_meta m ON m.order_id = o.id LEFT JOIN order_balances b ON b.order_id = o.id`;
const ORDER_STATUSES = ['reserved', 'awaiting_payment', 'paid', 'shipped', 'cancelled', 'expired'];

type OrderRow = {
  id: string; status: string; company_id: string | null; currency: string; total_cents: number; subtotal_cents: number | null; discount_cents: number | null; tip_cents: number; tender_cents: number | null;
  vat_cents: number | null; vat_rate_bps: number | null; vat_mode: string | null; vat_reverse: number; vat_relief_cents: number; vat_bands: string | null; shipping_kind: string; local_delivery: string | null; buyer_country: string | null; created_at: string; updated_at: string;
  shipping_cents: number | null; invoice_total_cents: number | null; paid_at: number | null; shipped_at: number | null; delivered_at: number | null; channel: string; tags: string | null; refunded_cents: number; deposit_cents: number | null; balance_open: number; shipping_quote_cents: number | null; terms_days: number | null; owed_less_cents: number; po_number: string | null; due_at: number | null; duty_cents: number; market_id: number | null; buyer_currency: string | null; buyer_rate: number | null;
};
type LineRow = { order_id: string; slug: string; quantity: number; unit_price_cents: number; line_cents: number; addon_cents: number; variant_title: string | null; sku: string | null; backorder_qty: number; backorder_date: string | null };

const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);
async function orderJson(db: D1Database, rows: OrderRow[]) {
  if (!rows.length) return [];
  const { results } = await db.prepare(
    `SELECT l.order_id, l.slug, l.quantity, l.unit_price_cents, l.line_cents, l.addon_cents, l.variant_title, l.backorder_qty, l.backorder_date, v.sku
       FROM order_lines l
       LEFT JOIN product_variants v ON instr(l.slug, ':') > 0 AND v.product_slug = substr(l.slug, 1, instr(l.slug, ':') - 1) AND v.id = substr(l.slug, instr(l.slug, ':') + 1)
      WHERE l.order_id IN (SELECT value FROM json_each(?1)) ORDER BY l.order_id, l.slug`,
  ).bind(JSON.stringify(rows.map((r) => r.id))).all<LineRow>();
  const { results: parts } = await db.prepare(
    `SELECT order_id, line_slug, slug, quantity FROM order_line_components
      WHERE order_id IN (SELECT value FROM json_each(?1)) ORDER BY order_id, line_slug, position, slug`,
  ).bind(JSON.stringify(rows.map((r) => r.id))).all<{ order_id: string; line_slug: string; slug: string; quantity: number }>();
  const components = (orderId: string, line: string) => {
    const list = parts.filter((x) => x.order_id === orderId && x.line_slug === line).map((x) => ({ key: x.slug, quantity: x.quantity }));
    return list.length ? { components: list } : {};
  };
  const addons = await orderAddons(db, rows.map((r) => r.id));
  return rows.map((o) => ({
    id: o.id, status: o.status, currency: o.currency,
    subtotal_cents: o.subtotal_cents ?? o.total_cents, discount_cents: o.discount_cents ?? 0, tip_cents: o.tip_cents,
    // Import duties and taxes collected at checkout, part of total_cents.
    ...(o.duty_cents ? { duty_cents: o.duty_cents } : {}),
    // The goods after discounts, plus the tip; less the VAT taken out of the prices under reverse charge.
    total_cents: o.total_cents,
    shipping_cents: o.shipping_cents, shipping_kind: o.shipping_kind,
    // The shop's own delivery, and the time picked (in the shop's time zone). Not on other orders.
    ...(isLocal(o) ? { local_delivery: timeOf(o.local_delivery) ?? {} } : {}),
    vat_cents: o.vat_cents, vat_rate_bps: o.vat_rate_bps, vat_mode: o.vat_mode,
    reverse_charge: o.vat_reverse === 1, vat_relief_cents: o.vat_relief_cents,
    // Net and VAT per rate; null on orders from before they were stored.
    vat_rates: parseBands(o.vat_bands)?.map((b) => ({ rate_bps: b.rate, net_cents: b.net, vat_cents: b.vat })) ?? null,
    // What the buyer pays in all (as lib/orders.ts invoiceTotal), and the part of it paid from a balance.
    // On an order paid in two, all of it; what is still to pay is below.
    amount_total_cents: (o.deposit_cents != null || o.terms_days != null) && o.balance_open ? fullValue(o) : o.invoice_total_cents != null ? o.invoice_total_cents + (o.tender_cents ?? 0) : o.total_cents + (o.shipping_cents ?? 0),
    tender_cents: o.tender_cents ?? 0,
    ...(o.deposit_cents != null ? { deposit_cents: o.deposit_cents, balance_due_cents: balanceCents(o) } : {}),
    // On payment terms: it ships before it is paid. balance_due_cents is 0 once it is.
    ...(o.terms_days != null ? { terms_days: o.terms_days, balance_due_cents: balanceCents(o), due_at: o.due_at ? new Date(o.due_at).toISOString() : null, taken_off_cents: o.owed_less_cents } : {}),
    ...(o.po_number ? { po_number: o.po_number } : {}),
    // Placed in a market: amounts above are in `currency`; its buyer read them in shown_currency, at this rate.
    ...(o.market_id ? { market_id: o.market_id, ...(o.buyer_currency ? { shown_currency: o.buyer_currency, shown_rate: o.buyer_rate } : {}) } : {}),
    company_id: o.company_id, country: o.buyer_country, channel: o.channel, tags: splitTagList(o.tags),
    // All refunds together, to Bitcoin and to a balance. One order has them one by one.
    refunded_cents: o.refunded_cents,
    created_at: o.created_at, updated_at: o.updated_at, paid_at: iso(o.paid_at), shipped_at: iso(o.shipped_at), delivered_at: iso(o.delivered_at),
    items: results.filter((l) => l.order_id === o.id).map((l) => ({
      key: l.slug, sku: l.sku, title: l.variant_title, quantity: l.quantity, unit_price_cents: l.unit_price_cents, line_cents: l.line_cents,
      ...(l.backorder_qty ? { backorder_quantity: l.backorder_qty, backorder_date: l.backorder_date } : {}),
      // A bundle line: what one unit held when it was ordered.
      ...components(o.id, l.slug),
      // What was added to the line, on top of line_cents. Never what the buyer typed.
      ...(l.addon_cents || addons.get(o.id)?.some((a) => a.line_slug === l.slug) ? { addon_cents: l.addon_cents, addons: addonsJson((addons.get(o.id) ?? []).filter((a) => a.line_slug === l.slug)) } : {}),
    })),
  }));
}

api.get('/orders', need('orders:read'), async (c) => {
  const status = c.req.query('status') ?? '';
  if (status && !ORDER_STATUSES.includes(status)) return fail(c, 400, 'invalid_request', `status is one of ${ORDER_STATUSES.join(', ')}.`);
  const before = c.req.query('before') ?? '';
  let mark: { created_at: string } | null = null;
  if (before) {
    mark = isOrderId(before) ? await c.env.DB.prepare('SELECT created_at FROM orders WHERE id = ?1').bind(before).first<{ created_at: string }>() : null;
    if (!mark) return fail(c, 400, 'invalid_request', 'before is the id of an order.');
  }
  const tag = parseOrderTags(c.req.query('tag') ?? '')[0] ?? '', since = c.req.query('created_after') ?? '';
  if (since && (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(since) || Number.isNaN(Date.parse(since)))) return fail(c, 400, 'invalid_request', 'created_after is a time in UTC, like 2027-03-31T12:00:00Z.');
  const limit = limitOf(c);
  const { results } = await c.env.DB.prepare(
    `${ORDER_SQL} WHERE (?5 = '' OR EXISTS (SELECT 1 FROM order_tags t WHERE t.order_id = o.id AND t.tag = ?5)) AND (?6 = '' OR o.created_at > ?6) AND (?1 = '' OR o.status = ?1) AND (?2 = '' OR o.created_at < ?3 OR (o.created_at = ?3 AND o.id < ?2))
     ORDER BY o.created_at DESC, o.id DESC LIMIT ?4`,
  ).bind(status, before, mark?.created_at ?? '', limit + 1, tag, since && new Date(since).toISOString()).all<OrderRow>();
  const page = results.slice(0, limit);
  return c.json({ orders: await orderJson(c.env.DB, page), next_before: results.length > page.length ? page[page.length - 1].id : null });
});

/** One order, with its parcels and refunds. A tracking number says where a buyer lives, so it is not here. */
async function oneOrder(db: D1Database, id: string) {
  const row = isOrderId(id) ? await db.prepare(`${ORDER_SQL} WHERE o.id = ?1`).bind(id).first<OrderRow>() : null;
  if (!row) return null;
  const [parcels, refunds] = await Promise.all([
    listShipments(db, id),
    db.prepare('SELECT amount_cents, method, created_at FROM order_refunds WHERE order_id = ?1 ORDER BY id').bind(id).all<{ amount_cents: number; method: string; created_at: number }>(),
  ]);
  return {
    ...(await orderJson(db, [row]))[0]!,
    parcels: parcels.map((p) => ({ id: p.id, carrier: p.carrier, shipped_at: iso(p.shipped_at), items: p.items.map((x) => ({ key: x.slug, quantity: x.quantity })) })),
    refunds: refunds.results.map((r) => ({ amount_cents: r.amount_cents, method: r.method, created_at: iso(r.created_at) })),
  };
}

api.get('/orders/:id', need('orders:read'), async (c) => {
  const order = await oneOrder(c.env.DB, c.req.param('id') ?? '');
  return order ? c.json({ order }) : fail(c, 404, 'not_found', 'No such order.');
});

// ── The buyer of one order ───────────────────────────────────────────────
api.get('/orders/:id/buyer', need('buyers:read'), async (c) => {
  const id = c.req.param('id') ?? '', db = c.env.DB, t = c.var.apiToken;
  const o = isOrderId(id) ? await getOrder(db, id) : null;
  if (!o) return fail(c, 404, 'not_found', 'No such order.');
  if (o.pii_erased_at) return c.json({ buyer: null, erased_at: iso(o.pii_erased_at) });
  if ((await claimIpSlot(db, `api:buyers:${t.app?.id ?? t.id}`, API_BUYERS_PER_DAY, Date.now(), 86_400_000)) === null) return fail(c, 429, 'rate_limited', `At most ${API_BUYERS_PER_DAY} buyers a day.`, { 'retry-after': '3600' });
  // First the log, as when staff open the order: no answer leaves without it.
  await db.prepare('INSERT INTO cms_pii_access (at, admin_id, admin, action, subject) VALUES (?1, ?2, ?3, ?4, ?5)').bind(Date.now(), t.id, actorOf(t), 'Read a buyer through the API', id).run();
  const gone = (v: string | null | undefined) => (!v || v === ERASED || v === '[sealed]' ? null : v), kind = o.shipping_kind;
  return c.json({
    buyer: {
      name: gone(o.buyer_name), email: gone(o.buyer_email), phone: gone(o.buyer_phone), company: gone(o.buyer_company), vat_id: gone(o.buyer_vat_id), note: gone(o.buyer_note),
      address: kind === 'pickup' || kind === 'locker' ? null : { street: gone(o.buyer_address), city: gone(o.buyer_city), postal_code: gone(o.buyer_postal_code), country: gone(o.buyer_country) },
      locker: kind === 'locker' ? gone(o.buyer_locker) : null,
      // The shop's own questions at checkout. An app gets the answers to those it asked, not what others did.
      answers: (o.buyer_answers ?? []).filter((a) => !t.app || a.app === t.app.id).map((a) => ({ id: a.ext && (a.app ?? null) === (t.app?.id ?? null) ? a.ext : null, mine: !!a.ext && (a.app ?? null) === (t.app?.id ?? null), question: a.label, answer: a.tick ? a.value === 'Yes' : a.value })),
    },
    // Erased when the order was done; the name and email stay a little longer (Settings → Privacy & data).
    address_erased_at: iso(o.shipping_erased_at ?? null),
    parcels: (await listShipments(db, id)).map((p) => ({ id: p.id, carrier: p.carrier, tracking_number: p.tracking_number })),
  });
});

// ── Changing an order ────────────────────────────────────────────────────
type Done = { ok: true; change: string; extra?: Record<string, unknown> };
type Bad = { ok: false; bad: string };
const bad = (message: string): Bad => ({ ok: false, bad: message });
const unknownKeys = (body: Record<string, unknown>, known: string[]): string | null => {
  const odd = Object.keys(body).filter((k) => !known.includes(k));
  return odd.length ? `Unknown field: ${odd.slice(0, 5).join(', ').slice(0, 100)}.` : null;
};
const flag = (v: unknown) => v === undefined || typeof v === 'boolean';

/**
 * A change to one order. It goes through the steps the admin takes, which are more than one batch, so the log line is written
 * first ("begun") and completed after: a change that can't be logged is not made, and one cut short still left its line.
 */
const changeOrder = (known: string[], run: (c: Ctx, o: OrderView, body: Record<string, unknown>, by: string) => Promise<Done | Refused | Bad>) => async (c: Ctx) => {
  const db = c.env.DB, t = c.var.apiToken, id = c.req.param('id') ?? '';
  const o = isOrderId(id) ? await getOrder(db, id) : null;
  if (!o) return fail(c, 404, 'not_found', 'No such order.');
  // Some changes need nothing said: no body is an empty one.
  const body = c.req.raw.body === null ? {} : await jsonBody(c);
  if (body instanceof Response) return body;
  const odd = unknownKeys(body, known);
  if (odd) return fail(c, 400, 'invalid_request', odd);
  const line = (await logStatement(db, { tokenId: t.id, tokenName: t.name, method: c.req.method, path: c.req.path, status: 0, change: `order ${id}: not finished` }).run()).meta.last_row_id;
  c.set('apiLogged', true);
  const close = (status: number, what: string | null) => db.prepare('UPDATE api_token_log SET status = ?2, change = ?3 WHERE id = ?1').bind(line, status, what);
  const done = await run(c, o, body, t.app ? actorOf(t) : `API “${t.name}”`);
  if (!done.ok) {
    const wrong = 'bad' in done;
    await db.batch([close(wrong ? 400 : 409, null), touched(db, t.id)]);
    return wrong ? fail(c, 400, 'invalid_request', done.bad) : c.json({ error: 'conflict', message: done.error, status: (await getOrder(db, id))?.status ?? null }, 409);
  }
  const what = `order ${id}: ${done.change}`;
  await db.batch([
    close(200, what), touched(db, t.id),
    db.prepare('INSERT INTO cms_activity (at, admin_id, admin, what) VALUES (?1, ?2, ?3, ?4)').bind(Date.now(), t.id, actorOf(t), what.slice(0, 300)),
  ]);
  return c.json({ order: await oneOrder(db, id), ...done.extra });
};
/** Work that may outlive the answer (webhooks, tracking); null where there is none, as in the tests. */
const later = (c: Ctx) => { try { return c.executionCtx; } catch { return null; } };

api.post('/orders/:id/parcels', need('orders:write'), changeOrder(['carrier', 'tracking_number', 'items', 'notify'], async (c, o, b, by) => {
  const tracking = typeof b.tracking_number === 'string' ? b.tracking_number.replace(/\s+/g, '') : '';
  if (!/^[A-Za-z0-9._/-]{1,40}$/.test(tracking)) return bad('tracking_number is required: up to 40 letters, digits and . _ / -');
  const carrier = b.carrier === undefined ? 'other' : typeof b.carrier === 'string' ? carrierOf(c.var.settings, b.carrier)?.id : undefined;
  if (!carrier) return bad('carrier is the id of a carrier your shop uses, such as "dhl", or "other".');
  if (!flag(b.notify)) return bad('notify is true or false.');
  let items: Record<string, number> | null = null;
  if (b.items !== undefined) {
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 100) return bad('items is a list of what is in the parcel, or left out for everything that is left.');
    items = Object.create(null) as Record<string, number>;
    for (const x of b.items as { key?: unknown; quantity?: unknown }[]) {
      if (!x || typeof x.key !== 'string' || x.key in items || !whole(x.quantity, 1, 100_000)) return bad('Each item has the key of an order item, once, and a quantity.');
      items[x.key] = x.quantity;
    }
    const keys = new Set((await c.env.DB.prepare('SELECT slug FROM order_lines WHERE order_id = ?1').bind(o.id).all<{ slug: string }>()).results.map((l) => l.slug)), ships = new Set(physicalLines(await getLines(c.env.DB, o.id)).map((l) => l.slug));
    const odd = Object.keys(items).find((k) => !keys.has(k));
    if (odd) return bad(`This order has no item “${odd.slice(0, 100)}”.`);
    const file = Object.keys(items).find((k) => !ships.has(k));
    if (file) return bad(`“${file.slice(0, 100)}” is downloaded, not shipped.`);
  }
  const r = await shipParcel(c.env, c.var.settings, o, { carrier, tracking, items, notify: b.notify === true, by, ctx: later(c), once: true });
  return r.ok ? { ok: true, change: `${r.completes ? 'shipped' : 'part shipped'}, ${r.count} item${r.count === 1 ? '' : 's'} with ${carrier}`, extra: { parcel_id: r.id } } : r;
}));

api.post('/orders/:id/ready-for-pickup', need('orders:write'), changeOrder(['notify'], async (c, o, b, by) => {
  if (!flag(b.notify)) return bad('notify is true or false.');
  const r = await readyForPickup(c.env, c.var.settings, o, { notify: b.notify === true, by, ctx: later(c) });
  return r.ok ? { ok: true, change: 'ready for pickup' } : r;
}));

api.post('/orders/:id/out-for-delivery', need('orders:write'), changeOrder(['notify'], async (c, o, b, by) => {
  if (!flag(b.notify)) return bad('notify is true or false.');
  const r = await outForDelivery(c.env, c.var.settings, o, { notify: b.notify === true, by, ctx: later(c) });
  return r.ok ? { ok: true, change: 'out for delivery' } : r;
}));

api.post('/orders/:id/delivered', need('orders:write'), changeOrder([], async (c, o, _b, by) => {
  const r = await markDelivered(c.env, o, by);
  return r.ok ? { ok: true, change: 'delivered' } : r;
}));

api.post('/orders/:id/tags', need('orders:write'), changeOrder(['add', 'remove'], async (c, o, b) => {
  const read = (v: unknown): string[] | null => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > MAX_TAGS_PER_ACTION || v.some((x) => typeof x !== 'string')) return null;
    const tags = v.map((x) => parseOrderTags((x as string).replace(/[,\n]/g, ' '))[0]);
    return tags.every(Boolean) ? [...new Set(tags as string[])] : null;
  };
  const add = read(b.add), remove = read(b.remove);
  if (!add || !remove || !(add.length + remove.length)) return bad(`Send add, remove or both: lists of up to ${MAX_TAGS_PER_ACTION} tags of letters, digits, spaces and - _ : .`);
  const have = (await orderTagsOf(c.env.DB, o.id)).filter((t) => !remove.includes(t)), fresh = add.filter((t) => !have.includes(t));
  // Refused before anything is written.
  if (have.length + fresh.length > MAX_TAGS_PER_ORDER) return { ok: false, error: `An order holds up to ${MAX_TAGS_PER_ORDER} tags.` };
  await removeOrderTags(c.env.DB, [o.id], remove);
  await addOrderTags(c.env.DB, [o.id], fresh);
  return { ok: true, change: [fresh.length ? `tagged ${fresh.join(', ')}` : '', remove.length ? `untagged ${remove.join(', ')}` : ''].filter(Boolean).join('; ') || 'tags unchanged' };
}));

api.post('/orders/:id/notes', need('orders:write'), changeOrder(['text'], async (c, o, b, by) => {
  const text = typeof b.text === 'string' ? b.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
  if (!text || text.length > 1000) return bad('text is required, up to 1,000 characters.');
  await addEvent(c.env.DB, o.id, 'comment', text, by);
  return { ok: true, change: 'note added' };
}));

/** Cancelling refunds nothing. `expected_status` keeps a program from cancelling an order that was paid while it was deciding. */
api.post('/orders/:id/cancel', need('orders:write'), changeOrder(['expected_status', 'restock'], async (c, o, b, by) => {
  if (!['reserved', 'awaiting_payment', 'paid'].includes(String(b.expected_status))) return bad('expected_status is the status you read: reserved, awaiting_payment or paid.');
  if (!flag(b.restock)) return bad('restock is true or false.');
  if (b.expected_status === 'paid' && b.restock === undefined) return bad('A paid order needs restock: true puts its items back in stock, false does not.');
  if (o.status !== b.expected_status) return { ok: false, error: `The order is ${o.status} now.` };
  const r = await cancelOrder(c.env, c.var.settings, o, { to: 'cancelled', restock: b.restock === true, by });
  return r.ok ? { ok: true, change: o.status === 'paid' ? `paid order cancelled${b.restock ? ', items back in stock' : ''}` : 'cancelled' } : r;
}));

// ── Checkout: questions and rules ───────────────────────────────────────
const stateOf = (p: Part) => (p.pending ? 'waiting' : p.enabled ? 'on' : 'off');
/** What this program added, never what the owner or another program did. `waiting`: an owner has not said yes to these words yet. */
async function checkoutJson(c: Ctx) {
  const t = c.var.apiToken, [own, zones] = await Promise.all([programParts(c.env.DB, t.app?.id ?? null), shippingZones(c.env.DB, c.var.settings)]);
  return {
    parts: own.map((p) => ({ ...partJson(p.pending ? { ...p, content: p.pending.content, if: p.pending.if ?? p.if } : p), state: stateOf(p), live: p.enabled })),
    delivery_options: zones.flatMap((z) => z.rates.map((r) => ({ id: r.id, name: r.name, zone: z.name, way: wayOf(r) }))),
  };
}
api.get('/checkout', need('checkout:read'), async (c) => c.json(await checkoutJson(c)));

/** All of this program's parts at once: what is not in the list goes. */
api.put('/checkout', need('checkout:write'), async (c) => {
  const body = await jsonBody(c), t = c.var.apiToken, appId = t.app?.id ?? null, no = (message: string) => fail(c, 400, 'invalid_request', message);
  if (body instanceof Response) return body;
  const odd = unknownKeys(body, ['parts']);
  if (odd) return no(odd);
  if (!Array.isArray(body.parts) || body.parts.length > PART_LIMITS.perProgram) return no(`parts is a list of at most ${PART_LIMITS.perProgram}.`);
  const known = await knownFor(c.env.DB, c.var.settings), had = new Map((await programParts(c.env.DB, appId)).map((p) => [p.ext, p])), parts: { ext: string; part: PartDraft }[] = [];
  for (const [i, raw] of body.parts.entries()) {
    const ext = (raw as { id?: unknown } | null)?.id, r = readPart(raw, known);
    if (typeof ext !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(ext) || parts.some((p) => p.ext === ext)) return no(`parts[${i}].id: give each part an id of its own, up to 40 lowercase letters, digits, - and _.`);
    if (!r.ok) return no(`parts[${i}]${r.field ? `.${r.field}` : ''}: ${r.error}`);
    if (appId && had.has(ext) && had.get(ext)!.kind !== r.part.kind) return no(`parts[${i}].kind: "${ext}" is a ${had.get(ext)!.kind}. Give a ${r.part.kind} another id.`);
    parts.push({ ext, part: r.part });
  }
  if ((await countParts(c.env.DB, appId)) + parts.length > PART_LIMITS.all) return fail(c, 409, 'too_many', `A checkout can have ${PART_LIMITS.all} questions and rules in all.`);
  await c.env.DB.batch([...replaceParts(c.env.DB, appId, parts), ...record(c, `checkout: ${parts.length ? parts.map((p) => p.ext).join(', ') : 'all of its questions and rules removed'}`)]);
  c.set('apiLogged', true);
  return c.json(await checkoutJson(c));
});

// Everything else under the API is nothing: after the sign-in, so an unknown address tells a stranger no more than a known one.
api.all('*', (c) => fail(c, 404, 'not_found', `No such endpoint. See docs/api.md; the API starts at ${API_BASE}.`));

export default api;

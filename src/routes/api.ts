// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { entryPath } from '../core/contentTypes';
import { shopLanguages, withLang } from '../i18n/index';
import { planTender } from '../core/ledger';
import { creditBalance, creditOn } from '../lib/credit';
import { redeemableGiftCard } from '../lib/giftcards';
import { clientIp as requestIp } from '../core/turnstile';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Address, AppEnv } from '../types';
import { flash, ipKey, recordFailure, tooManyAttempts } from '../lib/auth';
import { handleBtcpayWebhook } from '../lib/btcpayWebhook';
import { subscribe } from '../lib/newsletter';
import { eidx, openAddress, piiKeyId } from '../lib/pii';
import { localDevOrderIpLimit, skipTurnstile } from '../lib/devmode';
import { checkoutOpen } from '../lib/autoInvoice';
import { cleanLines, completeCheckout, isCheckoutToken, saveCheckout } from '../lib/checkouts';
import { clientIp, isEmail, now, str } from '../lib/util';
import { INDEX_CHECK, PHONE_POLICY, type PhonePolicy } from '../core/store';
import { depositCents, depositPcts } from '../core/deposits';
import { owedBy, termsItems, termsOffer } from '../core/terms';
import { fitsRule, MAX_ORDER_QTY, quantityError, quantityRule } from '../core/quantityRules';
import { cleanPicks, MAX_CART_BYTES, mergeLines, resolveLine, type Picks } from '../core/addons';
import { belowMinimum, NO_PLANS, parseCodes, pickDiscounts, claimIpSlot, placeOrder, subscriptionSavings } from '../core/placeOrder';
import { chosenPrice, getProducts, splitKey, STOCK_KEY_RE } from '../core/catalog';
import { parseTipChoice, priceTip, tipSettings } from '../core/pwyw';
import { capDiscounts } from '../core/discounts';
import { readOrderSummary } from '../core/orderSummary';
import { asksPostalCode, defaultRate, quoteShipping, zonePhonePolicy, type QuoteRate, freeShippingValue } from '../core/shipping';
import { allDigital } from '../core/digital';
import { quoteTax } from '../lib/taxQuote';
import { cleanHit, recordHit } from '../core/analytics';
import { shippingZones } from '../lib/shipping';
import { withLocalRates } from '../lib/localDelivery';
import { withLiveRates } from '../lib/parcels/rates';
import { storeSearch } from './shop';
import { addressesOf } from '../lib/companies';
import { currentCatalog } from '../core/catalogView';
import { readShopStock } from '../core/stock';
import { getBtcRate } from '../lib/btcRate';
import { shopData } from '../views/shop';
import { MAX_QUERY, queryTerms } from '../core/search';
import { countryCode } from '../core/countries';
import { dutyOf, dutyTermsFor } from '../core/duties';
import { currentMarket, forLines, inMoney, type MarketView, pairsOf, parseSeenMarket, partShown, sameMarket, sumsShown, withMarket } from '../core/market.ts';
import { choice, choose, EVERYWHERE, viewOf } from '../lib/markets';
import { CURRENCY, productImageUrl } from '../core/catalog';

const api = new Hono<AppEnv>();

/** True when `url` is on this exact origin (a prefix match would also accept https://shop.example.com.evil.example). */
const sameOriginUrl = (url: string, origin: string) => { try { return new URL(url).origin === origin; } catch { return false; } };

// Unauthenticated per-IP budgets for endpoints that do D1 work per request:
// the analytics beacon writes rows, store search loads the catalog (and the
// BTC rate), and a code-less discount preview reads products and discounts.
// Without a budget, a script could spend the day's D1 rows — and checkout
// goes down with them — at line rate. Each accepted call claims one keyed
// throttle row (a keyed hash, never the IP; pruned after a day), the same
// claim as the per-IP order limit. The code-guessing throttle on previews
// (lib/routes: "discount" scope) is separate and stricter.
const BEACON_PER_MIN = 60;
const SEARCH_PER_MIN = 60;
const PREVIEW_PER_MIN = 60;
const CART_LINES_PER_MIN = 60;
/** Questions to a parcel carrier that aren't answered from the kept prices (lib/parcels/rates.ts). */
const CARRIER_ASKS_PER_10_MIN = 30;

/**
 * For the storefront checkout: who is signed in and their default shipping
 * details, so OrderForm can prefill. Same-origin only (cookie, no CORS).
 */
api.get('/me', async (c) => {
  c.header('cache-control', 'no-store');
  const cu = c.var.customer;
  if (!cu) return c.json({ signedIn: false });
  const a = await openAddress(await c.env.DB.prepare('SELECT * FROM cms_addresses WHERE customer_id = ? ORDER BY is_default DESC, created_at LIMIT 1')
    .bind(cu.id).first<Address>());
  return c.json({
    signedIn: true,
    email: cu.email,
    name: `${cu.first_name} ${cu.last_name}`.trim(),
    address: a ? { name: a.name, phone: a.phone, country: a.country, city: a.city, address: a.address, postalCode: a.postal_code } : null,
    // The addresses of the company they buy for (lib/companies.ts), the default first.
    companyAddresses: c.var.company ? (await addressesOf(c.env.DB, c.var.company.company.id)).map((x) => ({ label: x.label, name: x.name, phone: x.phone, country: x.country, city: x.city, address: x.address, postalCode: x.postal_code })) : [],
  });
});

/**
 * Checkout: the storefront POSTs the cart and buyer details here (JSON,
 * same origin). Prices come from store.config.ts, never the client; buyer
 * data is sealed before it touches the database. See core/placeOrder.ts.
 */
api.post('/orders', async (c) => {
  // No BTCPay connection yet (a new shop, or a saved one that can't be opened): no order is reserved, so no stock is held
  // for an invoice that can't be made. The checkout page says the same before the buyer fills it in.
  // With the invoice step off (staff approve by hand), no connection is needed to take the order request.
  if (!checkoutOpen(c.env)) return c.json({ error: 'payments_not_connected' }, 503);
  await shippingZones(c.env.DB, c.var.settings);
  const res = await placeOrder({
    request: c.req.raw,
    env: c.env,
    ctx: c.executionCtx,
    // Same rule as account forms (lib/auth.ts): no Turnstile secret is only allowed
    // on a local-dev request. A public host never skips, even when DEV=1.
    skipTurnstile: skipTurnstile(c.env, c.req.url, c.req.header('host')),
    // Tests only: wrangler.test.toml raises the per-IP cap (one IP places every test order).
    ipLimitPerHour: localDevOrderIpLimit(c.env, c.req.url, c.req.header('host')),
    customer: c.var.customer ? { id: c.var.customer.id, verified: !!c.var.customer.email_verified_at } : null,
    company: c.var.company?.company ?? null,
    markets: c.var.markets ?? null,
  });
  // The checkout this browser saved (Abandoned checkouts) is now an order.
  const token = c.req.header('x-bp-checkout');
  if (res.status === 201 && isCheckoutToken(token)) {
    const orderId = await res.clone().json().then((b: any) => (typeof b?.orderId === 'string' ? b.orderId : '')).catch(() => '');
    if (orderId) await completeCheckout(c.env.DB, token, orderId, now()).catch(() => console.warn('checkout completion failed'));
  }
  return res;
});

/**
 * Abandoned checkouts (lib/checkouts.ts): the checkout page sends the cart and
 * the email once the email is valid, and again when the cart or details
 * change. Always 204, so the page learns nothing from it.
 */
api.post('/checkouts', async (c) => {
  if (!c.var.settings.abandoned_checkouts) return c.body(null, 204);
  if (!(c.req.header('content-type') || '').includes('application/json') || Number(c.req.header('content-length')) > MAX_CART_BYTES) return c.body(null, 204);
  if ((await claimIpSlot(c.env.DB, `ck:${clientIp(c)}`, 120, Date.now())) == null) return c.body(null, 204);
  const b: any = await c.req.json().catch(() => null);
  if (!b || !isCheckoutToken(b.token)) return c.body(null, 204);
  await saveCheckout(c.env, {
    token: b.token, email: str(b.email, 254), name: str(b.name, 200), country: str(b.country, 80),
    lines: cleanLines(b.lines), discountCode: str(b.discountCode, 220), customerId: c.var.customer?.id ?? null, at: now(),
  }).catch((e) => console.warn('checkout save failed', e instanceof Error ? e.name : 'Error'));
  return c.body(null, 204);
});

/**
 * Analytics beacon (core/analytics.ts): no cookies, no IP stored. Always 204,
 * so it tells a caller nothing; anything malformed or cross-site is dropped.
 */
api.post('/v', async (c) => {
  const origin = c.req.header('origin');
  const host = new URL(c.req.url).host;
  let sameSite = false;
  try { sameSite = !!origin && new URL(origin).host === host; } catch { /* malformed */ }
  if (!sameSite) return c.body(null, 204);
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'beacon'), BEACON_PER_MIN, Date.now(), 60_000))) return c.body(null, 204);
  // Refuse oversized bodies before buffering them.
  if (Number(c.req.header('content-length')) > 2000) return c.body(null, 204);
  const text = await c.req.text().catch(() => '');
  if (text.length > 2000) return c.body(null, 204);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return c.body(null, 204); }
  const hit = cleanHit(body, new URL(c.req.url).hostname);
  if (hit) {
    const cf = (c.req.raw as { cf?: { country?: string } }).cf;
    await recordHit(c.env.DB, hit, { ip: clientIp(c), ua: (c.req.header('user-agent') ?? '').slice(0, 400), country: cf?.country ?? null, now: Date.now() })
      .catch((e) => console.warn('analytics', e instanceof Error ? e.message : e));
  }
  return c.body(null, 204, { 'cache-control': 'no-store' });
});

/** Public order summary for the thank-you page: needs the one-time receipt token (?t=), shows no buyer data. */
/**
 * Cart and checkout: what the lines would cost after discounts (automatic
 * ones, plus the codes given: `codes`, or a single `code`). Each wrong code
 * counts against the visitor's IP, like a failed sign-in, so codes can't be
 * guessed in bulk.
 */
api.post('/discounts/preview', async (c) => {
  c.header('cache-control', 'no-store');
  if (Number(c.req.header('content-length')) > MAX_CART_BYTES) return c.json({ error: 'invalid' }, 400);
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'preview'), PREVIEW_PER_MIN, Date.now(), 60_000))) {
    return c.json({ error: 'rate_limited', codeError: 'Too many tries. Wait a few minutes.' }, 429);
  }
  let body: any;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid' }, 400); }
  // The delivery country decides the prices, as at checkout. A page that shows others loads the right ones first.
  // One typed by hand that is no country gets the prices for everywhere else, there and here.
  const typed = typeof body?.country === 'string' && !!body.country.trim();
  const market = c.var.markets ? (typed ? await viewOf(c.env.DB, choose(c.var.markets, countryCode(body.country))) : currentMarket()) : null;
  const seen = parseSeenMarket(body?.market);
  if (seen === 'bad') return c.json({ error: 'invalid' }, 400);
  if (seen !== undefined && !sameMarket(seen, market)) return c.json({ marketChanged: true });
  return withMarket(market, () => inMoney(market, () => previewCart(c, body, market)));
});
async function previewCart(c: Context<AppEnv>, body: any, market: MarketView | null): Promise<Response> {
  type Sent = { slug: string; quantity: number; plan?: number; amount?: number; picks: Picks };
  const sent: Sent[] = Array.isArray(body?.lines) ? body.lines.slice(0, 20).flatMap((l: any) => {
    if (!(typeof l?.slug === 'string' && STOCK_KEY_RE.test(l.slug) && Number.isInteger(l?.qty) && l.qty > 0 && l.qty <= MAX_ORDER_QTY)) return [];
    const out: Sent = { slug: l.slug, quantity: l.qty, picks: cleanPicks(l.addons) ?? {} };
    if (Number.isInteger(l?.plan) && l.plan > 0) out.plan = l.plan;
    // Pay what you want: the amount is checked against the product below, exactly as at checkout.
    if (l?.amount != null) out.amount = Number.isSafeInteger(l.amount) ? l.amount : -1;
    return [out];
  }) : [];
  // The same item with other add-ons is its own line in the cart and one line of an order, as at checkout.
  const merged = mergeLines(sent, () => true);
  const lines = 'clash' in merged ? [] : merged;
  const tipChoice = parseTipChoice(body?.tip);
  const codes = parseCodes(body?.codes, body?.code);
  if (!codes) return c.json({ error: 'invalid', codeError: 'This code isn’t valid.' }, 400);
  // One try is claimed per code before it is looked up, and given back unless the code turns out not to exist.
  const tries = new Map<string, number>();
  const ipKeyD = codes.length ? await ipKey(c, 'discount') : '';
  if (codes.length) {
    for (const code of codes) {
      const slot = await claimIpSlot(c.env.DB, ipKeyD, 20, now(), 15 * 60_000);
      if (slot === null) {
        for (const id of tries.values()) await c.env.DB.prepare('DELETE FROM cms_login_attempts WHERE rowid = ?1 AND key = ?2').bind(id, ipKeyD).run();
        return c.json({ error: 'rate_limited', codeError: 'Too many tries. Wait a few minutes.' }, 429);
      }
      tries.set(code, slot);
    }
  }
  const products = [...(await getProducts(c.env.DB, lines.map((l: { slug: string }) => l.slug))).values()].filter((p) => p.status === 'active');
  const kindOf = (key: string) => products.find((p) => p.slug === splitKey(key).slug);
  // A pay-what-you-want line with no amount, or one outside the product's terms, is left out of the totals and named.
  const lineErrors = lines.flatMap((l) => {
    const p = kindOf(l.slug);
    if (!p) return [];
    const extras = resolveLine(p, l.quantity, l.addons);
    if (!extras.ok) return [{ slug: l.slug, addon: extras.addon, message: extras.error }];
    // Checkout refuses it too (core/placeOrder.ts); shop.js words it from the rule, in the buyer's language.
    if (l.plan != null && currentCatalog()) return [{ slug: l.slug, message: NO_PLANS }];
    const rule = quantityRule(p);
    if (!fitsRule(rule, l.quantity)) return [{ slug: l.slug, rule, message: quantityError(rule, l.quantity) }];
    if (!p.pwyw && l.amount === undefined) return [];
    if (p.pwyw && l.amount === undefined) return [{ slug: l.slug, message: 'Enter the amount you want to pay.' }];
    const priced = chosenPrice(p, l.slug, l.amount);
    return priced.ok ? [] : [{ slug: l.slug, message: priced.error }];
  });
  const weightG = lines.reduce((n: number, l: { slug: string; quantity: number }) => { const p = kindOf(l.slug); return n + l.quantity * (p?.kind === 'digital' ? 0 : p?.weightG ?? p?.bundle?.weightG ?? 0); }, 0);
  // Every line digital: the checkout asks for no address and quotes no shipping (core/placeOrder.ts).
  const digitalOnly = allDigital(lines.map((l: { slug: string }) => kindOf(l.slug)?.kind));
  // "Subscribe and save" stacks after codes and automatic discounts, as at checkout.
  const subs = await subscriptionSavings(c.env.DB, new Map(products.map((p) => [p.slug, p])), lines);
  // Shipping options, when the checkout knows the country.
  const country = typeof body?.country === 'string' ? body.country.slice(0, 80) : '';
  const want = Number.isInteger(body?.shippingRate) ? body.shippingRate : null;
  const postalCode = typeof body?.postalCode === 'string' ? body.postalCode.slice(0, 20) : '';
  const zones = country.trim() && !digitalOnly ? await withLiveRates({
    db: c.env.DB, env: c.env, zones: await withLocalRates(c.env.DB, await shippingZones(c.env.DB, c.var.settings), { country, postalCode }), settings: c.var.settings.carrier_settings, country,
    city: typeof body?.city === 'string' ? body.city.slice(0, 80) : '', postalCode, products, lines,
    mayAsk: async () => (await claimIpSlot(c.env.DB, await ipKey(c, 'carrier'), CARRIER_ASKS_PER_10_MIN, Date.now(), 10 * 60_000)) !== null,
  }) : null;
  const picked = await pickDiscounts(c.env.DB, products, lines, codes, null, (goodsCents) =>
    digitalOnly ? 0 : zones ? freeShippingValue(zones, country, goodsCents - subs.cents, weightG, want, lines.some((l) => l.plan != null)) : null,
    // Segment prices only for a signed-in customer with a verified email, as at checkout (core/placeOrder.ts).
    c.var.customer?.email_verified_at ? c.var.customer.id : null);
  const invalid = new Set(picked.codeErrors.filter((e) => e.message === 'This code isn’t valid.').map((e) => e.code));
  for (const [code, id] of tries) if (!invalid.has(code)) await c.env.DB.prepare('DELETE FROM cms_login_attempts WHERE rowid = ?1 AND key = ?2').bind(id, ipKeyD).run();
  const r = { ...picked, discountCents: Math.min(picked.goodsCents, picked.breakCents + picked.discountCents + subs.cents) };
  // Tip on the goods after discounts, priced as checkout prices it.
  const tips = tipSettings(c.var.settings);
  const tipped = tipChoice === 'invalid' ? { ok: false as const, error: 'That tip is not offered.' } : priceTip(tips, r.subtotalCents - r.discountCents, tipChoice);
  const tipCents = tipped.ok ? tipped.cents : 0;
  const amounts = r.applied.filter((a) => !a.freeShipping);
  // One row per discount taken off the goods; the subscription saving is its own row. Together never above discountCents.
  const rows = capDiscounts([
    ...picked.breaks.map((b) => ({ id: null, title: b.title, code: null, amountCents: b.amountCents, freeShipping: false })),
    ...(subs.cents > 0 ? [{ id: null, title: '', code: null, amountCents: subs.cents, freeShipping: false }] : []),
    ...amounts.map((a) => ({ id: a.discount.id, title: a.discount.title, code: a.discount.code, amountCents: a.amountCents, freeShipping: false })),
  ], r.discountCents);
  const minOrderCents = belowMinimum(picked.goodsCents);
  // Codes the cart keeps: those applied, and a free-shipping code waiting for the shipping price.
  const kept = codes.filter((code) => r.waiting.includes(code) || r.applied.some((a) => a.discount.code === code));
  const codeError = r.codeErrors[0]?.message ?? null;
  // Each rate says how it delivers (kind) and, for a pickup, its public area. Never the pickup address:
  // quoteShipping cannot return it (core/shipping.ts), so no checkout response can carry it.
  // `phone` is the phone rule in this country's zone (the store-wide setting, made less strict by the zone).
  let shipping: { rates: QuoteRate[]; selected: number | null; error: string | null; phone: PhonePolicy; /** What is offered depends on the postal code, so the page sends it. */ asksPostal?: true } | null = null;
  if (country.trim() && !digitalOnly) {
    let q = quoteShipping(zones!, country, r.subtotalCents - r.discountCents, r.freeShipping, weightG);
    // A subscription ships to the address each renewal: pickup and locker rates are not offered with one (core/placeOrder.ts refuses them too).
    if (q.ok && lines.some((l: { plan?: number }) => l.plan != null)) {
      const rates = q.rates.filter((x) => x.kind === 'ship' && !x.local);
      q = rates.length || !q.rates.length ? { ...q, rates } : { ok: false, code: q.code, error: 'Subscriptions are delivered to an address, and no delivery option fits this order. Email us and we’ll quote it.' };
    }
    shipping = q.ok
      ? { rates: q.rates, selected: q.rates.find((x) => x.id === want)?.id ?? defaultRate(q.rates)?.id ?? q.rates[0]?.id ?? null, error: null, phone: zonePhonePolicy(PHONE_POLICY, q.zone?.phone) }
      : { rates: [], selected: null, error: q.error, phone: zonePhonePolicy(PHONE_POLICY, q.zone?.phone) };
    if (asksPostalCode(q.zone)) shipping.asksPostal = true;
  }
  // VAT of the buyer's country, under the shop's mode. Inclusive prices
  // contain it (grand total unchanged); exclusive prices have it added on top. A confirmed business in another EU
  // country pays neither (lib/taxQuote.ts).
  const quoted = await quoteTax(c.env.DB, eidx, c.var.settings, {
    country, ip: requestIp(c.req.raw), vatId: c.var.company ? c.var.company.company.vatId : body?.business?.vatId, lineCents: r.lineCents, lineSlugs: r.lineSlugs, lineBreaks: r.lineBreaks, lineExtras: r.lineExtras, discountCents: r.discountCents,
    rates: shipping?.rates ?? [], selected: shipping?.selected ?? null,
  });
  if (shipping) shipping = { ...shipping, rates: quoted.rates };
  const shippingCents = quoted.shippingCents;
  // Import duties and taxes of the delivery country, unless the buyer collects the order.
  const dutyTerms = country.trim() && shipping?.rates.find((x) => x.id === shipping!.selected)?.kind !== 'pickup' ? await dutyTermsFor(c.env.DB, country, lines.map((l) => l.slug)) : null;
  const duty = dutyOf(dutyTerms, quoted.nets);
  const goodsTotalCents = r.subtotalCents - r.discountCents - quoted.reliefCents + tipCents + duty.cents;
  const grandTotalCents = goodsTotalCents + (shippingCents ?? 0) + quoted.addedCents;
  // What a gift card, then store credit, would pay of that. Checkout works it all out again. An order that
  // buys a gift card takes no balance (core/placeOrder.ts).
  const buysGiftCard = lines.some((l: { slug: string }) => kindOf(l.slug)?.giftCard);
  const balances: { account: string; cents: number }[] = [];
  let giftError: 'invalid' | 'rate' | null = null;
  if (!buysGiftCard && typeof body?.giftCard === 'string' && body.giftCard.trim()) {
    const card = await redeemableGiftCard(c.env.DB, c.env.PII_INDEX_KEY, requestIp(c.req.raw), body.giftCard);
    if (card.ok) balances.push({ account: card.account, cents: card.balanceCents });
    else giftError = card.reason;
  }
  if (!buysGiftCard && body?.useCredit === true && creditOn(c.var.settings) && c.var.customer?.email_verified_at) {
    balances.push({ account: 'credit', cents: await creditBalance(c.env.DB, c.var.customer.id) });
  }
  // A pre-order may be paid in two: what is due now, and what later. A balance pays towards what is due now.
  const pcts = depositPcts(products, lines), deposit = pcts && !lineErrors.length ? depositCents(quoted.linePaid, pcts) : null;
  const parts = planTender(balances, deposit !== null && body?.payDeposit === true ? deposit : grandTotalCents);
  const giftCents = parts.find((p) => p.account !== 'credit')?.cents ?? 0;
  const creditCents = parts.find((p) => p.account === 'credit')?.cents ?? 0;
  const reads = market && forLines(market, r.basket);
  if (reads) {
    sumsShown(reads, { lines: r.basket, discountCents: r.discountCents, reliefCents: quoted.reliefCents, tipCents, dutyCents: duty.cents, shippingCents: shippingCents ?? 0, addedCents: quoted.addedCents });
    if (deposit !== null) partShown(reads, grandTotalCents, deposit);
    partShown(reads, deposit !== null && body?.payDeposit === true ? deposit : grandTotalCents, giftCents + creditCents);
  }
  // A company with payment terms: may this order be paid later? Checked again when it is placed.
  const co = c.var.company?.company;
  const terms = co && co.termsDays !== null ? termsOffer(co, await owedBy(c.env.DB, co.id), grandTotalCents, !lineErrors.length && termsItems(products, lines)) : null;
  return c.json({
    shipping, shippingCents, digitalOnly, ...(terms ? { terms } : {}),
    ...(buysGiftCard && (body?.useCredit === true || (typeof body?.giftCard === 'string' && body.giftCard.trim())) ? { balanceError: true } : {}),
    grandTotalCents, ...(reads ? { shown: pairsOf(reads) } : {}),
    ...(giftCents + creditCents > 0 ? { giftCents, creditCents, dueCents: (deposit !== null && body?.payDeposit === true ? deposit : grandTotalCents) - giftCents - creditCents } : {}),
    ...(deposit !== null ? { deposit: { nowCents: deposit, laterCents: grandTotalCents - deposit } } : {}),
    ...(giftError ? { giftError } : {}),
    subtotalCents: r.subtotalCents, discountCents: r.discountCents, totalCents: goodsTotalCents,
    ...(minOrderCents ? { minOrderCents } : {}),
    ...(dutyTerms ? { duty: { mode: dutyTerms.mode, cents: duty.cents } } : {}),
    tipCents, tipError: tipped.ok ? null : tipped.error, lineErrors,
    tax: quoted.tax, ...(quoted.business ? { business: quoted.business } : {}),
    subscriptionCents: subs.cents, subscriptionError: subs.bad ? 'A subscription option in your cart isn’t available any more.' : null,
    title: amounts.map((a) => a.discount.title).join(', ') || null, freeShipping: r.freeShipping,
    shippingTitle: r.applied.find((a) => a.freeShipping)?.discount.title ?? null,
    // The subscription saving is the only row with no title of its own.
    discounts: rows.map((x) => ({ title: x.title || null, subscription: x.id === null && !x.title, amountCents: x.amountCents })),
    codes: kept, codeErrors: r.codeErrors,
    // The single-code form of the same answer.
    code: codes.length === 1 && !codeError ? codes[0] : null, codeError,
  });
}

/**
 * The cart drawer shows on any page, but a page only knows its own products.
 * This returns the public price, name, image and stock of the active products
 * behind the given cart keys (`slug` or `slug:variant`), in the same shape as
 * the page's own #shop-data. Only what a visitor can already see; drafts and
 * archived products are left out.
 */
/** The shop's own text in the language of the page that asks (`?lang=`), when that language is on; as stored otherwise. */
const inAskedLang = <T>(c: Context<AppEnv>, fn: () => Promise<T>): Promise<T> => {
  const lang = shopLanguages(c.var.settings).others.find((l) => l === c.req.query('lang'));
  return lang ? withLang(lang, fn, lang, !c.var.settings.machine_translation_approval) : fn();
};

api.get('/cart-lines', async (c) => {
  c.header('cache-control', 'no-store');
  const keys = [...new Set((c.req.query('keys') ?? '').split(',').filter((k) => STOCK_KEY_RE.test(k)))].slice(0, 20);
  if (!keys.length) return c.json(shopData([], {}, null));
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'cartlines'), CART_LINES_PER_MIN, Date.now(), 60_000))) return c.json({ error: 'rate_limited' }, 429);
  // The market a page shows: by its id, or by the delivery country just picked at checkout.
  const country = c.req.query('country')?.trim() ? countryCode(c.req.query('country')) ?? EVERYWHERE : null, id = Number(c.req.query('market') ?? NaN), all = c.var.markets?.all ?? [];
  const market = !c.var.markets ? null : country ? await viewOf(c.env.DB, choose(c.var.markets, country))
    : c.req.query('market') === '0' ? null : all.some((m) => m.id === id) ? await viewOf(c.env.DB, choice(c.var.markets, all.find((m) => m.id === id)!)) : currentMarket();
  return withMarket(market, () => cartLinesFor(c, keys));
});
async function cartLinesFor(c: Context<AppEnv>, keys: string[]): Promise<Response> {
  const products = [...(await inAskedLang(c, () => getProducts(c.env.DB, keys))).values()].filter((p) => p.status === 'active');
  const [stock, rate] = await Promise.all([
    readShopStock(c.env.DB, products),
    getBtcRate((p) => { try { c.executionCtx.waitUntil(p); } catch { /* no ctx in tests */ } }),
  ]);
  return c.json(shopData(products, stock.bySlug, rate, stock.backorder));
}

/**
 * Store search as JSON, for a storefront hosted elsewhere (or a search-as-you-
 * type box). Same rules as /search: only what visitors can already see.
 */
api.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').slice(0, MAX_QUERY);
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit')) || 20));
  if (!queryTerms(q).length) return c.json({ q, products: [], collections: [], pages: [], articles: [], entries: [] });
  if (!(await claimIpSlot(c.env.DB, await ipKey(c, 'search'), SEARCH_PER_MIN, Date.now(), 60_000))) return c.json({ error: 'rate_limited' }, 429);
  const { d, r } = await storeSearch(c, q);
  return c.json({
    q,
    products: r.products.slice(0, limit).map((p) => ({
      slug: p.slug, name: p.name, url: `/shop/${p.slug}`, image: p.image ? productImageUrl(p.image) : null,
      minPriceCents: p.minPriceCents, maxPriceCents: p.maxPriceCents, currency: CURRENCY,
      available: (d.stock[p.slug] ?? 1) > 0 || !!d.backorder[p.slug],
    })),
    collections: r.collections.slice(0, limit).map((x) => ({ handle: x.handle, title: x.title, url: `/collections/${x.handle}` })),
    pages: r.pages.slice(0, limit).map((x) => ({ handle: x.handle, title: x.title, url: `/pages/${x.handle}` })),
    articles: r.articles.slice(0, limit).map((x) => ({ blog: x.blog, handle: x.handle, title: x.title, url: `/blogs/${x.blog}/${x.handle}`, publishedAt: x.publishedAt })),
    entries: r.entries.slice(0, limit).map((x) => ({ type: x.type, typeName: x.of.name, handle: x.handle, title: x.title, url: entryPath(x.type, x.handle) })),
  }, 200, { 'cache-control': 'no-store' });
});

api.get('/orders/:id/summary', (c) => inAskedLang(c, () => readOrderSummary(c.env.DB, c.req.param('id'), c.req.query('t') ?? '')));

/** Key fingerprints: lets you confirm every sealing service uses the same keys. No key material. */
api.get('/pii-check', async (c) => {
  c.header('cache-control', 'no-store');
  return c.json({ seal: piiKeyId(), index: (await eidx(INDEX_CHECK)).slice(0, 12) });
});

/** Newsletter signup (form post from the account footer, or JSON from the storefront). Double opt-in. */
api.post('/newsletter', async (c) => {
  const isJson = (c.req.header('content-type') || '').includes('application/json');
  const body: any = isJson ? await c.req.json().catch(() => ({})) : await c.req.parseBody();
  const email = str(body.email, 254).toLowerCase();
  const cu = c.var.customer;
  // Per-IP and per-address throttle (shared login-attempt table, "nl" scope).
  if (isEmail(email) && (await tooManyAttempts(c, 'nl', email))) {
    if (isJson) return c.json({ error: 'rate_limited' }, 429);
    flash(c, 'err', 'Too many attempts — try again in 15 minutes.');
    return c.redirect('/account', 303);
  }
  if (isEmail(email)) await recordFailure(c, 'nl', email);
  const ok = isEmail(email);
  // An email signup section can tag its sign-ups (theme setting "Tag sign-ups as"), e.g. a waitlist.
  const tag = typeof body.tag === 'string' && /^[a-z0-9-]{1,24}$/.test(body.tag) ? body.tag : '';
  const r = ok ? await subscribe(c.env, c.var.settings, email, tag ? `form:${tag}` : 'form', !!(cu?.email_verified_at && cu.email.toLowerCase() === email)) : null;
  if (isJson) return ok ? c.json({ ok: true, status: r }) : c.json({ error: 'invalid_email' }, 400);
  flash(c, ok ? 'ok' : 'err', !ok ? 'Please enter a valid email.' : r === 'pending' ? 'Almost done — check your inbox to confirm.' : 'You’re subscribed.');
  const ref = c.req.header('referer');
  return c.redirect(ref && sameOriginUrl(ref, new URL(c.req.url).origin) ? ref : '/account', 303);
});

/**
 * BTCPay webhook. The body only says WHICH invoice changed; the state always
 * comes from a fresh GET to BTCPay, so forged/replayed deliveries can't mark
 * anything paid.
 */
export const btcpayWebhook = async (c: Context<AppEnv>) => {
  const raw = await c.req.arrayBuffer();
  return handleBtcpayWebhook({ env: c.env, settings: c.var.settings, raw, signature: c.req.header('btcpay-sig') });
};

export default api;

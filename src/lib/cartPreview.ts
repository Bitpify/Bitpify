// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * What a cart comes to: discounts, shipping, VAT, duties, tips, balances and deposits, worked out as checkout does
 * (core/placeOrder.ts). The shop's own cart and checkout ask it (routes/api.ts), and so does the Storefront API.
 */
import { leftOf, NOTHING_LEFT, outcomeOf, partKey, plainLabel, wayOf, withWay } from '../core/checkoutParts';
import { asksPostal, factsOf, liveParts, partWords } from './checkoutParts';
import { planTender } from '../core/ledger';
import { creditBalance, creditOn } from './credit';
import { redeemableGiftCard } from './giftcards';
import { clientIp as requestIp } from '../core/turnstile';
import type { Context } from 'hono';
import type { AppEnv } from '../types';
import { ipKey } from './auth';
import { eidx } from './pii';
import { now } from './util';
import { PHONE_POLICY, type PhonePolicy } from '../core/store';
import { depositCents, depositPcts } from '../core/deposits';
import { owedBy, termsItems, termsOffer } from '../core/terms';
import { fitsRule, MAX_ORDER_QTY, quantityError, quantityRule } from '../core/quantityRules';
import { cleanPicks, mergeLines, resolveLine, type Picks } from '../core/addons';
import { belowMinimum, NO_PLANS, parseCodes, pickDiscounts, claimIpSlot, subscriptionSavings } from '../core/placeOrder';
import { chosenPrice, getProducts, splitKey, STOCK_KEY_RE } from '../core/catalog';
import { parseTipChoice, priceTip, tipSettings } from '../core/pwyw';
import { capDiscounts } from '../core/discounts';
import { asksPostalCode, defaultRate, quoteShipping, zonePhonePolicy, type QuoteRate, freeShippingValue } from '../core/shipping';
import { allDigital } from '../core/digital';
import { quoteTax } from './taxQuote';
import { shippingZones } from './shipping';
import { withLocalRates } from './localDelivery';
import { withLiveRates } from './parcels/rates';
import { currentCatalog } from '../core/catalogView';
import { dutyOf, dutyTermsFor } from '../core/duties';
import { forLines, type MarketView, pairsOf, partShown, sumsShown } from '../core/market.ts';

/** Questions to a parcel carrier that aren't answered from the kept prices (lib/parcels/rates.ts). */
const CARRIER_ASKS_PER_10_MIN = 30;

export async function previewCart(c: Context<AppEnv>, body: any, market: MarketView | null): Promise<Response> {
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
  // What the shop adds to its checkout (core/checkoutParts.ts): delivery options it hides, why this order can't be sent, and the blocks it sees.
  const extra = await liveParts(c.env.DB), added = { blocks: [] as string[], stops: [] as string[], asks: [] as string[] };
  if (extra.length) {
    const facts = await factsOf(c.env.DB, extra, {
      country, postal: digitalOnly ? null : postalCode, goodsCents: r.subtotalCents - r.discountCents, company: !!c.var.company, account: !!c.var.customer?.email_verified_at, lines, products,
    });
    if (shipping?.rates.length) {
      const rates = leftOf(extra, facts, shipping.rates);
      shipping = rates.length ? { ...shipping, rates, selected: rates.find((x) => x.id === shipping!.selected)?.id ?? defaultRate(rates)?.id ?? rates[0]!.id } : { ...shipping, rates, selected: null, error: NOTHING_LEFT };
    }
    if (shipping && asksPostal(extra)) shipping.asksPostal = true;
    const rate = shipping?.rates.find((x) => x.id === shipping!.selected), way = digitalOnly ? 'digital' : rate ? wayOf(rate) : shipping && !shipping.error ? 'ship' : null;
    const seen = outcomeOf(extra, withWay(facts, way)), say = await partWords(c.env.DB, extra, { lang: body?.lang, settings: c.var.settings });
    added.blocks = seen.blocks.map(partKey);
    added.stops = seen.stops.map(say);
    added.asks = seen.blocks.filter((p) => p.content.required).map((p) => plainLabel(say(p.content.label ?? '')));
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
    shipping, shippingCents, digitalOnly, ...added, ...(terms ? { terms } : {}),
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
    discounts: rows.map((x) => ({ title: x.title || null, subscription: x.id === null && !x.title, ...(x.code ? { code: x.code } : {}), amountCents: x.amountCents })),
    codes: kept, codeErrors: r.codeErrors,
    // The single-code form of the same answer.
    code: codes.length === 1 && !codeError ? codes[0] : null, codeError,
  });
}

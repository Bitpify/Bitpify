// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { leftOf, NOTHING_LEFT, outcomeOf, readAnswers, wayOf, withWay, type Answer } from "./checkoutParts.ts";
import { factsOf, liveParts, partWords } from "../lib/checkoutParts.ts";
import { parseTime, sameTime, type DeliveryTime } from './localDelivery.ts';
import { withLocalRates } from '../lib/localDelivery';
import { formatMoney, chosenPrice, getProducts, resolveKey, splitKey, STOCK_KEY_RE, type Product } from "./catalog.ts";
import { depositPcts } from "./deposits.ts";
import { cleanPo, termsItems, type CompanyTerms } from "./terms.ts";
import { currentCatalog } from "./catalogView.ts";
import { fitsRule, MAX_ORDER_QTY, MAX_PLAN_QTY, quantityError, quantityRule } from "./quantityRules.ts";
import { cleanPicks, MAX_CART_BYTES, mergeLines, resolveLine, type LineAddons, type Picks } from "./addons.ts";
import { parseTipChoice, priceTip, tipSettings, type TipChoice } from "./pwyw.ts";
import { applyPriceRules, customerSegments, loadPriceRules, type Break } from "./priceRules.ts";
import { cartLines, chooseDiscounts, CODE_RE, loadLiveDiscounts, loadUsage, MAX_CODES, normalizeCode, type Applied, type CodeError } from "./discounts.ts";
import { defaultRate, freeShippingValue, loadZones, newPickupCode, quoteShipping, zonePhonePolicy, type QuoteRate } from "./shipping.ts";
import { taxMode } from "./vat.ts";
import { netShipping, orderTax, taxTermsFor, vatOnTop } from "./orderTax.ts";
import { decideVat, VIES_PER_IP_HOUR, viesKey } from "../lib/vies.ts";
import { isEuCountry, parseBuyerVat } from "./euVat.ts";
import { countryCode } from "./countries.ts";
import { dutyOf, dutyTermsFor, netsOf } from "./duties.ts";
import { loadSettings } from "../lib/settings.ts";
import { LIMITS } from "./orderLimits.ts";
import { PHONE_POLICY } from "./store.ts";
import { loadIndexer, loadSealer } from "./seal.ts";
import { type Basket, currentMarket, inMoney, parseSeenMarket, sameMarket, type SeenMarket, withMarket } from "./market.ts";
import { choose, type LiveMarkets, viewOf } from "../lib/markets.ts";
import { isSameOrigin, json } from "./http.ts";
import { issueCheckoutInvoice } from "../lib/autoInvoice.ts";
import { sendReceivedEmail } from "../lib/orderEmails.ts";
import { getOrder, orderLink } from "../lib/orders.ts";
import { acceptOnTerms } from "../lib/terms.ts";
import { creditOn } from "../lib/credit.ts";
import { giftCardsOn, redeemableGiftCard } from "../lib/giftcards.ts";
import { withLiveRates } from "../lib/parcels/rates.ts";
import { creditAccount } from "./ledger.ts";
import { autoInvoiceEnabled } from "./paymentPolicy.ts";
import type { Env } from "../types";
import { emitWebhook } from "../lib/webhooks.ts";
import { notifyOwner, orderReservedNotice, type WaitUntilCtx } from "./notify.ts";
import { createReceiptToken, receiptExpiresAt, sha256Hex } from "./receipt.ts";
import { isShipDate } from "./backorders.ts";
import { createOrderId, getDb, reserveOrder, StockError } from "./stock.ts";
import { stockForCountry } from "./locations.ts";
import { AVAILABLE, isLang, type Lang } from "../i18n/index.ts";
import { createSubscriptionId, planDiscountCents, type Plan } from "./subscriptions.ts";
import { allDigital } from "./digital.ts";
import { rowAad, seal } from "./seal.ts";
import { clientIp, isTurnstileToken, verifyTurnstile } from "./turnstile.ts";

const EMAIL_RE =
  /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export type OrderEnv = {
  DB?: import("@cloudflare/workers-types").D1Database;
  TURNSTILE_SECRET_KEY?: string;
  NTFY_TOPIC_URL?: string;
  NTFY_TOKEN?: string;
  /** Customer-data encryption (src/lib/seal.ts). Both required: no keys, no orders. */
  PII_SEAL_PUBLIC_KEY?: string;
  PII_INDEX_KEY?: string;
};

export type WaitUntil = WaitUntilCtx;

/** Distinct products in one order. */
const MAX_LINES = 20;

type FieldError = { error: "invalid"; field: string; slug?: string };

function invalid(field: string): FieldError {
  return { error: "invalid", field };
}

function textField(value: unknown, field: string, max: number, required: boolean): string | FieldError | null {
  if (value == null || value === "") return required ? invalid(field) : null;
  if (typeof value !== "string") return invalid(field);
  if (/[\u0000-\u001F\u007F]/.test(value)) return invalid(field);
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return required ? invalid(field) : null;
  if (cleaned.length > max) return invalid(field);
  return cleaned;
}

function isFieldError(value: unknown): value is FieldError {
  return Boolean(value) && typeof value === "object" && (value as FieldError).error === "invalid";
}

export type ParsedOrder = {
  honeypot: boolean;
  /**
   * `plan`: a subscription plan id (core/subscriptions.ts); absent = one-time purchase.
   * `amount`: pay what you want (core/pwyw.ts), the buyer's price for one item in the product's price unit.
   */
  /**
   * One entry per item. The cart may hold the same item with different add-ons (core/addons.ts); those are put together
   * here, and `addons` says which answers are for how many of them.
   */
  lines: Array<{ slug: string; quantity: number; plan?: number; amount?: number; backorder?: string; addons: LineAddons[] }>;
  /** A tip the buyer picked (core/pwyw.ts), priced by the server; null for none. */
  tip: TipChoice | null;
  /** What the page showed as the deposit, when the buyer pays a pre-order in two; null: all of it now. */
  deposit: number | null;
  /** Pay later: the days the page showed (core/terms.ts); null: pay now. Only for a company with such terms. */
  payLater: number | null;
  /** The import duties and taxes the page showed; 0: none (core/duties.ts). */
  duty: number;
  /** The market the page showed its prices in (core/market.ts); null: none, or it did not say. */
  market: SeenMarket;
  /** The cart came from a shop front of the owner's own (core/storefrontApi.ts) or an AI assistant (lib/agentCheckout.ts): said in the reports, nothing else follows from it. */
  via: "storefront" | "agent" | null;
  /** The company's own reference for the order. */
  poNumber: string | null;
  buyerName: string;
  buyerEmail: string;
  buyerCountry: string;
  /** Null when not sent: only a digital-only order may leave the shipping fields out (checked in placeOrder). */
  buyerAddress: string | null;
  buyerCity: string | null;
  buyerPostalCode: string | null;
  buyerPhone: string | null;
  buyerNote: string | null;
  /** Answers to the shop's own questions, as sent: read once the order shows which are asked (core/checkoutParts.ts). */
  answers: unknown;
  /** Locker or parcel shop id, for a locker rate (core/shipping.ts). Dropped for any other rate. */
  buyerLocker: string | null;
  ackOptional: boolean;
  /** The language of the checkout page (a language with a catalogue), or null: the order reads as the default language. */
  lang: Lang | null;
  turnstileToken: string;
  /** Normalized (uppercase) discount codes, without repeats, at most MAX_CODES. */
  discountCodes: string[];
  /** The shipping rate the buyer picked (core/shipping.ts), or null for the cheapest. */
  shippingRate: number | null;
  /** The time picked for a local delivery (core/localDelivery.ts). */
  delivery: DeliveryTime | null;
  /** The delivery price the page showed. Only ever compared with the shop's own, for a rate priced by a carrier. */
  shippingSeenCents: number | null;
  /** The signed-in buyer asked to pay from their store credit (lib/credit.ts). */
  useCredit: boolean;
  /** A gift card code to pay with (lib/giftcards.ts), as typed. */
  giftCode: string | null;
  /**
   * "Buying for a business" (Settings → Taxes): company and VAT number as typed. `sawReverse`: the page showed prices
   * without VAT. It never takes VAT off; it only stops an order that would cost more than the page said.
   */
  business: { company: string; vatId: string | null; sawReverse: boolean } | null;
};

export function parseOrderPayload(body: unknown): ParsedOrder | FieldError {
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid("body");
  const record = body as Record<string, unknown>;
  if (typeof record.website !== "string") return invalid("website");
  if (record.website.length > 0) {
    return {
      honeypot: true,
      lines: [],
      buyerName: "",
      buyerEmail: "",
      buyerCountry: "",
      buyerAddress: "",
      buyerCity: "",
      buyerPostalCode: "",
      buyerPhone: null,
      buyerNote: null,
      buyerLocker: null,
      ackOptional: false,
      answers: null,
      lang: null,
      turnstileToken: "",
      discountCodes: [],
      shippingRate: null,
      delivery: null,
      shippingSeenCents: null,
      tip: null,
      deposit: null,
      payLater: null,
      market: null,
      duty: 0,
      poNumber: null,
      via: null,
      useCredit: false,
      giftCode: null,
      business: null,
    };
  }

  const buyer = record.buyer;
  if (!buyer || typeof buyer !== "object" || Array.isArray(buyer)) return invalid("buyer");
  const buyerRecord = buyer as Record<string, unknown>;
  const buyerName = textField(buyerRecord.name, "buyer.name", 200, true);
  const buyerEmail = textField(buyerRecord.email, "buyer.email", 320, true);
  const buyerCountry = textField(buyerRecord.country, "buyer.country", 80, true);
  // Shipping fields are optional here: placeOrder requires them unless every line is a digital product.
  const buyerAddress = textField(buyerRecord.address, "buyer.address", 300, false);
  const buyerCity = textField(buyerRecord.city, "buyer.city", 80, false);
  const buyerPostalCode = textField(buyerRecord.postalCode, "buyer.postalCode", 20, false);
  const buyerPhone = textField(buyerRecord.phone, "buyer.phone", 40, false);
  const buyerNote = textField(buyerRecord.note, "buyer.note", 1000, false);
  const buyerLocker = textField(buyerRecord.locker, "buyer.locker", 64, false);
  for (const value of [buyerName, buyerEmail, buyerCountry, buyerAddress, buyerCity, buyerPostalCode, buyerPhone, buyerNote, buyerLocker]) {
    if (isFieldError(value)) return value;
  }
  if (typeof buyerEmail !== "string" || !EMAIL_RE.test(buyerEmail) || buyerEmail.split("@")[1]?.split(".").pop()!.length < 2) {
    return invalid("buyer.email");
  }

  let business: ParsedOrder["business"] = null;
  if (record.business != null) {
    if (typeof record.business !== "object" || Array.isArray(record.business)) return invalid("business");
    const b = record.business as Record<string, unknown>;
    const company = textField(b.company, "business.company", 200, true);
    const vatId = textField(b.vatId, "business.vatId", 40, false);
    if (isFieldError(company)) return company;
    if (isFieldError(vatId)) return vatId;
    business = { company: company as string, vatId, sawReverse: b.reverse === true };
  }

  const acks = record.acks;
  if (!acks || typeof acks !== "object" || Array.isArray(acks)) return invalid("acks");
  const ackRecord = acks as Record<string, unknown>;
  if (ackRecord.payInvoicedAmount !== true) return invalid("acks.payInvoicedAmount");
  if (ackRecord.readPayPage !== true) return invalid("acks.readPayPage");
  if (ackRecord.optional != null && typeof ackRecord.optional !== "boolean") return invalid("acks.optional");

  if (!Array.isArray(record.lines) || record.lines.length === 0 || record.lines.length > MAX_LINES) return invalid("lines");
  const sent: (Omit<ParsedOrder["lines"][number], "addons"> & { picks: Picks })[] = [];
  for (const line of record.lines) {
    if (!line || typeof line !== "object" || Array.isArray(line)) return invalid("lines");
    const row = line as Record<string, unknown>;
    if (typeof row.slug !== "string" || !STOCK_KEY_RE.test(row.slug)) return invalid("lines.slug");
    if (!Number.isInteger(row.qty) || (row.qty as number) < 1 || (row.qty as number) > MAX_ORDER_QTY) return invalid("lines.qty");
    if (row.plan != null && (!Number.isInteger(row.plan) || (row.plan as number) < 1)) return invalid("lines.plan");
    // A chosen amount is a whole number of minor units; its bounds are the product's (checked in placeOrder and reserveOrder).
    if (row.amount != null && (typeof row.amount !== "number" || !Number.isSafeInteger(row.amount) || row.amount < 0)) return { error: "invalid", field: "lines.amount", slug: row.slug };
    // The ship date the buyer was shown for a backordered line; only ever compared with the shop's own.
    if (row.backorder != null && (typeof row.backorder !== "string" || !isShipDate(row.backorder))) return invalid("lines.backorder");
    const picks = cleanPicks(row.addons);
    if (!picks) return { error: "invalid", field: "lines.addons", slug: row.slug };
    const out: (typeof sent)[number] = { slug: row.slug, quantity: row.qty as number, picks };
    if (row.backorder != null) out.backorder = row.backorder as string;
    if (row.plan != null) out.plan = row.plan as number;
    if (row.amount != null) out.amount = row.amount as number;
    sent.push(out);
  }
  // Lines of the same item share its stock, so only the last of them may have been shown a ship date.
  for (const l of sent) l.backorder ??= sent.find((x) => x.slug === l.slug && x.backorder)?.backorder;
  // The same item twice is only a cart line of its own when its add-ons differ; the price and plan must be the same.
  const lines = mergeLines(sent, (a, b) => a.plan === b.plan && a.amount === b.amount && a.backorder === b.backorder);
  if ("clash" in lines) return { error: "invalid", field: "lines.slug", slug: lines.clash };
  if (lines.some((l) => l.quantity > MAX_ORDER_QTY)) return invalid("lines.qty");

  // The deposit the page showed, when the buyer pays a pre-order in two (core/deposits.ts). Left out: all of it now.
  if (record.deposit != null && (!Number.isSafeInteger(record.deposit) || (record.deposit as number) < 1)) return invalid("deposit");

  if (record.payLater != null && (!Number.isSafeInteger(record.payLater) || (record.payLater as number) < 1)) return invalid("payLater");
  const poNumber = cleanPo(record.poNumber);
  if (poNumber === "bad") return invalid("poNumber");
  if (record.duty != null && (!Number.isSafeInteger(record.duty) || (record.duty as number) < 0)) return invalid("duty");
  const market = parseSeenMarket(record.market);
  if (market === "bad") return invalid("market");

  const tip = parseTipChoice(record.tip);
  if (tip === "invalid") return invalid("tip");

  const discountCodes = parseCodes(record.discountCodes, record.discountCode);
  if (!discountCodes) return invalid("discountCode");

  let shippingRate: number | null = null;
  if (record.shippingRate != null && record.shippingRate !== "") {
    if (!Number.isInteger(record.shippingRate) || (record.shippingRate as number) < 1) return invalid("shippingRate");
    shippingRate = record.shippingRate as number;
  }
  const delivery = parseTime(record.delivery);
  if (delivery === "bad") return invalid("delivery");

  const turnstileToken = typeof record.turnstileToken === "string" ? record.turnstileToken : "";
  if (turnstileToken && !isTurnstileToken(turnstileToken)) return invalid("turnstileToken");

  return {
    honeypot: false,
    lines,
    buyerName: buyerName as string,
    buyerEmail: buyerEmail as string,
    buyerCountry: buyerCountry as string,
    buyerAddress: buyerAddress as string | null,
    buyerCity: buyerCity as string | null,
    buyerPostalCode: buyerPostalCode as string | null,
    buyerPhone: buyerPhone as string | null,
    buyerNote: buyerNote as string | null,
    buyerLocker: buyerLocker as string | null,
    ackOptional: ackRecord.optional === true,
    answers: record.answers ?? null,
    useCredit: record.useCredit === true,
    giftCode: record.giftCard == null || record.giftCard === "" ? null : String(record.giftCard).slice(0, 64),
    lang: isLang(record.lang) && AVAILABLE.includes(record.lang) ? record.lang : null,
    turnstileToken,
    discountCodes,
    shippingRate,
    delivery,
    shippingSeenCents: Number.isSafeInteger(record.shippingCents) ? (record.shippingCents as number) : null,
    tip,
    deposit: (record.deposit as number | null | undefined) ?? null,
    payLater: (record.payLater as number | null | undefined) ?? null,
    market: market ?? null,
    duty: (record.duty as number | null | undefined) ?? 0,
    poNumber,
    via: record.via === "storefront" || record.via === "agent" ? record.via : null,
    business,
  };
}

/** The codes of a request (`discountCodes`, and the single `discountCode`), or null when one is malformed or there are too many. */
export function parseCodes(many: unknown, one: unknown): string[] | null {
  if (many != null && !Array.isArray(many)) return null;
  const given = [...((many as unknown[] | null | undefined) ?? []), one].filter((v) => v != null && v !== "");
  if (given.length > MAX_CODES + 1) return null;
  const codes = [...new Set(given.map(normalizeCode))];
  return codes.length <= MAX_CODES && codes.every((c) => CODE_RE.test(c)) ? codes : null;
}

/**
 * The store-currency price of one item of a line: the buyer's chosen amount on a pay-what-you-want product
 * (core/pwyw.ts), otherwise the catalog price. Null when the line can't be priced (unknown, or a refused amount).
 */
export function unitPriceOf(p: Product | undefined, l: { slug: string; amount?: number }): { cents: number; chosen: boolean } | null {
  const item = p ? resolveKey(p, l.slug) : null;
  if (!p || !item) return null;
  if (l.amount === undefined) return p.pwyw ? null : { cents: item.priceCents, chosen: false };
  const priced = chosenPrice(p, l.slug, l.amount);
  return priced.ok ? { cents: priced.unitCents, chosen: true } : null;
}

/** Said to a company's buyers; shop.js has both in the page's language. */
export const NO_CODES = "Discount codes can’t be used with your company’s prices.";
export const NO_PLANS = "Subscriptions aren’t offered with your company’s prices. Buy it once.";

/** The smallest order of the buyer's catalog when these goods, at its prices, are under it; else null. */
export const belowMinimum = (goodsCents: number): number | null => {
  const min = currentCatalog()?.minOrderCents ?? 0;
  return goodsCents < min ? min : null;
};

/**
 * The price breaks (core/priceRules.ts) and discounts (core/discounts.ts) these
 * lines get. Shared by checkout and the cart/checkout preview, so the buyer sees
 * exactly what the order gets. `subtotalCents` is at normal prices; `breakCents`
 * comes off it first, then `discountCents`. `lineCents` is each priced line's
 * gross at normal prices, for per-line VAT extraction: the breaks reach VAT through the order's discount total.
 * `lineSlugs` names those lines, in the same order. `shippingCentsFor` is what free shipping
 * would save on goods of this value (null: not known yet). `customerId` is a
 * signed-in customer with a verified email: only they get segment prices.
 */
export async function pickDiscounts(
  db: import("@cloudflare/workers-types").D1Database,
  products: Product[],
  lines: Array<{ slug: string; quantity: number; amount?: number; plan?: number; addons?: readonly LineAddons[] }>,
  codes: string[],
  emailIdx: string | null,
  shippingCentsFor: (goodsCents: number) => number | null = () => null,
  customerId: string | null = null,
  /** Nobody to count a once-per-customer discount against (a counter sale without an email): those are left out. */
  anonymous = false,
): Promise<{ applied: Applied[]; waiting: string[]; codeErrors: CodeError[]; subtotalCents: number; discountCents: number; goodsCents: number; lineExtras: Record<string, number>; breaks: Break[]; breakCents: number; lineBreaks: Record<string, number>; freeShipping: boolean; lineCents: number[]; lineSlugs: string[]; basket: Basket['lines'] }> {
  const bySlug = new Map(products.map((p) => [p.slug, p]));
  const priced = lines.flatMap((l) => {
    const price = unitPriceOf(bySlug.get(splitKey(l.slug).slug), l);
    return price ? [{ slug: l.slug, quantity: l.quantity, unitPriceCents: price.cents, chosen: price.chosen, plan: l.plan != null }] : [];
  });
  const goodsCents = priced.reduce((n, l) => n + l.unitPriceCents * l.quantity, 0);
  // Add-ons (core/addons.ts) count towards what the order is worth, and are never discounted.
  const lineExtras: Record<string, number> = {}, extrasOf: Record<string, { unitCents: number; units: number }[]> = {};
  for (const l of lines) {
    const p = bySlug.get(splitKey(l.slug).slug);
    const r = p && l.addons?.length && priced.some((x) => x.slug === l.slug) ? resolveLine(p, l.quantity, l.addons) : null;
    if (r?.ok && r.cents) { lineExtras[l.slug] = r.cents; extrasOf[l.slug] = r.addons; }
  }
  const subtotalCents = goodsCents + Object.values(lineExtras).reduce((a, b) => a + b, 0);
  // A gift card is money, not goods: no VAT when it is sold (it is due when the card is spent), and no discount.
  const isGift = (slug: string) => !!bySlug.get(splitKey(slug).slug)?.giftCard;
  const lineCents = priced.map((l) => (isGift(l.slug) ? 0 : l.unitPriceCents * l.quantity));
  const lineSlugs = priced.map((l) => l.slug), basket = priced.map((l) => ({ unitCents: l.unitPriceCents, quantity: l.quantity, extras: extrasOf[l.slug] }));
  const [all, rules] = await Promise.all([loadLiveDiscounts(db), loadPriceRules(db)]);
  // A company's catalog has its own prices: codes and automatic discounts only on top where it says so.
  const catalog = currentCatalog(), ownPrices = !!catalog && !catalog.allowDiscounts;
  const refused = ownPrices ? NO_CODES : "This code isn’t valid.";
  const live = ownPrices ? [] : anonymous ? all.filter((d) => !d.oncePerCustomer) : all;
  if (!live.length && !rules.length) {
    const codeErrors = codes.map((code) => ({ code, message: refused }));
    return { applied: [], waiting: [], codeErrors, subtotalCents, goodsCents, lineExtras, discountCents: 0, breaks: [], breakCents: 0, lineBreaks: {}, freeShipping: false, lineCents, lineSlugs, basket };
  }
  // A price the buyer named is not lowered again: those lines neither count towards a discount nor receive one.
  // Free shipping still applies to the order.
  const eligible = priced.filter((l) => !l.chosen && !isGift(l.slug));
  const [usage, cart, segments] = await Promise.all([
    loadUsage(db, live.map((d) => d.id), emailIdx),
    cartLines(db, eligible, products, [...live, ...rules]),
    customerSegments(db, customerId, rules),
  ]);
  // A subscription line keeps its normal price: its renewals are priced without the buyer.
  const onPlan = new Set(eligible.filter((l) => l.plan).map((l) => l.slug));
  const breaks = applyPriceRules(cart.filter((l) => !onPlan.has(l.key)), rules, segments);
  const soldAt = new Map(breaks.lines.map((l) => [l.key, l]));
  const forDiscounts = cart.map((l) => soldAt.get(l.key) ?? l).filter((l) => !breaks.noDiscount.has(l.key));
  const r = chooseDiscounts(live, codes, forDiscounts, Date.now(), usage, shippingCentsFor(subtotalCents - breaks.breakCents));
  const discountCents = Math.min(goodsCents - breaks.breakCents, r.applied.reduce((n, a) => n + a.amountCents, 0));
  return { applied: r.applied, waiting: r.waiting, codeErrors: ownPrices ? r.errors.map((e) => ({ ...e, message: refused })) : r.errors, subtotalCents, goodsCents, lineExtras, discountCents, breaks: breaks.breaks, breakCents: breaks.breakCents, lineBreaks: breaks.lineBreaks, freeShipping: r.applied.some((a) => a.freeShipping), lineCents, lineSlugs, basket };
}

/**
 * The subscription plans of these lines and what they save. `bad` is the
 * first line whose plan is unknown, archived, or belongs to another product.
 */
export async function subscriptionSavings(
  db: import("@cloudflare/workers-types").D1Database,
  products: Map<string, Product>,
  lines: Array<{ slug: string; quantity: number; plan?: number }>,
): Promise<{ plans: Map<number, Plan>; cents: number; bad: string | null }> {
  const plans = new Map<number, Plan>();
  const planLines = lines.filter((l) => l.plan != null);
  if (!planLines.length) return { plans, cents: 0, bad: null };
  const ids = [...new Set(planLines.map((l) => l.plan as number))];
  const { results } = await db
    .prepare(`SELECT * FROM subscription_plans WHERE active = 1 AND id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<Plan>();
  for (const p of results ?? []) plans.set(p.id, p);
  let cents = 0;
  for (const l of planLines) {
    const p = products.get(splitKey(l.slug).slug);
    const plan = plans.get(l.plan as number);
    const item = p ? resolveKey(p, l.slug) : null;
    if (!plan || !item || plan.product_slug !== p!.slug) return { plans, cents: 0, bad: l.slug };
    cents += planDiscountCents(item.priceCents * l.quantity, plan.discount_pct);
  }
  return { plans, cents, bad: null };
}

/**
 * Inserts one throttle row only when `key` is still under `limit` in the past
 * `windowMs`. One statement, so concurrent callers can't all observe a stale
 * count. Returns that row's id so a failed order can release just this slot.
 * The public API routes use it as a plain per-IP budget (nothing to release).
 */
export async function claimIpSlot(db: NonNullable<OrderEnv["DB"]>, key: string, limit: number, at: number, windowMs = 3600_000): Promise<number | null> {
  const res = await db
    .prepare(
      `INSERT INTO cms_login_attempts(key, at)
       SELECT ?1, ?2
       WHERE (SELECT COUNT(*) FROM cms_login_attempts WHERE key = ?1 AND at > ?3) < ?4`,
    )
    .bind(key, at, at - windowMs, limit)
    .run();
  if (res.meta.changes !== 1 || !res.meta.last_row_id) return null;
  return res.meta.last_row_id;
}

export type PlaceOrderInput = {
  request: Request;
  env: OrderEnv;
  ctx?: WaitUntil;
  fetchImpl?: typeof fetch;
  /** Local development only (no Turnstile secret on localhost): skip the bot check. */
  skipTurnstile?: boolean;
  /** Overrides store.config.ts limits.maxOrdersPerIpPerHour (tests). */
  ipLimitPerHour?: number;
  /**
   * Overrides payment.autoInvoice (tests). Omit to follow store.config.ts,
   * which defaults to creating the BTCPay invoice at checkout.
   */
  autoInvoice?: boolean;
  /** The signed-in shopper, if any. Subscription lines need a verified account. */
  customer?: { id: string; verified: boolean } | null;
  /** The company that customer buys for (lib/companies.ts). Its own name and VAT number go on the order, not what the page sent. */
  company?: { id: string; name: string; vatId: string } & Partial<CompanyTerms> | null;
  /** The shop's active markets (lib/markets.ts); null or left out: it has none. */
  markets?: LiveMarkets | null;
  /** Overrides the pickup code generator (tests: forcing a collision). */
  newPickupCode?: () => string;
};

export async function placeOrder(input: PlaceOrderInput): Promise<Response> {
  if (input.request.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!isSameOrigin(input.request)) return json(403, { error: "bad_origin" });

  const secret = input.env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  if (!secret && !input.skipTurnstile) return json(503, { error: "not_configured" });

  // Cheap first refusal before the body is buffered: a maximal request is
  // never materialized into isolate memory. Chunked requests have no
  // Content-Length and fall through to the check after the read.
  if (Number(input.request.headers.get("content-length")) > MAX_CART_BYTES) return json(400, invalid("body"));
  let body: unknown;
  try {
    const text = await input.request.text();
    if (text.length > MAX_CART_BYTES) return json(400, invalid("body"));
    body = JSON.parse(text);
  } catch {
    return json(400, invalid("body"));
  }

  const parsed = parseOrderPayload(body);
  if (isFieldError(parsed)) return json(400, parsed);
  if (parsed.honeypot) {
    return json(201, { orderId: createOrderId(), receiptToken: createReceiptToken() });
  }

  if (!input.skipTurnstile) {
    if (!parsed.turnstileToken) return json(400, invalid("turnstileToken"));
    const turnstile = await verifyTurnstile({
      secret,
      token: parsed.turnstileToken,
      remoteIp: clientIp(input.request),
      fetchImpl: input.fetchImpl,
    });
    if (!turnstile.ok) return json(403, { error: "turnstile_failed" });
  }

  const db = getDb({ runtime: { env: { DB: input.env.DB } } });
  if (!db) return json(503, { error: "not_configured" });

  // The delivery country decides the market, whatever the page showed: nobody picks a cheaper one. A page that showed
  // other prices, or another day's rate, is told, and the buyer sees the new total before anything is ordered.
  const market = input.markets ? await viewOf(db, choose(input.markets, countryCode(parsed.buyerCountry))) : null;
  if (!sameMarket(parsed.market, market)) return json(409, { error: "market_changed" });
  return withMarket(market, () => takeOrder(input, parsed, db));
}

async function takeOrder(input: PlaceOrderInput, parsed: ParsedOrder, db: import("@cloudflare/workers-types").D1Database): Promise<Response> {
  const market = currentMarket();
  // Prices and availability come from the products table, never the client.
  const products = await getProducts(db, parsed.lines.map((l) => l.slug));
  const unknown = parsed.lines.find((l) => {
    const p = products.get(splitKey(l.slug).slug);
    return p?.status !== "active" || !resolveKey(p, l.slug);
  });
  if (unknown) return json(400, { error: "invalid", field: "lines.slug", slug: unknown.slug });

  // The shop's limit per item, and each product's own minimum, case size and maximum (core/quantityRules.ts).
  for (const l of parsed.lines) {
    const rule = quantityRule(products.get(splitKey(l.slug).slug)!);
    if (!fitsRule(rule, l.quantity)) return json(400, { error: "invalid", field: "lines.qty", slug: l.slug, rule, message: quantityError(rule, l.quantity) });
    if (l.plan != null && l.quantity > MAX_PLAN_QTY) return json(400, { error: "invalid", field: "lines.qty", slug: l.slug, rule: { ...rule, max: MAX_PLAN_QTY }, message: `A subscription can hold at most ${MAX_PLAN_QTY} of an item.` });
  }

  // Pay what you want (core/pwyw.ts): such a line needs the buyer's amount, inside the product's terms; any other
  // line must not carry one. A subscription can't be pay what you want (a renewal has nobody to choose its amount).
  for (const l of parsed.lines) {
    const p = products.get(splitKey(l.slug).slug)!;
    if (p.pwyw && l.plan != null) return json(400, { error: "invalid", field: "lines.plan", slug: l.slug, message: "A pay-what-you-want item can’t be a subscription. Buy it once." });
    if (p.pwyw && l.amount === undefined) return json(400, { error: "invalid", field: "lines.amount", slug: l.slug, message: "Enter the amount you want to pay." });
    if (l.amount !== undefined) {
      const priced = chosenPrice(p, l.slug, l.amount);
      if (!priced.ok) return json(400, { error: "invalid", field: "lines.amount", slug: l.slug, message: priced.error });
    }
  }

  // Add-ons: every one a product requires is filled in, and only what it still offers is taken.
  for (const l of parsed.lines) {
    const extras = resolveLine(products.get(splitKey(l.slug).slug)!, l.quantity, l.addons);
    if (!extras.ok) return json(400, { error: "invalid", field: "lines.addons", slug: l.slug, addon: extras.addon, message: extras.error });
  }

  // Digital-only orders ship nothing: no address, phone or shipping rate is asked for or kept.
  // Which other fields are needed depends on the shipping rate, so they are checked once it is known (below).
  const digitalOnly = allDigital(parsed.lines.map((l) => products.get(splitKey(l.slug).slug)?.kind));
  if (digitalOnly) {
    parsed.buyerAddress = null; parsed.buyerCity = null; parsed.buyerPostalCode = null; parsed.buyerPhone = null; parsed.buyerLocker = null;
  }

  const catalog = currentCatalog();
  if (catalog && parsed.lines.some((l) => l.plan != null)) {
    return json(400, { error: "invalid", field: "lines.plan", slug: parsed.lines.find((l) => l.plan != null)!.slug, message: NO_PLANS });
  }

  // Subscription lines: a verified account (renewal invoices go to its email),
  // and a live plan of that very product. The saving is computed here.
  const planLines = parsed.lines.filter((l) => l.plan != null);
  if (planLines.length && !input.customer?.verified) return json(403, { error: "subscription_needs_account" });
  const { plans, cents: planCents, bad } = await subscriptionSavings(db, products, parsed.lines);
  if (bad) return json(400, { error: "invalid", field: "lines.plan", slug: bad, message: "That subscription option isn’t available any more. Pick another." });
  // Fails closed: an order is never stored with readable buyer details.
  let sealKeys;
  try {
    const [sealer, indexer] = await Promise.all([loadSealer(input.env.PII_SEAL_PUBLIC_KEY), loadIndexer(input.env.PII_INDEX_KEY)]);
    sealKeys = sealer && indexer ? { sealer, indexer } : null;
  } catch {
    sealKeys = null;
  }
  if (!sealKeys) {
    console.warn("order refused: customer-data encryption keys are not configured");
    return json(503, { error: "not_configured" });
  }

  // Reservations hold stock unpaid: cap how many one email can hold at once.
  const open = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM orders WHERE (buyer_email_idx = ?1 OR buyer_email = ?2 COLLATE NOCASE) AND status IN ('reserved', 'awaiting_payment')",
    )
    .bind(await sealKeys.indexer(parsed.buyerEmail), parsed.buyerEmail)
    .first<{ n: number }>();
  if ((open?.n ?? 0) >= LIMITS.maxOpenOrdersPerEmail) return json(429, { error: "too_many_open_orders" });

  // And per IP, so many emails can't hold a whole drop either. Only orders
  // actually placed count. The key is a keyed hash, so no IP is stored; rows
  // go after a day (src/index.tsx cron).
  const ip = clientIp(input.request);
  const ipKey = ip ? `order:ip:${(await sealKeys.indexer(`ip:${ip}`)).slice(0, 32)}` : null;
  const ipLimit = input.ipLimitPerHour ?? LIMITS.maxOrdersPerIpPerHour;

  // Shipping weights count the products' weight; an unweighed product is 0 g.
  // Digital products weigh nothing; a digital-only order has no shipping at all.
  const weightG = parsed.lines.reduce((n, l) => { const p = products.get(splitKey(l.slug).slug); return n + l.quantity * (p?.kind === "digital" ? 0 : p?.weightG ?? p?.bundle?.weightG ?? 0); }, 0);
  const [savedZones, taxSettings] = await Promise.all([loadZones(db), loadSettings(db)]);
  // Rates priced by a carrier get its price here, the same way the checkout preview does (lib/parcels/rates.ts).
  const zones = digitalOnly ? savedZones : await withLiveRates({
    db, env: input.env as unknown as Env, zones: await withLocalRates(db, savedZones, { country: parsed.buyerCountry, postalCode: parsed.buyerPostalCode ?? "" }), settings: taxSettings.carrier_settings, country: parsed.buyerCountry, city: parsed.buyerCity ?? "", postalCode: parsed.buyerPostalCode ?? "",
    products: products.values(), lines: parsed.lines, fetchImpl: input.fetchImpl,
  });

  // Discounts: computed here from the products table, never sent by the browser.
  const emailIdx = await sealKeys.indexer(parsed.buyerEmail);
  // What it says about a code names amounts in the currency the buyer reads.
  const picked = await inMoney(market, () => pickDiscounts(db, [...products.values()], parsed.lines, parsed.discountCodes, emailIdx, (goodsCents) =>
    digitalOnly ? 0 : freeShippingValue(zones, parsed.buyerCountry, goodsCents - planCents, weightG, parsed.shippingRate, planLines.length > 0),
    input.customer?.verified ? input.customer.id : null));
  const short = belowMinimum(picked.goodsCents);
  if (short) return json(400, { error: "invalid", field: "lines.total", minOrderCents: short, message: `The smallest order is ${inMoney(market, () => formatMoney(short))}.` });
  const refused = picked.codeErrors[0];
  if (refused) return json(400, { error: "invalid", field: "discountCode", code: refused.code, message: refused.message });
  // Price breaks, then codes and automatic discounts, then the subscription saving; never below zero.
  const discountCents = Math.min(picked.goodsCents, picked.breakCents + picked.discountCents + planCents);

  // Tip: priced here from the goods after discounts, never taken as a total from the browser.
  const tips = tipSettings(taxSettings);
  const tip = priceTip(tips, picked.subtotalCents - discountCents, parsed.tip);
  if (!tip.ok) return json(400, { error: "invalid", field: "tip", message: tip.error });

  // What the shop adds to its checkout: delivery options it hides, orders it stops, and its own questions (core/checkoutParts.ts).
  const parts = await liveParts(db);
  const partFacts = parts.length ? await factsOf(db, parts, {
    country: parsed.buyerCountry, postal: parsed.buyerPostalCode, goodsCents: picked.subtotalCents - discountCents, company: !!(input.customer?.verified && input.company), account: !!input.customer?.verified,
    lines: parsed.lines, products: [...products.values()],
  }) : null;

  // Shipping: the zone for the country, and the rate picked (or the cheapest).
  let rate: QuoteRate | null = null;
  if (!digitalOnly) {
    const quote = quoteShipping(zones, parsed.buyerCountry, picked.subtotalCents - discountCents, picked.freeShipping, weightG);
    if (!quote.ok) return json(400, { error: "invalid", field: "buyer.country", message: quote.error });
    if (partFacts && quote.rates.length) {
      quote.rates = leftOf(parts, partFacts, quote.rates);
      if (!quote.rates.length) return json(400, { error: "invalid", field: "buyer.country", message: NOTHING_LEFT });
    }
    // No rate picked: the cheapest that ships to an address. A pickup or locker rate is only ever used when the buyer picked it.
    const pickedRate = parsed.shippingRate === null ? (quote.rates.length ? defaultRate(quote.rates) ?? undefined : null) : quote.rates.find((r) => r.id === parsed.shippingRate);
    if (pickedRate === undefined) return json(400, { error: "invalid", field: "shippingRate", message: "That shipping option isn’t available for this order. Pick another." });
    rate = pickedRate;
    if (rate && (rate.kind !== "ship" || rate.local) && planLines.length) {
      return json(400, { error: "invalid", field: "shippingRate", message: "Pickup and parcel locker options can’t be used for a subscription yet. Pick a delivery to your address." });
    }
    // The shop's own delivery at one of its times. One that is gone meanwhile: the page shows those that are left.
    if (rate?.local?.length) {
      if (!parsed.delivery) return json(400, { error: "invalid", field: "delivery", message: "Pick a delivery time." });
      if (!rate.local.some((t) => sameTime(t, parsed.delivery!))) return json(409, { error: "delivery_changed", times: rate.local });
    } else parsed.delivery = null;
    // Only what this rate needs is kept. A pickup collects no address; a locker takes its id instead of a street address.
    const kind = rate?.kind ?? "ship";
    if (kind !== "ship") { parsed.buyerAddress = null; parsed.buyerCity = null; parsed.buyerPostalCode = null; }
    if (kind !== "locker") parsed.buyerLocker = null;
    // The phone follows Settings → Checkout text (required by default, optional, or not asked and never kept), made less strict by the zone.
    const phone = zonePhonePolicy(PHONE_POLICY, quote.zone?.phone);
    if (phone === "off") parsed.buyerPhone = null;
    const need: (readonly [string, string | null])[] = kind === "ship"
      ? [["buyer.address", parsed.buyerAddress], ["buyer.city", parsed.buyerCity], ["buyer.postalCode", parsed.buyerPostalCode]]
      : kind === "locker" ? [["buyer.locker", parsed.buyerLocker]] : [];
    const missing = [...need, ["buyer.phone", phone === "required" ? parsed.buyerPhone : "-"] as const].find(([, v]) => !v);
    if (missing) return json(400, invalid(missing[0]));
  }
  let answers: Answer[] = [];
  if (partFacts) {
    const seen = outcomeOf(parts, withWay(partFacts, digitalOnly ? "digital" : rate ? wayOf(rate) : "ship"));
    if (seen.stops.length) {
      const say = await partWords(db, parts, { lang: parsed.lang, settings: taxSettings });
      return json(409, { error: "order_stopped", messages: seen.stops.map(say) });
    }
    const read = readAnswers(seen.blocks, parsed.answers);
    // Asked since the page was opened, or worded differently: the buyer reads it first.
    if (!read.ok) return read.changed ? json(409, { error: "checkout_changed" }) : json(400, { error: "invalid", field: "answers", part: read.key, message: read.error });
    answers = read.answers;
  }

  // VAT: the buyer's country's rate under the shop's mode. Inclusive prices
  // contain the tax (it changes no total); exclusive prices are pre-tax and
  // the invoice adds it on top (lib/autoInvoice adds it to the total).
  // A business buyer's VAT number is checked here, whatever the page said (lib/vies.ts). Reverse charge takes the VAT
  // out; every doubt leaves it in.
  const mode = taxMode(taxSettings);
  const member = input.customer?.verified ? input.company ?? null : null;
  const business = member ? { company: member.name, vatId: member.vatId || null, sawReverse: !!parsed.business?.sawReverse } : taxSettings.tax_business ? parsed.business : null;
  if (!member && business?.vatId && isEuCountry(countryCode(parsed.buyerCountry)) && !parseBuyerVat(business.vatId, parsed.buyerCountry)) {
    return json(400, { error: "invalid", field: "business.vatId" });
  }
  // Without "Buying for a business" (Settings → Taxes) nobody buys without VAT: the number is only printed.
  const decision = business && taxSettings.tax_business ? await decideVat(db, sealKeys.indexer, taxSettings, { vatId: business.vatId, country: parsed.buyerCountry, pickup: rate?.kind === "pickup" }, {
    fetchImpl: input.fetchImpl,
    claim: async () => (await claimIpSlot(db, await viesKey(sealKeys.indexer, ip), VIES_PER_IP_HOUR, Date.now())) !== null,
  }) : null;
  // The page showed prices without VAT, and VAT is due after all: the buyer sees the new total before anything is ordered.
  if (parsed.business?.sawReverse && !decision?.reverse) return json(409, { error: "vat_changed", why: decision?.why ?? "off" });
  const taxTerms = await taxTermsFor(db, { mode, country: parsed.buyerCountry, slugs: picked.lineSlugs, reverse: decision?.reverse });
  const taxLines = picked.lineCents.map((cents, i) => ({ slug: picked.lineSlugs[i], cents, breakCents: picked.lineBreaks[picked.lineSlugs[i]] ?? 0, extraCents: picked.lineExtras[picked.lineSlugs[i]] ?? 0 }));
  const shippingCents = netShipping(taxTerms, taxLines, discountCents, rate?.priceCents ?? 0);
  // A carrier's price can move between the page and the order. The buyer agrees to a price they saw, or sends again.
  // Compared after VAT: a reverse-charge buyer was shown the price without it.
  if (rate?.live && parsed.shippingSeenCents !== shippingCents) {
    return json(409, { error: "shipping_changed", shippingRate: rate.id, shippingCents, message: "The delivery price changed. Check the new total and send again." });
  }
  const vat = orderTax(taxTerms, taxLines, discountCents, shippingCents);
  // Import duties and taxes of the delivery country. The buyer agrees to an amount they saw, or sends again.
  const dutyTerms = rate?.kind === "pickup" ? null : await dutyTermsFor(db, parsed.buyerCountry, picked.lineSlugs);
  const duty = dutyOf(dutyTerms, netsOf(taxTerms, vat));
  if (duty.cents !== parsed.duty) return json(409, { error: "duty_changed", dutyCents: duty.cents });

  // Store credit, when the buyer ticked it. Refused rather than ignored when it can't be used: they were shown a
  // smaller amount to pay. The server decides how much (core/ledger.ts); the browser sends no figure.
  const tenderAccounts: string[] = [];
  // Gift cards on sale: only while the shop sells them, and paid in bitcoin only (a balance never buys a new card).
  const giftLines = parsed.lines.filter((l) => products.get(splitKey(l.slug).slug)!.giftCard);
  if (giftLines.length) {
    const bad = giftLines.find((l) => {
      const p = products.get(splitKey(l.slug).slug)!;
      return !giftCardsOn(taxSettings) || l.plan != null || p.pwyw || p.priceUnit === "btc";
    });
    if (bad) return json(400, { error: "invalid", field: "lines.slug", slug: bad.slug });
    if (parsed.useCredit || parsed.giftCode) return json(400, { error: "invalid", field: "balance", message: "Gift cards are paid in Bitcoin: store credit and gift cards can’t be used on an order that buys one." });
  }
  // A wrong, spent or disabled code all get the same answer (lib/giftcards.ts). The card is spent before store credit.
  if (parsed.giftCode) {
    const card = await redeemableGiftCard(db, input.env.PII_INDEX_KEY, ip, parsed.giftCode);
    if (!card.ok) return card.reason === "rate" ? json(429, { error: "gift_card_rate_limited" }) : json(400, { error: "invalid", field: "giftCard" });
    tenderAccounts.push(card.account);
  }
  if (parsed.useCredit) {
    if (!creditOn(taxSettings) || !input.customer?.verified) return json(409, { error: "balance_changed" });
    tenderAccounts.push(creditAccount(input.customer.id));
  }

  // Pay later: the company's own terms, for goods that ship, and nothing from a balance. Its limit is checked with the reservation.
  const payLater = parsed.payLater;
  if (payLater !== null) {
    if (tenderAccounts.length) return json(400, { error: "invalid", field: "payLater", message: "Store credit and gift cards can’t be used on an order you pay later." });
    if (parsed.deposit !== null) return json(400, invalid("payLater"));
    if (!member || member.termsDays !== payLater || !termsItems(products, parsed.lines)) return json(409, { error: "terms_changed" });
  }

  // Paid in two only when the buyer chose it and these items allow it. The amount is worked out with the reservation.
  const pcts = parsed.deposit === null ? null : depositPcts(products, parsed.lines);
  if (parsed.deposit !== null && !pcts) return json(409, { error: "deposit_changed" });

  const receiptToken = createReceiptToken();
  const receiptSha256 = await sha256Hex(receiptToken);
  // Claim the IP slot in the same statement that checks the cap. A count
  // followed by a later insert lets concurrent requests all pass the count.
  let ipSlot: number | null = null;
  if (ipKey) {
    ipSlot = await claimIpSlot(db, ipKey, ipLimit, Date.now());
    if (ipSlot == null) return json(429, { error: "rate_limited" });
  }
  let reserved;
  const pickupCode = input.newPickupCode ?? newPickupCode;
  // A pickup code is unique among the orders that still have one (orders_pickup_code). A clash is very unlikely
  // (29^6 codes); when it happens the batch is rolled back and the order is reserved again with a new code.
  const reserve = () => reserveOrder(db, {
    id: createOrderId(),
    receiptSha256,
    receiptExpiresAt: receiptExpiresAt(),
    lines: parsed.lines,
    // A backordered line must be one the buyer saw as such, with that ship date.
    seenBackorders: Object.fromEntries(parsed.lines.flatMap((l) => (l.backorder ? [[l.slug, l.backorder]] : []))),
    buyerName: parsed.buyerName,
    buyerEmail: parsed.buyerEmail,
    buyerCountry: parsed.buyerCountry,
    buyerAddress: parsed.buyerAddress,
    buyerCity: parsed.buyerCity,
    buyerPostalCode: parsed.buyerPostalCode,
    buyerPhone: parsed.buyerPhone,
    buyerNote: parsed.buyerNote,
    answers,
    ackPayInvoiced: true,
    ackReadPayPage: true,
    ackOptional: parsed.ackOptional,
    lang: parsed.lang,
    market,
    duty: dutyTerms ? { terms: dutyTerms, expectCents: duty.cents } : null,
    status: "reserved",
    seal: sealKeys,
    // Enforced again inside the reservation batch: the count above can be
    // raced by concurrent checkouts from many IPs.
    maxOpenOrders: LIMITS.maxOpenOrdersPerEmail,
    discounts: picked.applied.map((a) => ({
      id: a.discount.id, amountCents: a.amountCents, freeShipping: a.freeShipping, title: a.discount.title, code: a.discount.code,
      usageLimit: a.discount.usageLimit, oncePerCustomer: a.discount.oncePerCustomer,
    })),
    lineBreaks: picked.lineBreaks,
    extraDiscounts: [...picked.breaks, ...(planCents > 0 ? [{ title: "Subscribe and save", amountCents: planCents }] : [])],
    emailIdx,
    shipping: rate ? { name: rate.name, quoteCents: shippingCents, kind: rate.kind, rateId: rate.id, ...(rate.local ? { local: { time: parsed.delivery } } : {}) } : null,
    locker: parsed.buyerLocker,
    pickupCode: rate?.kind === "pickup" ? pickupCode() : null,
    vat,
    vatMode: vat.rateBps > 0 && mode !== 'off' ? mode : null,
    taxTerms,
    vatCheck: decision?.check ?? null,
    company: business?.company ?? null,
    vatId: decision?.vatId ?? member?.vatId ?? null,
    companyId: member?.id ?? null,
    companyBuyer: member ? input.customer!.id : null,
    termsDays: payLater,
    poNumber: member ? parsed.poNumber : null,
    channel: parsed.via,
    tip: tip.cents > 0 ? { cents: tip.cents, maxPct: tips.maxPercent } : null,
    deposit: pcts ? { pcts, expectCents: parsed.deposit } : null,
    tender: tenderAccounts.length ? { accounts: tenderAccounts, extraDueCents: shippingCents + vatOnTop(taxTerms, vat) } : null,
  });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        reserved = await reserve();
        break;
      } catch (error) {
        if (!(error instanceof StockError && error.code === "pickup_code") || attempt >= 5) throw error;
      }
    }
  } catch (error) {
    if (ipSlot != null) await db.prepare("DELETE FROM cms_login_attempts WHERE rowid = ?1").bind(ipSlot).run();
    if (error instanceof StockError && error.code === "backorder") {
      // The page is out of date: say what is true now, so it can show it and the buyer can send again.
      const row = await db.prepare("SELECT qty, backorder_date FROM stock WHERE slug = ?1").bind(error.slug ?? "").first<{ qty: number; backorder_date: string | null }>();
      // With several locations, "in stock" means where it can ship to this buyer: the rest is what waits.
      const near = await stockForCountry(db, parsed.buyerCountry, rate?.kind === "pickup");
      const stock = near ? near[error.slug ?? ""] ?? 0 : row?.qty ?? 0;
      return json(409, { error: "backorder_changed", slug: error.slug, stock, backorder: row?.backorder_date ?? null });
    }
    if (error instanceof StockError && error.code === "unavailable") {
      return json(409, { error: "out_of_stock", slug: error.slug ?? parsed.lines[0]?.slug });
    }
    // In stock, but only at locations that don't ship to this buyer (core/locations.ts).
    if (error instanceof StockError && error.code === "unreachable") {
      return json(409, { error: "not_shippable", slug: error.slug });
    }
    if (error instanceof StockError && error.code === "invalid") {
      return json(400, { error: "invalid" });
    }
    if (error instanceof StockError && error.code === "balance") {
      return json(409, { error: "balance_changed" });
    }
    // The buyer agreed to an amount they saw: they look again, then send again.
    if (error instanceof StockError && error.code === "deposit") {
      return json(409, { error: "deposit_changed" });
    }
    // The last place of that time went to someone else.
    if (error instanceof StockError && error.code === "delivery_time") {
      const now = await withLocalRates(db, savedZones, { country: parsed.buyerCountry, postalCode: parsed.buyerPostalCode ?? "" });
      const state = now.flatMap((z) => z.rates).find((r) => r.id === rate?.id)?.localState;
      return json(409, { error: "delivery_changed", times: Array.isArray(state) ? state : [] });
    }
    if (error instanceof StockError && error.code === "duty") {
      return json(409, { error: "duty_changed" });
    }
    if (error instanceof StockError && error.code === "terms") {
      return json(409, { error: "terms_changed" });
    }
    if (error instanceof StockError && error.code === "discount") {
      return json(409, { error: "discount_unavailable" });
    }
    if (error instanceof StockError && error.code === "email_limit") {
      return json(429, { error: "too_many_open_orders" });
    }
    if (error instanceof StockError && error.code === "amount") {
      return json(400, { error: "invalid", field: error.slug ? "lines.amount" : "tip", slug: error.slug, message: error.message });
    }
    if (error instanceof StockError && error.code === "addons") {
      return json(400, { error: "invalid", field: "lines.addons", slug: error.slug, message: error.message });
    }
    if (error instanceof StockError && error.code === "price_changed") {
      return json(409, { error: "price_changed", message: "The price of an item changed while you were checking out. Check it and send again." });
    }
    console.warn("order reserve failed");
    return json(500, { error: "server_error" });
  }

  // Subscriptions start pending; the first payment activates them (lib/subscriptions.ts).
  if (planLines.length && input.customer) {
    const at = Date.now();
    const subs = await Promise.all(planLines.map(async (l) => {
      const id = createSubscriptionId();
      const pii = await seal(sealKeys.sealer, {
        name: parsed.buyerName, address: parsed.buyerAddress || null, city: parsed.buyerCity || null,
        postalCode: parsed.buyerPostalCode || null, phone: parsed.buyerPhone,
        // Each renewal is priced for the business again (lib/subscriptions.ts).
        // For a company account only its id: the renewal reads its name and number as they are then.
        ...(member ? { companyAccount: member.id } : business ? { company: business.company, vatId: decision?.vatId ?? business.vatId } : {}),
        // And made with the same add-ons, for as long as the product offers them.
        ...(l.addons.some((a) => Object.keys(a.picks).length) ? { addons: l.addons } : {}),
      }, rowAad("subscriptions", id));
      return { id, l, p: plans.get(l.plan as number)!, pii };
    }));
    try {
      await db.batch(subs.flatMap(({ id, l, p, pii }) => [
        db.prepare(
          `INSERT INTO subscriptions (id, customer_id, plan_id, item_key, quantity, interval, interval_count, discount_pct,
             status, pii, country, shipping_rate, origin_order_id, last_order_id, last_order_at, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', ?9, ?10, ?11, ?12, ?12, ?13, ?13, ?13)`,
        ).bind(id, input.customer!.id, p.id, l.slug, l.quantity, p.interval, p.interval_count, p.discount_pct, pii,
          parsed.buyerCountry, rate?.name ?? null, reserved.id, at),
        db.prepare("INSERT INTO subscription_orders (subscription_id, cycle, order_id, created_at) VALUES (?1, 0, ?2, ?3)").bind(id, reserved.id, at),
      ]));
    } catch {
      console.warn("subscription create failed", reserved.id);
    }
  }

  // One call, after the reservation exists. Failure leaves the order reserved;
  // the buyer then sees the manual-invoice page. See lib/autoInvoice.ts.
  // The IP slot was already claimed above; a failed reserve deletes it.
  // An order a balance may cover in full is paid inside the next call: announce it first, so order.created comes before order.paid.
  const byHand = input.autoInvoice === undefined ? !autoInvoiceEnabled() : input.autoInvoice === false;
  if (reserved.tenderCents > 0 || payLater !== null) await emitWebhook({ DB: db }, 'order.created', reserved.id, { ctx: input.ctx });
  let checkoutUrl: string | undefined;
  if (payLater !== null) {
    // Accepted at once, or by staff in a shop that approves each order by hand. A failure leaves an order request for staff.
    if (!byHand) {
      try {
        const full = input.env as unknown as Env, done = await acceptOnTerms(full, taxSettings, (await getOrder(db, reserved.id))!, { days: payLater, shippingCents, quiet: true });
        if (done.ok) checkoutUrl = await orderLink(full, reserved.id);
        else console.warn("payment terms", reserved.id, done.error);
      } catch {
        console.warn("payment terms failed", reserved.id);
      }
    }
  } else if (input.autoInvoice !== false) {
    checkoutUrl = await issueCheckoutInvoice({
      db,
      env: input.env,
      orderId: reserved.id,
      shippingCents,
      fetchImpl: input.fetchImpl,
      enabled: input.autoInvoice,
    });
  }

  // Staff approve each order by hand (payment.autoInvoice off): tell the buyer right away that the request
  // arrived and nothing is charged yet. A failure here never fails the order; it shows on the order's timeline.
  // The every-minute job skips an order that already has this email (received_email_at).
  // The same when an order to be paid later could not be accepted by itself.
  if (byHand || (payLater !== null && !checkoutUrl)) {
    const task = (async () => {
      try {
        const order = await getOrder(db, reserved.id);
        if (order && order.status === "reserved") await sendReceivedEmail(input.env as unknown as Env, await loadSettings(db), order, Date.now());
      } catch {
        console.warn("order-received email failed", reserved.id);
      }
    })();
    if (input.ctx) input.ctx.waitUntil(task);
    else await task;
  }

  // Pre-order items: the order keeps the note it was placed with.
  const preorder = [...new Set(parsed.lines.map((l) => products.get(splitKey(l.slug).slug)?.preorderNote).filter((n): n is string => !!n))].join('; ');
  if (preorder) {
    await db.prepare("INSERT INTO cms_order_meta (order_id, source, updated_at, preorder_note) VALUES (?1, 'web', ?2, ?3) ON CONFLICT(order_id) DO UPDATE SET preorder_note = excluded.preorder_note")
      .bind(reserved.id, Date.now(), preorder.slice(0, 300)).run();
  }
  if (!reserved.tenderCents && payLater === null) await emitWebhook({ DB: db }, 'order.created', reserved.id, { ctx: input.ctx });
  // Covered in full: there is no invoice to send the buyer to, so they go to their order page, which says it is paid.
  if (!checkoutUrl && reserved.tenderCents > 0 && (await getOrder(db, reserved.id))?.status !== 'reserved') {
    checkoutUrl = await orderLink(input.env as unknown as Env, reserved.id);
  }
  const itemCount = reserved.lines.reduce((sum, line) => sum + line.quantity, 0);
  // Cloudflare cancels a bare fire-and-forget fetch once the response returns.
  // waitUntil keeps it alive; without ctx we await with a short timeout instead.
  const backorder = !!(await db.prepare("SELECT 1 FROM order_lines WHERE order_id = ?1 AND backorder_qty > 0 LIMIT 1").bind(reserved.id).first());
  await notifyOwner(
    input.env,
    orderReservedNotice({ id: reserved.id, totalCents: reserved.totalCents, itemCount, backorder }),
    { ctx: input.ctx, fetchImpl: input.fetchImpl },
  );

  return json(201, checkoutUrl ? { orderId: reserved.id, receiptToken, checkoutUrl } : { orderId: reserved.id, receiptToken });
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * D1 stock for the products in the `products` table.
 *
 * Storefronts read through `readShopStock`. Orders reserve and restore stock
 * only through `reserveOrder` / `restoreOrder`. Both
 * run in one `db.batch`, which D1 executes as a single transaction.
 *
 * A decrement that changes zero rows is not an error by itself. The
 * following statement inserts that slug into `stock_write_guard`. A
 * BEFORE INSERT trigger aborts with `out_of_stock:<slug>`, so the batch
 * fails and D1 rolls the order insert and every earlier decrement back.
 *
 * An item with a backorder date (core/backorders.ts) takes what stock there is and records the rest on the line;
 * restore gives back only what was taken. Stock never goes below 0.
 *
 * A bundle line (core/bundles.ts) takes and returns the stock of its items, not its own. The items are written with
 * the order (order_line_components), and giving stock back reads the order_line_stock view.
 * A bundle never backorders: it sells only what its items have in stock.
 *
 * With several locations (core/locations.ts) `stock.qty` is what the online store can sell, and database triggers take
 * each change from, or give it back to, the locations. Statements that move an order's units stand between forOrder
 * and orderDone, so the order's locations are recorded and used.
 *
 * Restore is idempotent. Stock is added back only when this call moves
 * the order from reserved or awaiting_payment to cancelled or expired,
 * in the same batch as that status change. A second call, or a call on
 * paid/shipped, changes nothing.
 */

import type { Answer } from "./checkoutParts.ts";
import { storedTime, type DeliveryTime } from "./localDelivery.ts";
import { buyableStock, MAX_ORDER_QTY, mostOf, type QuantitySetting } from "./quantityRules.ts";
import { type Indexer, rowAad, type Sealer, seal } from "./seal.ts";
import { orderVat, orderVatAdded } from "./vat.ts";
import { depositCents, depositPcts, type DepositPcts } from "./deposits.ts";
import { termsGuard } from "./terms.ts";
import { type DutyTerms, dutyOf, netsOf, orderDutyTerms } from "./duties.ts";
import { extendTerms, NO_TAX, orderTax, stampedTerms, taxStatements, type TaxTerms, vatOnTop } from "./orderTax.ts";
import { capDiscounts, parseOrderDiscounts } from "./discounts.ts";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { forLines, type MarketView, orderMoney, partShown, sumsShown } from "./market.ts";
import { chosenPrice, CURRENCY, getProducts, purchaseKeys, resolveKey, splitKey, type PriceUnit, type Product } from "./catalog.ts";
import { PWYW_HARD_MAX, tipCap, TIP_PERCENT_RANGE } from "./pwyw.ts";
import { ORDER_PREFIX } from "./store.ts";
import { balanceOf, holdStatements, planTender, releaseStatement, type TenderPart } from "./ledger.ts";
import { htmlCacheBump } from "./htmlCacheVersion.ts";
import { countedReturnSql, overReturnedSql } from "./exchange.ts";
import { canBackorder, fillStatement, returnedSql, shippedSql, today, waitingOf, waitingSql } from "./backorders.ts";
import { availableSql, forOrder, orderDone, orderLocation, reachesSql, stockAroundOrder, stockForCountry, takeAt } from "./locations.ts";
import { countryCode } from "./countries.ts";
import { ADDON_TABLE, addonGuard, addonRowId, insertAddonRow, needsAddons, orderAddons, resolveLine, type LineAddons, type OrderAddons, type ResolvedAddons } from "./addons.ts";
import { BUNDLE_STOCK_SQL, bundleGuard, componentStatements, lineStock, orderComponents, type Component, sameItems } from "./bundles.ts";

/** `<prefix>-` + UTC `YYYYMMDD` + `-` + 8 lowercase hex chars. */
export const ORDER_ID_PATTERN = new RegExp(`^${ORDER_PREFIX}-\\d{8}-[a-f0-9]{8}$`);

/** Hard cap on one line; stock on the row is the real limit. */
const HOLDING_STATUSES = ["reserved", "awaiting_payment"] as const;
const RELEASE_STATUSES = ["cancelled", "expired"] as const;

export type HoldingStatus = (typeof HOLDING_STATUSES)[number];
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

export type ReserveLineInput = {
  /** Stock key: a product slug, or `<slug>:<variant id>` for a variant. */
  slug: string;
  quantity: number;
  /**
   * Pay what you want (core/pwyw.ts): the amount the buyer chose for one item, in the product's price unit. Only a
   * pay-what-you-want product takes it, and it is checked against the product's terms here and again inside the
   * batch. Left out on such a product (staff orders), the line is priced at the minimum.
   */
  amount?: number;
  /**
   * Add-ons (core/addons.ts): which answers for how many of the units. Priced and checked here, never by the caller.
   * Left out is the same as none, which is refused on a product that requires one. null: not asked here, because the
   * line keeps what it was ordered with (editReservedOrder counts it).
   * Editing an order: more sets for a line that is already on it, counted in its quantity.
   */
  addons?: readonly LineAddons[] | null;
  /** Editing an order: the units left of each set of add-ons already on the line (order_line_addons.n). */
  keep?: readonly { n: number; units: number }[];
};

/** The buyer-chosen amount of a line, and the bounds it was accepted under (order_lines.chosen_*). */
export type ChosenAmount = { amount: number; unit: PriceUnit; min: number; max: number };

/** Placeholder kept in NOT NULL buyer columns of a sealed row. */
export const SEALED = "[sealed]";

export type ReserveOrderInput = {
  id: string;
  /** The market the buyer orders in (core/market.ts): the order keeps its currency, its rate and the amounts as shown. */
  market?: MarketView | null;
  /** Import duties and taxes of the delivery country (core/duties.ts). `expectCents`: what the buyer was shown; another amount is refused. */
  duty?: { terms: DutyTerms; expectCents?: number } | null;
  lines: readonly ReserveLineInput[];
  buyerName: string;
  buyerEmail: string;
  buyerCountry: string;
  buyerAddress?: string | null;
  buyerCity?: string | null;
  buyerPostalCode?: string | null;
  buyerPhone?: string | null;
  buyerNote?: string | null;
  /** Answers to the shop's own checkout questions (core/checkoutParts.ts). Only ever stored sealed. */
  answers?: readonly Answer[] | null;
  ackPayInvoiced?: boolean;
  ackReadPayPage?: boolean;
  ackOptional?: boolean;
  /** The checkout page's language (orders.lang); null or absent reads as the default language. */
  lang?: string | null;
  /** Where it was sold, when not in the online store or by staff in the admin: 'pos', 'storefront' or 'agent' (orders.channel, migrations/0072). */
  channel?: "pos" | "storefront" | "agent" | null;
  /** Take the stock from this location only (core/locations.ts). Left out: from wherever the shop ships from. */
  locationId?: number | null;
  /** SHA-256 hex of the receipt token. The token itself is not stored. */
  receiptSha256?: string | null;
  receiptExpiresAt?: string | null;
  /** Stock stays held for both. Default `reserved`. */
  status?: HoldingStatus;
  /**
   * Discounts already chosen for these lines (core/discounts.ts). Each one is
   * recorded as a redemption in the same batch; a usage limit reached in the
   * meantime aborts the whole order with code "discount".
   */
  discounts?: { id: number; amountCents: number; freeShipping: boolean; title: string; code?: string | null; usageLimit: number | null; oncePerCustomer: boolean }[];
  /**
   * Price reductions that are not discount codes or automatic discounts, such
   * as a subscription's "subscribe and save" (lib/subscriptions.ts). They count
   * towards discount_cents and the order's discount title, with no redemption row.
   */
  extraDiscounts?: { title: string; amountCents: number }[];
  /** The discount may also pay for add-ons: an exchange's credit is money, not a price cut. */
  discountAddons?: boolean;
  /** What a price rule took off each line, by stock key (core/priceRules.ts). Already part of extraDiscounts. */
  lineBreaks?: Record<string, number>;
  /** Blind index of the buyer email, for once-per-customer discounts. */
  emailIdx?: string | null;
  /**
   * When set and greater than zero, the batch refuses to reserve if this
   * email (blind index, or the plain column when unsealed) already holds this
   * many unpaid orders. The count in core/placeOrder.ts stays for the common
   * case; this one runs inside the transaction, so concurrent checkouts cannot
   * all pass it. Aborts with code "email_limit".
   */
  maxOpenOrders?: number | null;
  /**
   * Balances to pay from (core/ledger.ts accounts, in the order to use them), held in the same batch. `extraDueCents`
   * is what the buyer owes on top of the order total (the picked shipping rate, VAT added on top).
   */
  tender?: { accounts: string[]; extraDueCents: number } | null;
  /**
   * The shipping rate the buyer picked and its price (0 with free shipping). `kind` and `rateId` record how it
   * is delivered (migrations/0054); omitted, the order ships to an address as before.
   */
  shipping?: { name: string; quoteCents: number; kind?: "ship" | "pickup" | "locker"; rateId?: number | null; /** The shop's own delivery (core/localDelivery.ts), at the time picked. A time without a place left aborts with code "delivery_time". */ local?: { time: DeliveryTime | null } } | null;
  /** Locker or parcel shop id the buyer typed (locker rates). Sealed with the buyer's details; needs `seal`. */
  locker?: string | null;
  /**
   * Pickup code of a pickup order. Sealed with the buyer's details; its blind index goes to pickup_code_idx,
   * which is unique: a code already in use aborts the batch with StockError code "pickup_code". Needs `seal`.
   */
  pickupCode?: string | null;
  /**
   * The VAT of this order's shape (core/vat.ts), stamped on the row so later
   * rate changes never rewrite receipts. Omitted: untaxed (NULL columns).
   */
  vat?: import('./vat.ts').OrderVat | null;
  /**
   * Paid in two (core/deposits.ts): the percentage of each pre-order line taken now. The amount is worked out here from
   * the exact lines; `expectCents`, what the buyer was shown, must be the same or the order is refused with code "deposit".
   */
  deposit?: { pcts: DepositPcts; expectCents?: number | null } | null;
  /** How the order was sold: 'inclusive' prices contained the tax, 'exclusive' it is added on top. */
  vatMode?: 'inclusive' | 'exclusive' | null;
  /**
   * The rates the order is sold at (core/orderTax.ts). The VAT is then worked out here, from the exact lines and
   * discounts reserved, and `vat` and `vatMode` are not used. Under reverse charge `shipping.quoteCents` is the net price.
   */
  taxTerms?: TaxTerms | null;
  /** The check of the buyer's VAT number (lib/vies.ts), kept as evidence. Never the number itself. */
  vatCheck?: object | null;
  /** A business buyer's company name and VAT number. Sealed with the buyer's details; needs `seal`. */
  company?: string | null;
  /** The company account it is placed for (lib/companies.ts), and the member who placed it. */
  companyId?: string | null;
  /** The company pays later (core/terms.ts). The order is refused when these are not its terms any more, or it is over its limit. */
  termsDays?: number | null;
  /** The buyer's own reference. */
  poNumber?: string | null;
  companyBuyer?: string | null;
  vatId?: string | null;
  /**
   * A tip (core/pwyw.ts), already priced by the caller, with the cap in percent of the goods after discounts that
   * it was priced under. Checked again here against that cap; added to total_cents, never taxed.
   */
  tip?: { cents: number; maxPct: number } | null;
  /**
   * Seal the buyer fields (src/lib/seal.ts). When given, only `[sealed]`
   * placeholders reach the plain columns; the details go into buyer_pii and
   * the email's blind index into buyer_email_idx.
   */
  seal?: { sealer: Sealer; indexer: Indexer };
  /**
   * Statements that belong to this reservation (lib/exchanges.ts), run in the same batch after the stock is taken:
   * all of it happens or none. A guard that trips exchange_guard aborts with code "exchange".
   */
  also?: D1PreparedStatement[];
  /**
   * A buyer's checkout: the ship date each backordered line was shown with, by stock key. A line that would be
   * backordered without the buyer having seen that date aborts the order with code "backorder". Left out (staff
   * orders, exchanges, renewals), any line may backorder.
   */
  seenBackorders?: Record<string, string>;
};

export type ReservedOrder = {
  id: string;
  status: HoldingStatus;
  /** After discounts, plus the tip. */
  totalCents: number;
  tipCents: number;
  subtotalCents: number;
  discountCents: number;
  freeShipping: boolean;
  /** Taken from balances for this order. */
  tenderCents: number;
  lines: Array<{
    slug: string;
    quantity: number;
    unitPriceCents: number;
    lineCents: number;
    variantTitle: string | null;
    chosen: ChosenAmount | null;
    giftCard: boolean;
    /** A bundle line's items, per unit; empty for any other line. */
    components: Component[];
    /** What its add-ons cost in all, on top of lineCents, and which they are (core/addons.ts). */
    addonCents: number;
    addons: ResolvedAddons[];
    /** The product's add-ons these were priced from; null for none. */
    addonsFrom: { addonsRaw?: string; priceUnit: PriceUnit } | null;
  }>;
};

export type ShopStock = {
  /** False when the DB binding is missing or the read failed. */
  known: boolean;
  bySlug: Record<string, number | null>;
  /**
   * The ship date of the keys that can be backordered now (core/backorders.ts). A product with variants also gets an
   * entry under its slug: the earliest of its variants'.
   */
  backorder: Record<string, string>;
};

/**
 * `amount`: a chosen amount was refused; `price_changed`: a product's pay-what-you-want terms moved under the order;
 * `unreachable`: there is stock, but not at locations that ship to the buyer's country.
 */
export type StockErrorCode = "invalid" | "unavailable" | "unreachable" | "discount" | "email_limit" | "amount" | "addons" | "price_changed" | "pickup_code" | "delivery_time" | "exchange" | "balance" | "backorder" | "deposit" | "terms" | "duty";

export class StockError extends Error {
  readonly code: StockErrorCode;
  readonly slug?: string;

  constructor(code: StockErrorCode, message: string, slug?: string) {
    super(message);
    this.name = "StockError";
    this.code = code;
    this.slug = slug;
  }
}

type RuntimeLocals = {
  runtime?: {
    env?: {
      DB?: D1Database;
    };
  };
};

export const DECREMENT_SQL = `UPDATE stock
  SET qty = qty - ?1, updated_at = ?2
  WHERE slug = ?3 AND qty >= ?1`;

/** As DECREMENT_SQL, for a line just written: takes what the line holds (its quantity less the backordered units). */
const DECREMENT_LINE_SQL = `UPDATE stock
  SET qty = qty - (SELECT quantity - backorder_owed FROM order_lines WHERE order_id = ?1 AND slug = ?3), updated_at = ?2
  WHERE slug = ?3 AND qty >= (SELECT quantity - backorder_owed FROM order_lines WHERE order_id = ?1 AND slug = ?3)`;

export const GUARD_SQL = `INSERT INTO stock_write_guard (sentinel, slug) SELECT 1, ?1 WHERE changes() <> 1`;

export function isOrderId(id: string): boolean {
  return ORDER_ID_PATTERN.test(id);
}

export function createOrderId(now = new Date()): string {
  const year = now.getUTCFullYear().toString().padStart(4, "0");
  const month = (now.getUTCMonth() + 1).toString().padStart(2, "0");
  const day = now.getUTCDate().toString().padStart(2, "0");
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${ORDER_PREFIX}-${year}${month}${day}-${suffix}`;
}

export function getDb(locals: RuntimeLocals | undefined | null): D1Database | null {
  const db = locals?.runtime?.env?.DB;
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") return null;
  return db;
}

export function stockLabel(qty: number | null, style: "short" | "long" = "short"): string {
  if (qty === null) return style === "long" ? "Ask — stock unavailable" : "Ask";
  if (qty <= 0) return "Sold out";
  if (qty === 1) return "1 unit remaining";
  return `${qty} units available`;
}

/** Creates a qty-0 stock row for every product that has none (idempotent). */
export async function ensureStockRows(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO stock (slug, qty) SELECT slug, 0 FROM products`),
    db.prepare(`INSERT OR IGNORE INTO stock (slug, qty) SELECT product_slug || ':' || id, 0 FROM product_variants`),
  ]);
}

/** What is available by stock key. A bundle's figure is what its items allow (core/bundles.ts). */
export async function readAllStock(db: D1Database): Promise<Record<string, number>> {
  const [result, bundles] = await Promise.all([
    db.prepare(`SELECT slug, qty FROM stock`).all<{ slug: string; qty: number }>(),
    db.prepare(BUNDLE_STOCK_SQL).all<{ slug: string; qty: number }>(),
  ]);
  const out: Record<string, number> = {};
  for (const row of [...(result.results ?? []), ...(bundles.results ?? [])]) {
    out[row.slug] = row.qty;
  }
  return out;
}

export async function readStock(db: D1Database, slug: string): Promise<number | null> {
  const row = await db.prepare(`SELECT qty FROM stock WHERE slug = ?1`).bind(slug).first<{ qty: number }>();
  return row ? row.qty : null;
}

/**
 * Shop pages: stock for these products, by stock key. A product with variants
 * also gets an entry under its slug: the sum of its variants (null if any
 * variant's stock is unknown). Fewer than the smallest order (core/quantityRules.ts)
 * reads as sold out, unless the item is on backorder. A failed read shows every key as unknown.
 */
export async function readShopStock(db: D1Database | null, products: readonly (Pick<Product, "slug" | "variants" | "kind" | "bundle"> & Partial<QuantitySetting>)[]): Promise<ShopStock> {
  const keys = (p: Pick<Product, "slug" | "variants">) => (p.variants?.length ? [p.slug, ...purchaseKeys(p)] : [p.slug]);
  const unknown = (): ShopStock => ({ known: false, bySlug: Object.fromEntries(products.flatMap(keys).map((k) => [k, null])), backorder: {} });
  if (!db) return unknown();
  try {
    const rows = await readAllStock(db);
    const { results } = await db.prepare(`SELECT slug, backorder_date FROM stock WHERE backorder_date IS NOT NULL`).all<{ slug: string; backorder_date: string }>();
    const dates: Record<string, string> = {};
    const day = today();
    for (const r of results ?? []) if (r.backorder_date >= day) dates[r.slug] = r.backorder_date;
    const backorder: Record<string, string> = {};
    for (const p of products) {
      if (!canBackorder(p)) continue;
      for (const key of purchaseKeys(p)) {
        if (!dates[key]) continue;
        backorder[key] = dates[key];
        if (key !== p.slug && (!backorder[p.slug] || dates[key] < backorder[p.slug])) backorder[p.slug] = dates[key];
      }
    }
    const has = (k: string) => Object.prototype.hasOwnProperty.call(rows, k);
    const left = (p: (typeof products)[number], k: string) => (!has(k) ? null : backorder[k] ? rows[k] : buyableStock(p, rows[k]));
    const bySlug: Record<string, number | null> = {};
    for (const p of products) {
      if (!p.variants?.length) { bySlug[p.slug] = left(p, p.slug); continue; }
      let sum: number | null = 0;
      for (const v of p.variants) {
        const q = left(p, v.key);
        bySlug[v.key] = q;
        sum = q === null || sum === null ? null : sum + q;
      }
      bySlug[p.slug] = sum;
    }
    return { known: true, bySlug, backorder };
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    console.warn(`Stock read failed; showing stock as unavailable: ${message}`);
    return unknown();
  }
}

function cleanField(value: string, label: string, max: number): string {
  const cleaned = value.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > max) {
    throw new StockError("invalid", `${label} is required.`);
  }
  return cleaned;
}

function optionalField(value: string | null | undefined, label: string, max: number): string | null {
  if (value == null) return null;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  if (cleaned.length > max) throw new StockError("invalid", `${label} is too long.`);
  return cleaned;
}

/**
 * Prices these lines from the products table. `recorded` names lines on an order whose quantity does not go up: a bundle
 * among them keeps the items it recorded, so whether the bundle can be sold today is not asked.
 */
export async function pricedLines(db: D1Database, lines: readonly ReserveLineInput[], recorded?: ReadonlySet<string>): Promise<ReservedOrder["lines"]> {
  if (lines.length === 0) throw new StockError("invalid", "An order needs at least one line.");
  const products = await getProducts(db, lines.map((l) => l.slug));
  const seen = new Set<string>();
  return lines.map((line) => {
    const product = products.get(splitKey(line.slug).slug);
    // Archived products can't be ordered; drafts only by staff (admin orders).
    if (!product || product.status === "archived") throw new StockError("invalid", `Unknown product: ${line.slug}`);
    // A product with variants sells only through them; one without, only under its slug.
    const item = resolveKey(product, line.slug);
    if (!item) throw new StockError("invalid", `Unknown variant: ${line.slug}`);
    if (seen.has(item.key)) throw new StockError("invalid", `Duplicate line: ${line.slug}`);
    seen.add(item.key);
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > mostOf(product)) {
      throw new StockError("invalid", `Quantity for ${line.slug} must be a whole number from 1 to ${mostOf(product)}.`);
    }
    if (product.bundle && !product.bundle.sellable && !recorded?.has(item.key)) {
      throw new StockError("unavailable", `${product.name} can’t be sold right now: one of its items is not active or no longer fits a bundle.`, item.key);
    }
    const extras = line.addons === null ? { ok: true as const, cents: 0, addons: [] } : resolveLine(product, line.quantity, line.addons ?? []);
    if (!extras.ok) throw new StockError("addons", extras.error, item.key);
    // A gift card has none, whatever was set up before it became one, so there is nothing to guard.
    const added = { addonCents: extras.cents, addons: extras.addons, addonsFrom: line.addons === null || product.giftCard ? null : { addonsRaw: product.addonsRaw, priceUnit: product.priceUnit } };
    const components: Component[] = product.bundle?.items.map((i) => ({ slug: i.key, quantity: i.quantity, name: i.name })) ?? [];
    // The buyer's own price: only for a pay-what-you-want product, only inside its terms. Never trusted from the
    // caller: an amount on a fixed-price line is refused, not ignored.
    if (line.amount !== undefined) {
      const priced = chosenPrice(product, item.key, line.amount);
      if (!priced.ok) throw new StockError("amount", priced.error, item.key);
      return {
        slug: item.key,
        quantity: line.quantity,
        unitPriceCents: priced.unitCents,
        lineCents: priced.unitCents * line.quantity,
        variantTitle: item.title,
        chosen: priced.chosen,
        giftCard: !!product.giftCard,
        components,
        ...added,
      };
    }
    return {
      slug: item.key,
      quantity: line.quantity,
      unitPriceCents: item.priceCents,
      lineCents: item.priceCents * line.quantity,
      variantTitle: item.title,
      chosen: null,
      giftCard: !!product.giftCard,
      components,
      ...added,
    };
  });
}

function readGuardFailure(error: unknown): { failed: boolean; slug?: string } {
  const message = error instanceof Error ? error.message : String(error);
  const failed = message.includes("sentinel = 0") || message.includes("out_of_stock:");
  const match = /out_of_stock:([a-z0-9-]+(?::[a-f0-9]{8})?)/.exec(message);
  const slug = match?.[1] && match[1] !== "unknown" ? match[1] : undefined;
  return { failed, slug };
}

export async function reserveOrder(db: D1Database, input: ReserveOrderInput): Promise<ReservedOrder> {
  if (!isOrderId(input.id)) {
    throw new StockError("invalid", `Order id must look like ${ORDER_PREFIX}-YYYYMMDD-xxxxxxxx.`);
  }
  const status = input.status ?? "reserved";
  if (!HOLDING_STATUSES.includes(status)) {
    throw new StockError("invalid", "A new order can only be reserved or awaiting payment.");
  }
  // A counter sale may have no name and no email: they stay empty (sealed like any other), never made up.
  const counter = input.channel === "pos";
  if (counter && !input.seal) throw new StockError("invalid", "A counter sale needs the customer-data keys.");
  const buyerName = counter && !input.buyerName ? "" : cleanField(input.buyerName, "Name", 200);
  const buyerEmail = counter && !input.buyerEmail ? "" : cleanField(input.buyerEmail, "Email", 320);
  if (counter && !buyerEmail && (input.discounts ?? []).some((d) => d.oncePerCustomer)) {
    throw new StockError("discount", "A once-per-customer discount needs the customer's email.");
  }
  if (!(counter && !buyerEmail) && (!buyerEmail.includes("@") || buyerEmail.includes(" "))) {
    throw new StockError("invalid", "Email is required.");
  }
  const buyerCountry = cleanField(input.buyerCountry, "Shipping country", 80);
  const buyerAddress = optionalField(input.buyerAddress, "Address", 300);
  const buyerCity = optionalField(input.buyerCity, "City", 80);
  const buyerPostalCode = optionalField(input.buyerPostalCode, "Postal code", 20);
  const buyerPhone = optionalField(input.buyerPhone, "Phone", 40);
  const buyerNote = optionalField(input.buyerNote, "Note", 1000);
  const locationId = input.locationId ?? null;
  if (locationId !== null && !(await db.prepare("SELECT 1 FROM stock_locations WHERE id = ?1 AND active = 1").bind(locationId).first())) {
    throw new StockError("invalid", "That location is not active.");
  }
  const lines = await pricedLines(db, input.lines);
  const goodsCents = lines.reduce((sum, line) => sum + line.lineCents, 0);
  const subtotalCents = goodsCents + lines.reduce((sum, line) => sum + line.addonCents, 0);
  const discounts = input.discounts ?? [];
  const extra = (input.extraDiscounts ?? []).filter((d) => d.amountCents > 0);
  // Add-ons are never discounted (core/addons.ts).
  const discountCents = Math.min(input.discountAddons ? subtotalCents : goodsCents, [...discounts, ...extra].reduce((n, d) => n + Math.max(0, Math.floor(d.amountCents)), 0));
  // The tip was priced by the caller (core/placeOrder.ts); it must still fit the cap on these exact goods.
  const tip = input.tip ?? null;
  const tipCents = tip ? tip.cents : 0;
  if (tip) {
    if (!Number.isSafeInteger(tip.maxPct) || tip.maxPct < TIP_PERCENT_RANGE[0] || tip.maxPct > TIP_PERCENT_RANGE[1]) throw new StockError("invalid", "Bad tip cap.");
    if (!Number.isSafeInteger(tip.cents) || tip.cents < 0 || tip.cents > tipCap(subtotalCents - discountCents, tip.maxPct)) throw new StockError("amount", "That tip is above what this shop takes.");
  }
  const terms = input.taxTerms && input.taxTerms.mode !== 'off' ? input.taxTerms : null;
  const tax = terms && orderTax(terms, lines.map((l) => ({ slug: l.slug, cents: l.giftCard ? 0 : l.lineCents, breakCents: input.lineBreaks?.[l.slug] ?? 0, extraCents: l.addonCents })),
    discountCents, Math.max(0, Math.round(input.shipping?.quoteCents ?? 0)));
  const dutyTax = terms ?? NO_TAX;
  const dutyCents = input.duty ? dutyOf(input.duty.terms, netsOf(dutyTax, tax ?? orderTax(dutyTax, lines.map((l) => ({ slug: l.slug, cents: l.giftCard ? 0 : l.lineCents, breakCents: input.lineBreaks?.[l.slug] ?? 0, extraCents: l.addonCents })), discountCents, Math.max(0, Math.round(input.shipping?.quoteCents ?? 0))))).cents : 0;
  if (input.duty?.expectCents !== undefined && input.duty.expectCents !== dutyCents) throw new StockError("duty", "Import duties and taxes changed.");
  const totalCents = subtotalCents - discountCents - (tax?.reliefCents ?? 0) + tipCents + dutyCents;
  // What each line cost the buyer, VAT included: the deposit is a part of that.
  const deposit = input.deposit
    ? depositCents(orderTax(terms ?? NO_TAX, lines.map((l) => ({ slug: l.slug, cents: l.lineCents, breakCents: input.lineBreaks?.[l.slug] ?? 0, extraCents: l.addonCents })), discountCents, 0).lines, input.deposit.pcts)
    : null;
  if (input.deposit && (deposit === null || (input.deposit.expectCents != null && input.deposit.expectCents !== deposit))) {
    throw new StockError("deposit", deposit === null ? "These items are paid at once: a deposit isn’t offered for them." : "The deposit changed.");
  }
  const freeShipping = discounts.some((d) => d.freeShipping);
  // What the order got, one row per discount, adding up to discountCents.
  const discountRows = capDiscounts([
    ...extra.map((d) => ({ id: null, title: d.title, code: null, amountCents: d.amountCents, freeShipping: false })),
    ...discounts.map((d) => ({ id: d.id, title: d.title, code: d.code ?? null, amountCents: d.amountCents, freeShipping: d.freeShipping })),
  ], discountCents);
  const discountTitle = [...extra, ...discounts].filter((d) => d.amountCents > 0).map((d) => d.title).join(", ").slice(0, 200) || null;
  const now = new Date().toISOString();

  const locker = optionalField(input.locker, "Locker or parcel shop", 64);
  const pickupCode = input.pickupCode ?? null;
  const shippingKind = input.shipping?.kind ?? "ship";
  // A locker id or a pickup code is buyer data: it is only ever stored sealed.
  if ((locker || pickupCode) && !input.seal) throw new StockError("invalid", "A locker id or pickup code needs the customer-data keys.");
  const company = optionalField(input.company, "Company", 200);
  const vatId = optionalField(input.vatId, "VAT number", 40);
  if (input.answers?.length && !input.seal) throw new StockError("invalid", "Answers need the customer-data keys.");
  if ((company || vatId) && !input.seal) throw new StockError("invalid", "A company or VAT number needs the customer-data keys.");
  if (pickupCode && !/^[A-Z0-9]{4,12}$/.test(pickupCode)) throw new StockError("invalid", "Bad pickup code.");

  let pii: string | null = null;
  let emailIdx: string | null = null;
  let pickupIdx: string | null = null;
  let plain = { buyerName, buyerEmail, buyerAddress, buyerCity, buyerPostalCode, buyerPhone, buyerNote };
  if (input.seal) {
    pii = await seal(
      input.seal.sealer,
      {
        name: buyerName, email: buyerEmail, address: buyerAddress, city: buyerCity, postalCode: buyerPostalCode, phone: buyerPhone, note: buyerNote,
        ...(locker ? { locker } : {}), ...(pickupCode ? { pickupCode } : {}),
        ...(company ? { company } : {}), ...(vatId ? { vatId } : {}),
        ...(input.answers?.length ? { answers: input.answers } : {}),
      },
      rowAad("orders", input.id),
    );
    // No email, no index: walk-in buyers must never look like one customer.
    emailIdx = buyerEmail ? await input.seal.indexer(buyerEmail) : null;
    if (pickupCode) pickupIdx = await input.seal.indexer(`pickup:${pickupCode}`);
    plain = { buyerName: SEALED, buyerEmail: SEALED, buyerAddress: null, buyerCity: null, buyerPostalCode: null, buyerPhone: null, buyerNote: null };
  }

  // A balance pays part or all of it (core/ledger.ts). Read here; the database refuses the hold if it was spent meanwhile.
  let parts: TenderPart[] = [];
  if (input.tender) {
    const balances: TenderPart[] = [];
    for (const account of input.tender.accounts) balances.push({ account, cents: await balanceOf(db, account, CURRENCY) });
    parts = planTender(balances, deposit ?? totalCents + Math.max(0, Math.round(input.tender.extraDueCents)));
  }

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO orders (
           id, status, currency, total_cents,
           buyer_name, buyer_email, buyer_country,
           buyer_address, buyer_city, buyer_postal_code, buyer_phone, buyer_note,
           ack_pay_invoiced, ack_read_pay_page, ack_optional,
           created_at, updated_at, receipt_sha256, receipt_expires_at,
           buyer_pii, buyer_email_idx, subtotal_cents, discount_cents, discount_title, free_shipping, shipping_rate, shipping_quote_cents,
            vat_rate_bps, vat_cents, vat_mode, tip_cents, tip_max_pct, shipping_kind, shipping_rate_id, pickup_code_idx, lang, discount_lines, channel, stock_location_id, ship_country
         ) VALUES (?1, ?2, ?20, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15, ?16, ?17, ?18, ?19, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39)`,
      )
      .bind(
        input.id,
        status,
        totalCents,
        plain.buyerName,
        plain.buyerEmail,
        buyerCountry,
        plain.buyerAddress,
        plain.buyerCity,
        plain.buyerPostalCode,
        plain.buyerPhone,
        plain.buyerNote,
        input.ackPayInvoiced ? 1 : 0,
        input.ackReadPayPage ? 1 : 0,
        input.ackOptional ? 1 : 0,
        now,
        input.receiptSha256 ?? null,
        input.receiptExpiresAt ?? null,
        pii,
        emailIdx,
        CURRENCY,
        subtotalCents,
        discountCents,
        discountTitle,
        freeShipping ? 1 : 0,
        input.shipping?.name ?? null,
        input.shipping ? Math.max(0, Math.round(input.shipping.quoteCents)) : null,
        (tax ?? input.vat)?.rateBps ?? null,
        (tax ?? input.vat)?.vatCents ?? null,
        input.vat && input.vat.rateBps > 0 ? input.vatMode ?? null : null,
        tipCents,
        tip ? tip.maxPct : null,
        shippingKind,
        input.shipping?.rateId ?? null,
        pickupIdx,
        input.lang && /^[a-z]{2}$/.test(input.lang) ? input.lang : null,
        discountRows.length ? JSON.stringify(discountRows) : null,
        input.channel ?? null,
        locationId,
        countryCode(buyerCountry),
      ),
  ];

  // The per-email cap, inside the same transaction as the insert: a plain count
  // before the batch lets concurrent checkouts from many IPs all pass. Aborts
  // through order_email_guard (migrations/0019) before any row is written.
  if (input.maxOpenOrders && input.maxOpenOrders > 0) {
    const openIdx = input.emailIdx ?? emailIdx;
    if (openIdx || buyerEmail) {
      statements.unshift(
        db
          .prepare(
            `INSERT INTO order_email_guard (sentinel)
             SELECT 1 WHERE (SELECT COUNT(*) FROM orders
                 WHERE (buyer_email_idx = ?1 OR buyer_email = ?2 COLLATE NOCASE)
                   AND status IN ('reserved', 'awaiting_payment')) >= ?3`,
          )
          .bind(openIdx, buyerEmail, input.maxOpenOrders),
      );
    }
  }

  // Each discount used: a redemption, inserted only while its limits allow.
  const buyerIdx = input.emailIdx ?? emailIdx;
  for (const d of discounts) {
    statements.push(
      db.prepare(
        `INSERT INTO discount_redemptions (discount_id, order_id, email_idx, amount_cents, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5
         WHERE (?6 IS NULL OR (SELECT COUNT(*) FROM discount_redemptions r JOIN orders o ON o.id = r.order_id
                               WHERE r.discount_id = ?1 AND o.status NOT IN ('cancelled', 'expired')) < ?6)
           AND (?7 = 0 OR ?3 IS NULL OR NOT EXISTS (SELECT 1 FROM discount_redemptions r JOIN orders o ON o.id = r.order_id
                               WHERE r.discount_id = ?1 AND r.email_idx = ?3 AND o.status NOT IN ('cancelled', 'expired')))`,
      ).bind(d.id, input.id, buyerIdx, Math.max(0, Math.floor(d.amountCents)), Date.now(), d.usageLimit, d.oncePerCustomer ? 1 : 0),
      db.prepare(`INSERT INTO discount_guard (sentinel) SELECT 1 WHERE changes() <> 1`),
    );
  }

  // The trigger orders_delivery_time_full (migrations/0094) refuses a time that has no place left.
  const own = input.shipping?.local;
  if (own) statements.push(db.prepare("UPDATE orders SET local_delivery = ?2 WHERE id = ?1").bind(input.id, storedTime(own.time)));

  let addonRows = 0;
  for (const line of lines) {
    statements.push(insertLine(db, input.id, line, input.lineBreaks?.[line.slug] ?? 0, undefined, locationId));
    if (line.addonsFrom) statements.push(addonGuard(db, splitKey(line.slug).slug, line.addonsFrom));
    for (const a of line.addons) statements.push(insertAddonRow(db, input.id, await sealedAddons(input.seal ?? null, input.id, ++addonRows, line.slug, a)));
    if (input.seenBackorders) statements.push(backorderGuard(db, input.id, line.slug, input.seenBackorders[line.slug] ?? null));
    // The product's terms are read before this batch. If staff changed them meanwhile (turned pay what you want
    // off, raised the minimum, lowered the maximum, switched the price unit), the whole order rolls back.
    if (line.chosen) statements.push(pwywGuard(db, line.slug, line.chosen));
    // Likewise a bundle edited meanwhile: the order holds what the buyer saw, or nothing.
    if (line.components.length) statements.push(bundleGuard(db, line.slug, line.components), ...componentStatements(db, input.id, line.slug, line.components));
  }

  statements.push(...takeAllStock(db, input.id, lines, now, locationId));
  // After the stock guards, which read changes().
  statements.push(...holdStatements(db, input.id, CURRENCY, parts, Date.now()));
  if (terms && tax) statements.push(...taxStatements(db, input.id, terms, tax));
  if (input.duty) statements.push(db.prepare("UPDATE orders SET duty_cents = ?2, duty_terms = ?3 WHERE id = ?1").bind(input.id, dutyCents, JSON.stringify(input.duty.terms)));
  if (input.market) {
    const basket = lines.map((l) => ({ unitCents: l.unitPriceCents, quantity: l.quantity, extras: l.addons }));
    const m = forLines(input.market, basket), shippingCents = Math.max(0, Math.round(input.shipping?.quoteCents ?? 0)), addedCents = terms && tax ? vatOnTop(terms, tax) : 0;
    sumsShown(m, { lines: basket, discountCents, reliefCents: tax?.reliefCents ?? 0, tipCents, dutyCents, shippingCents, addedCents });
    const due = totalCents + shippingCents + addedCents;
    if (deposit !== null) partShown(m, due, deposit);
    partShown(m, deposit ?? due, parts.reduce((n, p) => n + p.cents, 0));
    const seen = m.currency === CURRENCY ? null : orderMoney(m);
    statements.push(db.prepare("UPDATE orders SET market_id = ?2, buyer_currency = ?3, buyer_rate = ?4, buyer_shown = ?5 WHERE id = ?1").bind(input.id, input.market.id, seen?.currency ?? null, seen?.rate ?? null, seen?.shown ?? null));
  }
  if (deposit !== null) {
    statements.push(
      db.prepare("UPDATE orders SET deposit_cents = ?2, balance_open = 1 WHERE id = ?1").bind(input.id, deposit),
      db.prepare("INSERT INTO order_balances (order_id, pcts) VALUES (?1, ?2)").bind(input.id, JSON.stringify(input.deposit!.pcts)),
    );
  }
  if (input.companyId) {
    statements.push(db.prepare("UPDATE orders SET company_id = ?2 WHERE id = ?1").bind(input.id, input.companyId));
    // Listed in the buyer's account by the account itself, whatever email they typed.
    if (input.companyBuyer) statements.push(db.prepare("INSERT INTO cms_order_meta (order_id, customer_id, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(order_id) DO UPDATE SET customer_id = excluded.customer_id").bind(input.id, input.companyBuyer, Date.now()));
  }
  if (input.poNumber) statements.push(db.prepare("UPDATE orders SET po_number = ?2 WHERE id = ?1").bind(input.id, input.poNumber));
  if (input.companyId && input.termsDays) statements.push(db.prepare("UPDATE orders SET terms_days = ?2 WHERE id = ?1").bind(input.id, input.termsDays), termsGuard(db, input.companyId, input.termsDays, Date.now()));
  if (input.vatCheck) statements.push(db.prepare("UPDATE orders SET vat_check = ?2 WHERE id = ?1").bind(input.id, JSON.stringify(input.vatCheck)));
  statements.push(...(input.also ?? []));
  // Last, after the guards that read changes(): cached storefront pages show the new stock at once.
  statements.push(htmlCacheBump(db));

  try {
    await db.batch(statements);
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    if (message.includes("terms_refused")) {
      throw new StockError("terms", "The company's payment terms changed, or this order goes over its limit.");
    }
    if (message.includes("ledger_insufficient")) {
      throw new StockError("balance", "The balance changed while the order was sent.");
    }
    if (message.includes("discount_unavailable")) {
      throw new StockError("discount", "This discount is no longer available.");
    }
    if (message.includes("delivery_time_full")) {
      throw new StockError("delivery_time", "This delivery time is full.");
    }
    if (message.includes("pickup_code_idx")) {
      throw new StockError("pickup_code", "This pickup code is already in use.");
    }
    if (message.includes("too_many_open_orders")) {
      throw new StockError("email_limit", "This email already holds the maximum number of unpaid orders.");
    }
    if (message.includes("exchange_conflict")) {
      throw new StockError("exchange", "The order changed meanwhile.");
    }
    if (message.includes("addons_changed")) {
      throw new StockError("price_changed", "The extras of an item changed while the order was sent.");
    }
    if (message.includes("bundle_changed")) {
      throw new StockError("price_changed", "The contents of a bundle changed while the order was sent.");
    }
    if (message.includes("pwyw_changed")) {
      throw new StockError("price_changed", "The price terms of an item changed while the order was sent.");
    }
    const moved = /backorder_changed:([a-z0-9-]+(?::[a-f0-9]{8})?)/.exec(message);
    if (moved) {
      throw new StockError("backorder", "An item is on backorder now, or its ship date changed.", moved[1]);
    }
    const guard = readGuardFailure(error);
    if (guard.failed) {
      const slug = lineOf(lines, guard.slug);
      if (locationId === null) {
        const far = await unreachableLine(db, lines, buyerCountry, shippingKind === "pickup").catch(() => null);
        if (far) throw new StockError("unreachable", `No location that ships to ${buyerCountry} has enough of ${far} in stock.`, far);
      }
      throw new StockError("unavailable", "Not enough stock to reserve this order.", slug);
    }
    throw error;
  }

  return { id: input.id, status, totalCents, tipCents, subtotalCents, discountCents, freeShipping, lines, tenderCents: parts.reduce((n, x) => n + x.cents, 0) };
}

/** The line a short stock key belongs to: the key's own, or the bundle that holds it. */
function lineOf(lines: ReadonlyArray<{ slug: string; components: Component[] }>, key: string | undefined): string | undefined {
  return lines.find((l) => l.slug === key)?.slug ?? lines.find((l) => l.components.some((c) => c.slug === key))?.slug ?? key;
}

/** After short stock: the first line the shop has enough of, but not where it can ship to this buyer. Null in a shop without locations. */
async function unreachableLine(db: D1Database, lines: ReservedOrder["lines"], country: string, pickup: boolean): Promise<string | null> {
  const near = await stockForCountry(db, country, pickup);
  if (!near) return null;
  const { results } = await db.prepare(`SELECT slug, qty FROM stock`).all<{ slug: string; qty: number }>();
  const all = new Map((results ?? []).map((r) => [r.slug, r.qty]));
  const need = new Map<string, number>();
  for (const s of lines.flatMap((l) => lineStock(l))) need.set(s.slug, (need.get(s.slug) ?? 0) + s.quantity);
  const short = [...need].filter(([slug, n]) => (near[slug] ?? 0) < n);
  // Something is short everywhere: that is what to say.
  if (!short.length || short.some(([slug, n]) => (all.get(slug) ?? 0) < n)) return null;
  return lineOf(lines, short[0][0]) ?? null;
}

/**
 * After an edit or a reopening was refused for stock: there is enough, but not where it can ship to the buyer. Null when
 * it is short everywhere, or the shop has no locations. `failed` is the line that was refused and `items` the stock it
 * takes: another line of the order may be short on purpose, waiting on backorder.
 */
async function farFromOrder(db: D1Database, orderId: string, need: ReadonlyMap<string, number>, failed: string, items: readonly string[]): Promise<StockError | null> {
  const around = await stockAroundOrder(db, orderId);
  const short = items.map((slug) => [slug, need.get(slug) ?? 0] as const).filter(([slug, n]) => (around.get(slug)?.near ?? 0) < n);
  if (!short.length || short.some(([slug, n]) => (around.get(slug)?.all ?? 0) < n)) return null;
  const to = (await db.prepare("SELECT buyer_country AS country FROM orders WHERE id = ?1").bind(orderId).first<{ country: string | null }>())?.country;
  return new StockError("unreachable", `No location that ships to ${to || "the buyer's country"} has enough of ${failed} in stock. Nothing was changed.`, failed);
}

/**
 * Takes the stock of the lines just written: each decrement is followed by its guard, which reads changes(). A short
 * item of a bundle is reported as the bundle's line, which is what the buyer has in the cart. Lines of their own go
 * first: their backordered units were worked out from the stock as it was, and a bundle only takes what is left.
 * `at`: the one location the order is sold from (it never backorders).
 */
function takeAllStock(db: D1Database, orderId: string, lines: ReadonlyArray<{ slug: string; quantity: number; components: Component[] }>, now: string, at: number | null): D1PreparedStatement[] {
  if (at !== null) return lines.flatMap((l) => lineStock(l)).flatMap((s) => takeAt(db, orderId, s.slug, s.quantity, at));
  const own = lines.filter((l) => !l.components.length).flatMap((l) => [
    db.prepare(DECREMENT_LINE_SQL).bind(orderId, now, l.slug),
    db.prepare(GUARD_SQL).bind(l.slug),
  ]);
  const bundled = lines.filter((l) => l.components.length).flatMap((line) => lineStock(line).flatMap((s) => [
    db.prepare(DECREMENT_SQL).bind(s.quantity, now, s.slug),
    db.prepare(GUARD_SQL).bind(line.slug),
  ]));
  return [forOrder(db, orderId, true), ...own, ...bundled, orderDone(db)];
}

/**
 * Gives back all the stock an order's lines hold, bundle items included; backordered units
 * were never taken, so they aren't given back, and neither are units a return already dealt with (put back in stock
 * then, or left out of it on purpose). `onlyAfterChange`: the statement before it
 * claimed the order (changes() = 1), so this runs once. Put forOrder before (and before that claim) and orderDone after it.
 */
export function restockOrder(db: D1Database, orderId: string, now: string, onlyAfterChange = false): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE stock
       SET qty = qty + (SELECT SUM(v.per_unit * (l.quantity - ${returnedSql("l")})) FROM order_line_stock v JOIN order_lines l ON l.order_id = v.order_id AND l.slug = v.line_slug
               WHERE v.order_id = ?1 AND v.slug = stock.slug)
             - COALESCE((SELECT ${waitingSql("l")} FROM order_lines l WHERE l.order_id = ?1 AND l.slug = stock.slug), 0),
           updated_at = ?2
       WHERE ${onlyAfterChange ? "changes() = 1 AND " : ""}slug IN (SELECT slug FROM order_line_stock WHERE order_id = ?1)`,
    )
    .bind(orderId, now);
}

/** What an edited line already had: kept even if the item no longer takes backorders. */
type KeptBackorder = { qty: number; owed: number; date: string | null };

/**
 * One order line, written before its stock is taken. The backordered units are worked out here, inside the batch:
 * what the stock row can't cover, when the item takes backorders (or the line already had them). Never for a bundle or
 * an order sold at one location (`at`), nor when no location ships to the buyer: that stock could never come.
 */
function insertLine(db: D1Database, orderId: string, line: ReservedOrder["lines"][number], breakCents = 0, kept?: KeptBackorder, at: number | null = null): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO order_lines (order_id, slug, quantity, unit_price_cents, line_cents, variant_title, chosen_amount, chosen_unit, chosen_min, chosen_max, gift_card, break_cents,
         addon_cents, backorder_qty, backorder_owed, backorder_date)
       WITH setting(day) AS (
         SELECT (SELECT s.backorder_date FROM stock s JOIN products p ON p.slug = ?13
                  WHERE s.slug = ?2 AND s.backorder_date >= ?14 AND p.kind = 'physical' AND ${reachesSql("?1")})
       ), short(n, day) AS (
         SELECT MAX(0, MIN(?3 - ${availableSql("?1", "?2")}, CASE WHEN day IS NULL THEN ?16 ELSE ?3 END)), day FROM setting
       )
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?18,
         MAX(n, MIN(?15, ?3)), n,
         CASE WHEN MAX(n, MIN(?15, ?3)) = 0 THEN NULL
              WHEN n > ?16 AND day IS NOT NULL THEN MAX(day, COALESCE(?17, day))
              ELSE COALESCE(?17, day) END
         FROM short`,
    )
    .bind(orderId, line.slug, line.quantity, line.unitPriceCents, line.lineCents, line.variantTitle,
      line.chosen?.amount ?? null, line.chosen?.unit ?? null, line.chosen?.min ?? null, line.chosen?.max ?? null, line.giftCard ? 1 : 0, breakCents,
      line.components.length || at !== null ? "" : splitKey(line.slug).slug, today(), kept?.qty ?? 0, kept?.owed ?? 0, kept?.date ?? null, line.addonCents);
}

/** A set of answers as it is stored: what the buyer typed only sealed. `n` numbers the rows of one order. */
export async function sealedAddons(keys: { sealer: Sealer } | null, orderId: string, n: number, slug: string, a: ResolvedAddons) {
  const typed = Object.keys(a.texts).length > 0;
  if (typed && !keys) throw new StockError("invalid", "A typed extra needs the customer-data keys.");
  return { n, line_slug: slug, units: a.units, unitCents: a.unitCents, items: a.items, pii: typed ? await seal(keys!.sealer, { texts: a.texts }, rowAad(ADDON_TABLE, addonRowId(orderId, n))) : null };
}

/** Aborts the batch (backorder_guard, migrations/0069) when the line is backordered and the buyer saw another date, or none. */
function backorderGuard(db: D1Database, orderId: string, key: string, seen: string | null): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO backorder_guard (sentinel, slug) SELECT 1, ?2
        WHERE EXISTS (SELECT 1 FROM order_lines WHERE order_id = ?1 AND slug = ?2 AND backorder_owed > 0 AND backorder_date IS NOT ?3)`,
    )
    .bind(orderId, key, seen);
}

/** Aborts the batch (pwyw_guard, migrations/0055) unless the product still takes this amount on these terms. */
function pwywGuard(db: D1Database, key: string, c: ChosenAmount): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO pwyw_guard (sentinel) SELECT 1 WHERE NOT EXISTS (
         SELECT 1 FROM products WHERE slug = ?1 AND pwyw = 1 AND price_unit = ?2
           AND MAX(1, price_cents) <= ?3 AND COALESCE(pwyw_max, ?4) >= ?3
           AND (options = '[]' OR NOT EXISTS (SELECT 1 FROM product_variants WHERE product_slug = ?1)))`,
    )
    .bind(splitKey(key).slug, c.unit, c.amount, PWYW_HARD_MAX[c.unit]);
}

export async function restoreOrder(
  db: D1Database,
  orderId: string,
  nextStatus: ReleaseStatus,
): Promise<{ restored: boolean }> {
  if (!isOrderId(orderId)) {
    throw new StockError("invalid", `Order id must look like ${ORDER_PREFIX}-YYYYMMDD-xxxxxxxx.`);
  }
  if (!RELEASE_STATUSES.includes(nextStatus)) {
    throw new StockError("invalid", "Stock is restored only when the order is cancelled or expired.");
  }
  const now = new Date().toISOString();
  const results = await db.batch([
    // What a balance paid goes back, while the order is still unpaid (core/ledger.ts).
    releaseStatement(db, orderId, Date.now()),
    forOrder(db, orderId),
    db
      .prepare(
        `UPDATE orders
         SET status = ?1, updated_at = ?2
         WHERE id = ?3 AND status IN ('reserved', 'awaiting_payment')
         RETURNING id`,
      )
      .bind(nextStatus, now, orderId),
    restockOrder(db, orderId, now, true),
    orderDone(db),
    htmlCacheBump(db),
    fillStatement(db),
  ]);

  const restored = (results[2]?.results?.length ?? 0) === 1;
  return { restored };
}

/**
 * The way back from `restoreOrder` for an order that expired unpaid: expired → awaiting_payment, and the stock its lines
 * held is taken again, in one batch. Short stock (or an order that moved on meanwhile) rolls everything back.
 * Backordered units were never taken, so they are not taken here either. `releaseAt` is when the every-minute job closes
 * the order again if no new invoice follows (null: only when staff do). `pii`: the buyer's details sealed again, when
 * the shipping details were already erased and staff typed them in. lib/reopen.ts decides which orders may come back.
 */
export async function reopenExpiredOrder(
  db: D1Database,
  orderId: string,
  opts: { releaseAt: number | null; pii?: string | null },
): Promise<void> {
  if (!isOrderId(orderId)) throw new StockError("invalid", "Unknown order.");
  const now = new Date().toISOString();
  const { results: held } = await db
    .prepare(
      `SELECT v.slug, SUM(v.units) - COALESCE((SELECT l.backorder_owed FROM order_lines l WHERE l.order_id = ?1 AND l.slug = v.slug), 0) AS units
         FROM order_line_stock v WHERE v.order_id = ?1 GROUP BY v.slug`,
    )
    .bind(orderId)
    .all<{ slug: string; units: number }>();
  const statements: D1PreparedStatement[] = [
    db
      .prepare(`UPDATE orders SET status = 'awaiting_payment', updated_at = ?2, buyer_pii = COALESCE(?3, buyer_pii) WHERE id = ?1 AND status = 'expired'`)
      .bind(orderId, now, opts.pii ?? null),
    // Not expired any more (a second click): nothing below may run.
    db.prepare(GUARD_SQL).bind("order-moved-on"),
  ];
  const at = await orderLocation(db, orderId);
  if (at === null) statements.push(forOrder(db, orderId, true));
  for (const s of held ?? []) {
    if (s.units > 0 && at !== null) statements.push(...takeAt(db, orderId, s.slug, s.units, at));
    else if (s.units > 0) statements.push(db.prepare(DECREMENT_SQL).bind(s.units, now, s.slug), db.prepare(GUARD_SQL).bind(s.slug));
  }
  statements.push(
    orderDone(db),
    db.prepare("INSERT OR IGNORE INTO cms_order_meta(order_id, source, updated_at) VALUES (?1, 'web', ?2)").bind(orderId, Date.now()),
    // The state of an order whose invoice has just expired: staff may send a new one, and it closes again if they don't.
    db
      .prepare(
        `UPDATE cms_order_meta SET flag = 'invoice_expired', flag_note = '', stock_release_at = ?2, shipping_erased_at = NULL,
           invoice_attempts = 0, invoice_next_at = NULL, invoice_invalidate_id = NULL, invoice_claim = NULL, invoice_claim_at = NULL,
           reminder_sent_at = NULL, updated_at = ?3 WHERE order_id = ?1`,
      )
      .bind(orderId, opts.releaseAt, Date.now()),
    htmlCacheBump(db),
  );
  try {
    await db.batch(statements);
  } catch (error) {
    const guard = readGuardFailure(error);
    if (!guard.failed) throw error;
    if (guard.slug === "order-moved-on") throw new StockError("invalid", "This order is not expired any more.");
    const far = at === null && guard.slug ? await farFromOrder(db, orderId, new Map((held ?? []).map((s) => [s.slug, s.units])), guard.slug, [guard.slug]).catch(() => null) : null;
    if (far) throw far;
    throw new StockError("unavailable", "Not enough stock to reopen this order.", guard.slug);
  }
}

/**
 * The sets of add-ons left on a line whose quantity changes. Staff say how many of each set stay (`keep`); without
 * that, all of them do, which only fits while the line has room. Plain units can't be added to a product that
 * requires an add-on.
 */
export function keptAddons(rows: readonly OrderAddons[], next: { slug: string; quantity: number; keep?: readonly { n: number; units: number }[] }, wasQuantity: number, required: boolean): OrderAddons[] {
  const left = rows.map((r) => ({ ...r, units: next.keep?.find((k) => k.n === r.n)?.units ?? r.units }));
  if (left.some((r) => !Number.isInteger(r.units) || r.units < 0 || r.units > MAX_ORDER_QTY)) throw new StockError("invalid", "Quantities must be whole numbers.");
  const units = left.reduce((n, r) => n + r.units, 0);
  if (units > next.quantity) throw new StockError("invalid", "Say how many of the pieces with extras stay on the order.", next.slug);
  const plainBefore = wasQuantity - rows.reduce((n, r) => n + r.units, 0);
  if (required && next.quantity - units > plainBefore) throw new StockError("invalid", "This product needs its extras filled in, so plain ones can’t be added.", next.slug);
  return left.filter((r) => r.units > 0);
}

/**
 * Replace the lines of an order request that hasn't been invoiced yet
 * (Shopify: Edit order). One batch: the old lines' stock goes back, the new
 * lines are reserved (stock guard), and the totals are recomputed. Lines kept
 * from the original order keep their original price; new ones use today's.
 * A discount is kept, capped at the new subtotal.
 */
export async function editReservedOrder(
  db: D1Database,
  orderId: string,
  next: readonly ReserveLineInput[],
  /** Needed only when a piece being added has a typed add-on. */
  sealKeys?: { sealer: Sealer },
): Promise<{ subtotalCents: number; discountCents: number; totalCents: number; lines: ReservedOrder["lines"] }> {
  if (!isOrderId(orderId)) throw new StockError("invalid", "Unknown order.");
  const current = await db
    .prepare("SELECT status, discount_cents, discount_lines, shipping_quote_cents, vat_rate_bps, vat_mode, tip_cents, tip_max_pct, tender_cents, vat_country, vat_std_bps, vat_reverse, stock_location_id, channel, deposit_cents, duty_terms FROM orders WHERE id = ?1")
    .bind(orderId)
    .first<{ status: string; discount_cents: number | null; discount_lines: string | null; shipping_quote_cents: number | null; vat_rate_bps: number | null; vat_mode: string | null; tip_cents: number | null; tip_max_pct: number | null; tender_cents: number; vat_country: string | null; vat_std_bps: number | null; vat_reverse: number; stock_location_id: number | null; channel: string | null; deposit_cents: number | null; duty_terms: string | null }>();
  if (!current || current.status !== "reserved") throw new StockError("invalid", "Only order requests that haven't been invoiced can be edited.");
  // The till only sells what can be handed over, at the prices it showed (core/pos.ts).
  if (current.channel === "pos") throw new StockError("invalid", "A counter sale can't be edited. Cancel it at the till and ring it up again.");
  // A replacement's discount is money the buyer paid on another order: it is priced once (lib/exchanges.ts).
  if (await db.prepare("SELECT 1 FROM order_returns WHERE exchange_order_id = ?1").bind(orderId).first()) {
    throw new StockError("invalid", "This order replaces returned items. To change it, cancel it and set up the exchange again.");
  }
  if (current.tender_cents > 0) throw new StockError("invalid", "Part of this order is already paid from a balance, so it can't be edited. Cancel it (the balance goes back) and make a new order.");
  type OldLine = { slug: string; quantity: number; backorder_qty: number; backorder_owed: number; backorder_date: string | null; break_cents: number; unit_price_cents: number; chosen_amount: number | null; chosen_unit: string | null; chosen_min: number | null; chosen_max: number | null; vat_rate_bps: number | null; line_cents: number };
  const { results: old } = await db.prepare("SELECT slug, quantity, backorder_qty, backorder_owed, backorder_date, break_cents, unit_price_cents, chosen_amount, chosen_unit, chosen_min, chosen_max, vat_rate_bps, line_cents FROM order_lines WHERE order_id = ?1").bind(orderId).all<OldLine>();
  const oldLine = new Map((old ?? []).map((l) => [l.slug, l]));
  const recorded = await orderComponents(db, orderId);
  const rows = (await orderAddons(db, [orderId])).get(orderId) ?? [];
  // Staff never send a chosen amount: a kept line keeps the buyer's price (and its record), a new one is priced as today.
  const lines = (await pricedLines(db, next.map((l) => ({ slug: l.slug, quantity: l.quantity, addons: oldLine.has(l.slug) ? null : l.addons ?? [] })), new Set(next.filter((l) => l.quantity <= (oldLine.get(l.slug)?.quantity ?? 0)).map((l) => l.slug)))).map((l) => {
    const keep = oldLine.get(l.slug);
    if (!keep) return l;
    // More of a bundle line is only possible while the bundle still holds what the line recorded.
    const had = recorded.get(l.slug) ?? [];
    if (l.quantity > keep.quantity && !sameItems(had, l.components)) {
      throw new StockError("unavailable", `${l.slug} has changed since this order was made, so more of it can’t be added.`, l.slug);
    }
    const chosen: ChosenAmount | null = keep.chosen_amount != null && (keep.chosen_unit === "fiat" || keep.chosen_unit === "btc")
      ? { amount: keep.chosen_amount, unit: keep.chosen_unit, min: keep.chosen_min ?? 1, max: keep.chosen_max ?? PWYW_HARD_MAX[keep.chosen_unit] }
      : null;
    // A kept bundle line keeps the items it was ordered with, whatever the bundle holds today.
    return { ...l, unitPriceCents: keep.unit_price_cents, lineCents: keep.unit_price_cents * l.quantity, chosen, components: had };
  });
  // The add-ons a kept line still has: the ones it was ordered with, at the price they were ordered at.
  const products = await getProducts(db, lines.map((l) => l.slug));
  const kept = new Map<string, OrderAddons[]>();
  for (const l of lines) {
    const was = oldLine.get(l.slug);
    if (!was) continue;
    const product = products.get(splitKey(l.slug).slug), want = next.find((x) => x.slug === l.slug)!;
    // More pieces of a line already on the order, with answers of their own at today's prices.
    const sets = (want.addons ?? []).filter((a) => Object.keys(a.picks).length);
    const units = sets.reduce((n, a) => n + a.units, 0);
    const more = sets.length && product ? resolveLine(product, units, sets) : null;
    if (more && !more.ok) throw new StockError("addons", more.error, l.slug);
    const left = keptAddons(rows.filter((r) => r.line_slug === l.slug), { slug: l.slug, quantity: l.quantity - units, keep: want.keep }, was.quantity, needsAddons(product ?? {}));
    kept.set(l.slug, left);
    l.addonCents = left.reduce((n, r) => n + r.units * r.unitCents, 0) + (more?.cents ?? 0);
    if (more) Object.assign(l, { addons: more.addons, addonsFrom: { addonsRaw: product!.addonsRaw, priceUnit: product!.priceUnit } });
  }
  const productCents = lines.reduce((n, l) => n + l.lineCents, 0);
  const subtotalCents = productCents + lines.reduce((n, l) => n + l.addonCents, 0);
  // A gift card is never discounted and carries no VAT (core/placeOrder.ts pickDiscounts).
  const goodsCents = lines.map((l) => (l.giftCard ? 0 : l.lineCents + l.addonCents));
  const discountCents = Math.min(current.discount_cents ?? 0, lines.reduce((n, l) => n + (l.giftCard ? 0 : l.lineCents), 0));
  const keptDiscounts = parseOrderDiscounts(current.discount_lines);
  const discountRows = keptDiscounts && capDiscounts(keptDiscounts, discountCents);
  // The buyer's tip stays, but never above its cap on the edited goods.
  const tipCents = current.tip_max_pct ? Math.min(current.tip_cents ?? 0, tipCap(subtotalCents - discountCents, current.tip_max_pct)) : 0;
  // A kept line keeps its price-rule saving, in proportion when fewer are left.
  const breakOf = (l: { slug: string; quantity: number }) => {
    const was = oldLine.get(l.slug);
    return Math.floor(((was?.break_cents ?? 0) * Math.min(l.quantity, was?.quantity ?? 0)) / Math.max(1, was?.quantity ?? 0));
  };
  // The rates the order was sold at, and reverse charge if it was sold under it. A line being added gets its product's rate.
  const sold = stampedTerms(current, old ?? []);
  const terms = sold && await extendTerms(db, sold, lines.map((l) => l.slug));
  const tax = terms && orderTax(terms, lines.map((l) => ({ slug: l.slug, cents: l.giftCard ? 0 : l.lineCents, breakCents: breakOf(l), extraCents: l.addonCents })), discountCents, current.shipping_quote_cents ?? 0);
  // Import duties follow the new goods, at the rates of the day the order was placed.
  const duty = await orderDutyTerms(db, current.duty_terms, lines.map((l) => l.slug));
  const dutyCents = duty ? dutyOf(duty, netsOf(terms ?? NO_TAX, tax || orderTax(NO_TAX, lines.map((l) => ({ slug: l.slug, cents: l.giftCard ? 0 : l.lineCents, breakCents: breakOf(l), extraCents: l.addonCents })), discountCents, current.shipping_quote_cents ?? 0))).cents : 0;
  const totalCents = subtotalCents - discountCents - (tax?.reliefCents ?? 0) + tipCents + dutyCents;
  // Paid in two: the deposit follows the new lines, each at the percentage it was sold with. When it no longer makes
  // sense (the pre-order was taken off, or what is left is too small), the order is paid at once.
  let deposit: { cents: number; pcts: DepositPcts } | null = null;
  if (current.deposit_cents != null) {
    const sold = JSON.parse((await db.prepare("SELECT pcts FROM order_balances WHERE order_id = ?1").bind(orderId).first<{ pcts: string }>())?.pcts ?? "{}") as DepositPcts;
    const today = depositPcts(products, lines);
    if (today || lines.every((l) => oldLine.has(l.slug))) {
      const pcts = Object.fromEntries(lines.flatMap((l) => { const pct = oldLine.has(l.slug) ? sold[l.slug] : today?.[l.slug]; return pct ? [[l.slug, pct]] : []; }));
      const cents = depositCents(orderTax(terms ?? NO_TAX, lines.map((l) => ({ slug: l.slug, cents: l.lineCents, breakCents: breakOf(l), extraCents: l.addonCents })), discountCents, 0).lines, pcts);
      if (cents !== null) deposit = { cents, pcts };
    }
  }
  // New lines, same rate and mode: restamp the VAT of the edited shape (the
  // invoice stamps it again with the shipping it actually sends).
  const vat = tax ? tax : current.vat_mode === 'exclusive'
    ? orderVatAdded(goodsCents, discountCents, current.shipping_quote_cents ?? 0, current.vat_rate_bps ?? 0)
    : orderVat(goodsCents, discountCents, current.shipping_quote_cents ?? 0, current.vat_rate_bps ?? 0);
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    // Still a request? Otherwise abort everything.
    db.prepare("UPDATE orders SET updated_at = ?2 WHERE id = ?1 AND status = 'reserved'").bind(orderId, now),
    db.prepare("INSERT INTO order_edit_guard (sentinel) SELECT 1 WHERE changes() <> 1"),
    forOrder(db, orderId),
    restockOrder(db, orderId, now),
    orderDone(db),
    db.prepare("DELETE FROM order_line_components WHERE order_id = ?1").bind(orderId),
    db.prepare("DELETE FROM order_line_addons WHERE order_id = ?1").bind(orderId),
    db.prepare("DELETE FROM order_lines WHERE order_id = ?1").bind(orderId),
  ];
  let addonRows = Math.max(0, ...rows.map((r) => r.n));
  for (const line of lines) {
    const before = oldLine.get(line.slug);
    statements.push(
      insertLine(db, orderId, line, breakOf(line),
        before && { qty: before.backorder_qty, owed: before.backorder_owed, date: before.backorder_date }, current.stock_location_id),
      ...(line.components.length && !oldLine.has(line.slug) ? [bundleGuard(db, line.slug, line.components)] : []),
      ...componentStatements(db, orderId, line.slug, line.components),
      ...(kept.get(line.slug) ?? []).map((r) => insertAddonRow(db, orderId, r)),
      ...(line.addonsFrom ? [addonGuard(db, splitKey(line.slug).slug, line.addonsFrom)] : []),
    );
    for (const a of line.addons) statements.push(insertAddonRow(db, orderId, await sealedAddons(sealKeys ?? null, orderId, ++addonRows, line.slug, a)));
  }
  statements.push(...takeAllStock(db, orderId, lines, now, current.stock_location_id));
  statements.push(
    db.prepare("UPDATE orders SET subtotal_cents = ?2, discount_cents = ?3, total_cents = ?4, vat_rate_bps = ?5, vat_cents = ?6, tip_cents = ?7, duty_cents = ?8, duty_terms = COALESCE(?9, duty_terms) WHERE id = ?1")
      .bind(orderId, subtotalCents, discountCents, totalCents, vat.rateBps, vat.vatCents, tipCents, dutyCents, duty ? JSON.stringify(duty) : null),
    ...(terms && tax ? taxStatements(db, orderId, terms, tax) : []),
    ...(current.deposit_cents == null ? [] : deposit
      ? [db.prepare("UPDATE orders SET deposit_cents = ?2 WHERE id = ?1").bind(orderId, deposit.cents), db.prepare("UPDATE order_balances SET pcts = ?2 WHERE order_id = ?1").bind(orderId, JSON.stringify(deposit.pcts))]
      : [db.prepare("UPDATE orders SET deposit_cents = NULL, balance_open = 0 WHERE id = ?1").bind(orderId), db.prepare("DELETE FROM order_balances WHERE order_id = ?1").bind(orderId)]),
    db.prepare("UPDATE discount_redemptions SET amount_cents = MIN(amount_cents, ?2) WHERE order_id = ?1").bind(orderId, productCents),
    htmlCacheBump(db),
  );
  // The order's discount rows and each redemption's amount follow the new cap. A discount cut to nothing keeps its use.
  if (discountRows) {
    statements.push(db.prepare("UPDATE orders SET discount_lines = ?2 WHERE id = ?1").bind(orderId, JSON.stringify(discountRows)));
    for (const d of keptDiscounts!) {
      if (d.id === null) continue;
      statements.push(db.prepare("UPDATE discount_redemptions SET amount_cents = ?3 WHERE order_id = ?1 AND discount_id = ?2")
        .bind(orderId, d.id, discountRows.find((x) => x.id === d.id)?.amountCents ?? 0));
    }
  }
  // Last: units the edit freed go to the orders waiting for them.
  statements.push(fillStatement(db));
  try {
    await db.batch(statements);
  } catch (error) {
    if (String(error instanceof Error ? error.message : error).includes("addons_changed")) {
      throw new StockError("price_changed", "The extras of a product changed meanwhile. Try again.");
    }
    if (String(error instanceof Error ? error.message : error).includes("bundle_changed")) {
      throw new StockError("price_changed", "The contents of a bundle changed meanwhile. Try again.");
    }
    if (String(error instanceof Error ? error.message : error).includes("order_not_editable")) {
      throw new StockError("invalid", "The order moved on meanwhile (invoiced or closed), so it can't be edited.");
    }
    const guard = readGuardFailure(error);
    if (guard.failed) {
      const need = new Map<string, number>();
      for (const s of lines.flatMap((l) => lineStock(l))) need.set(s.slug, (need.get(s.slug) ?? 0) + s.quantity);
      const failed = lineOf(lines, guard.slug);
      const items = lines.filter((l) => l.slug === failed).flatMap((l) => lineStock(l)).map((s) => s.slug);
      const far = current.stock_location_id === null && failed ? await farFromOrder(db, orderId, need, failed, items).catch(() => null) : null;
      throw far ?? new StockError("unavailable", "Not enough stock for this change.", failed);
    }
    throw error;
  }
  return { subtotalCents, discountCents, totalCents, lines };
}

export const RETURN_REASONS = {
  changed_mind: "Changed their mind",
  damaged: "Arrived damaged",
  wrong_item: "Wrong item sent",
  not_as_described: "Not as described",
  other: "Other",
} as const;
export type ReturnReason = keyof typeof RETURN_REASONS;

/**
 * Record a return on a paid or shipped order. Quantities can't exceed what
 * was bought minus earlier returns; restocking puts the pieces back in the
 * same batch. The refund is made in BTCPay; this records the amount.
 */
export async function recordReturn(
  db: D1Database,
  orderId: string,
  input: { lines: { slug: string; quantity: number }[]; reason: ReturnReason; note: string; restock: boolean; refundCents: number; author: string },
): Promise<{ id: number; pieces: number }> {
  const order = await db.prepare("SELECT status FROM orders WHERE id = ?1").bind(orderId).first<{ status: string }>();
  if (!order || (order.status !== "paid" && order.status !== "shipped")) throw new StockError("invalid", "Returns are recorded on paid or shipped orders.");
  if (!(input.reason in RETURN_REASONS)) throw new StockError("invalid", "Pick a reason.");
  const [{ results: bought }, { results: earlier }] = await Promise.all([
    db.prepare("SELECT slug, quantity FROM order_lines WHERE order_id = ?1").bind(orderId).all<{ slug: string; quantity: number }>(),
    db.prepare(`SELECT lines FROM order_returns r WHERE order_id = ?1 AND ${countedReturnSql("r")}`).bind(orderId).all<{ lines: string }>(),
  ]);
  const left = new Map((bought ?? []).map((l) => [l.slug, l.quantity]));
  for (const r of earlier ?? []) {
    for (const l of JSON.parse(r.lines) as { slug: string; quantity: number }[]) left.set(l.slug, (left.get(l.slug) ?? 0) - l.quantity);
  }
  const lines = input.lines.filter((l) => l.quantity > 0);
  if (!lines.length) throw new StockError("invalid", "Pick at least one item to return.");
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity < 0 || l.quantity > (left.get(l.slug) ?? 0)) {
      throw new StockError("invalid", `You can return at most ${Math.max(0, left.get(l.slug) ?? 0)} of ${l.slug}.`);
    }
  }
  if (!Number.isInteger(input.refundCents) || input.refundCents < 0) throw new StockError("invalid", "The refund must be zero or more.");
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO order_returns (order_id, lines, reason, note, restocked, refund_cents, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) RETURNING id`,
    ).bind(orderId, JSON.stringify(lines), input.reason, input.note.slice(0, 1000), input.restock ? 1 : 0, input.refundCents, input.author, now),
    // Two returns (or a return and an exchange) sent at once can't take the same piece twice.
    db.prepare(`INSERT INTO exchange_guard (sentinel) SELECT 1 WHERE ${overReturnedSql}`).bind(orderId),
  ];
  // Units of an unshipped, backordered line that are "returned" first cancel what still waits: they were never
  // taken from stock, so they don't go back into it. (The return above is already counted by returnedSql.)
  if (input.restock) {
    const neverTaken = `COALESCE((SELECT ${waitingOf("quantity", "backorder_owed", "shipped", "(returned - ?1)")} - ${waitingOf("quantity", "backorder_owed", "shipped", "returned")}
        FROM (SELECT l.backorder_owed, l.quantity, ${shippedSql("l")} AS shipped, ${returnedSql("l")} AS returned
              FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.order_id = ?3 AND l.slug = ?4 AND o.status = 'paid')), 0)`;
    stmts.push(forOrder(db, orderId));
    // A returned bundle goes back as the items the order recorded (it is never backordered).
    for (const l of lines) {
      stmts.push(db.prepare(
        `UPDATE stock SET qty = qty + ?1 * (SELECT v.per_unit FROM order_line_stock v WHERE v.order_id = ?3 AND v.line_slug = ?4 AND v.slug = stock.slug) - ${neverTaken}, updated_at = ?2
          WHERE slug IN (SELECT slug FROM order_line_stock WHERE order_id = ?3 AND line_slug = ?4)`,
      ).bind(l.quantity, new Date(now).toISOString(), orderId, l.slug));
    }
    stmts.push(orderDone(db));
  }
  stmts.push(htmlCacheBump(db), fillStatement(db));
  let ins: { results: { id: number }[] };
  try {
    [ins] = await db.batch<{ id: number }>(stmts);
  } catch (e) {
    if (String(e instanceof Error ? e.message : e).includes("exchange_conflict")) throw new StockError("invalid", "These items were just returned. Reload the order.");
    throw e;
  }
  return { id: ins.results[0].id, pieces: lines.reduce((n, l) => n + l.quantity, 0) };
}

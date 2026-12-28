// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Which products a visitor sees, at which prices. The product loaders (core/catalog.ts) read it, so every page, the
 * cart, checkout and the order itself agree without passing prices around.
 *
 * - In the shop, everyone gets the public view: products for companies only are left out, as if they did not exist.
 * - A signed-in buyer of a company with a catalog (lib/catalogs.ts) gets that catalog: its products, its prices and its
 *   quantities. src/index.tsx sets it for the whole request, from the database.
 * - In the back office (admin, admin API, cron) nothing is set: every product, at its own price. Staff working on an
 *   order of a company get its prices on all products (`staff`).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Product } from './catalog.ts';

export type CatalogItem = { price: number | null; unit: 'fiat' | 'btc' | null; minQty: number | null; qtyStep: number | null; maxQty: number | null };
export type CatalogView = {
  id: number;
  title: string;
  /** The products in it; null: all of them. */
  slugs: ReadonlySet<string> | null;
  /** Off the normal price, for items without a price of their own. */
  percent: number;
  /** The smallest order, in goods at these prices; 0: none. */
  minOrderCents: number;
  /** Whether price rules for everyone, codes and automatic discounts also apply. */
  allowDiscounts: boolean;
  items: ReadonlyMap<string, CatalogItem>;
  /** Set for staff: these prices, on every product. */
  staff?: boolean;
};

const current = new AsyncLocalStorage<{ view: CatalogView | null } | null>();

/** Runs `fn` as a visitor of the shop: with this catalog, or null for everyone else. */
export const withCatalog = <T>(view: CatalogView | null, fn: () => T): T => current.run({ view }, fn);
/** Runs `fn` as the back office: every product at its own price. For what someone bought or was sent, whoever looks now. */
export const outsideCatalog = <T>(fn: () => T): T => current.run(null, fn);
/** The catalog this visitor buys from, or null. */
export const currentCatalog = (): CatalogView | null => current.getStore()?.view ?? null;

const off = (price: number, percent: number) => price - Math.floor((price * percent) / 100);

/**
 * The products as this visitor sees them. Runs before BTC prices are converted (core/catalog.ts withBtcPrices), so each
 * price is still in the product's own unit. Pay what you want and gift cards keep their price: a gift card is worth it.
 */
export function inCatalog(products: Product[]): Product[] {
  const store = current.getStore();
  if (!store) return products;
  const { view } = store;
  if (!view) return products.filter((p) => !p.companyOnly);
  const list = view.staff || !view.slugs ? products : products.filter((p) => view.slugs!.has(p.slug));
  for (const p of list) {
    const own = view.items.get(p.slug);
    if (own) {
      p.minQty = own.minQty ?? p.minQty;
      p.qtyStep = own.qtyStep ?? p.qtyStep;
      p.maxQty = own.maxQty ?? p.maxQty;
    }
    if (p.pwyw || p.giftCard) continue;
    const priced = (key: string, normal: number) => {
      const item = view.items.get(key);
      return item?.price != null && item.unit === p.priceUnit ? item.price : off(normal, view.percent);
    };
    const btc = p.priceUnit === 'btc';
    const set = (x: { priceCents: number; priceSats: number | null; compareAtCents: number | null; compareAtSats: number | null }, key: string) => {
      const normal = btc ? x.priceSats ?? 0 : x.priceCents;
      const price = priced(key, normal);
      if (price === normal) return;
      if (btc) x.priceSats = price; else x.priceCents = price;
      // "Was" is about the shop's public price, not this one.
      x.compareAtCents = null; x.compareAtSats = null;
    };
    set(p, p.slug);
    for (const v of p.variants) set(v, v.key);
    if (!btc) {
      const prices = p.variants.length ? p.variants.map((v) => v.priceCents) : [p.priceCents];
      p.minPriceCents = Math.min(...prices);
      p.maxPriceCents = Math.max(...prices);
    }
  }
  return list;
}

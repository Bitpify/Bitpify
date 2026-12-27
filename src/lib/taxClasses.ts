// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** Which tax class (core/orderTax.ts) a product has. */
import type { D1Database } from '@cloudflare/workers-types';
import { loadTaxClasses, type TaxClass } from '../core/orderTax';
import { now } from './util';

/** Products per class. */
export const classUse = async (db: D1Database): Promise<Record<string, number>> => Object.fromEntries(
  (await db.prepare('SELECT tax_class AS id, COUNT(*) AS n FROM products WHERE tax_class IS NOT NULL GROUP BY tax_class').all<{ id: string; n: number }>()).results.map((x) => [x.id, x.n]));

export const productTaxClass = async (db: D1Database, slug: string): Promise<{ classes: TaxClass[]; current: string | null }> => {
  const classes = await loadTaxClasses(db);
  return { classes, current: classes.length ? (await db.prepare('SELECT tax_class FROM products WHERE slug = ?1').bind(slug).first<{ tax_class: string | null }>())?.tax_class ?? null : null };
};

/** '' is the standard rate. False when the class or the product does not exist. */
export async function setProductTaxClass(db: D1Database, slug: string, id: string): Promise<boolean> {
  const res = await db.prepare("UPDATE products SET tax_class = NULLIF(?2, ''), updated_at = ?3 WHERE slug = ?1 AND (?2 = '' OR EXISTS (SELECT 1 FROM tax_classes WHERE id = ?2))").bind(slug, id, now()).run();
  return res.meta.changes === 1;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The blocks and rules of checkout (core/checkoutParts.ts): loading, saving, and what they come to for a cart. */
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { loadProducts, type Product } from '../core/catalog.ts';
import { collectionProducts, loadCollections } from '../core/collections.ts';
import { COUNTRIES, countryCode } from '../core/countries.ts';
import type { Zone } from '../core/shipping.ts';
import { shippingZones } from './shipping.ts';
import { hasWords, readTexts } from '../core/textTranslations.ts';
import { isRule, partTexts, type Answer, type Known, type CheckoutFacts, type Part, type PartContent, type PartDraft, type PartIf, type PartKind } from '../core/checkoutParts.ts';
import { contentLang, contentShowsMachine, shopLanguages } from '../i18n/index.ts';
import type { Settings } from '../types.ts';

type Row = { id: number; app_id: string | null; ext_id: string | null; kind: PartKind; content: string; conditions: string; position: number; enabled: number; updated_at: number; pending: string | null };
const parsed = <T>(s: string): T | null => { try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
const toPart = (r: Row): Part[] => {
  const content = parsed<PartContent>(r.content), when = parsed<PartIf>(r.conditions);
  // Damaged: left out, rather than shown to everyone or stopping every order.
  return content && when ? [{ id: r.id, appId: r.app_id, ext: r.ext_id, kind: r.kind, content, if: when, position: r.position, enabled: r.enabled === 1, rev: Math.round(r.updated_at), pending: r.pending ? parsed<NonNullable<Part['pending']>>(r.pending) : null }] : [];
};
const ORDER = 'ORDER BY p.position, p.id';

export const listParts = async (db: D1Database): Promise<Part[]> => (await db.prepare(`SELECT p.* FROM checkout_parts p ${ORDER}`).all<Row>()).results.flatMap(toPart);
export const getPart = async (db: D1Database, id: number): Promise<Part | null> => { const r = await db.prepare('SELECT * FROM checkout_parts WHERE id = ?1').bind(id).first<Row>(); return (r && toPart(r)[0]) ?? null; };

/** Those in use, as stored: the ones that are on, of the shop itself and of apps that are on, still have the right, and were let in by someone who is still an owner. */
export const liveParts = async (db: D1Database): Promise<Part[]> =>
  (await db.prepare(`SELECT p.* FROM checkout_parts p LEFT JOIN apps a ON a.id = p.app_id LEFT JOIN cms_admins o ON o.id = a.created_by
    WHERE p.enabled = 1 AND (p.app_id IS NULL OR (a.status = 'on' AND o.role = 'owner' AND EXISTS (SELECT 1 FROM json_each(a.manifest, '$.scopes') WHERE value = 'checkout:write'))) ${ORDER}`).all<Row>()).results.flatMap(toPart);

/** What the buyer reads of them, in the page's language: text → translation. Answers are kept in the shop's own. */
export async function partWords(db: D1Database, parts: readonly Pick<Part, 'kind' | 'content'>[], page?: { lang: unknown; settings: Settings }): Promise<(s: string) => string> {
  // An API call has no language of its own: it says which page it is for.
  const said = page && shopLanguages(page.settings).others.find((l) => l === page.lang), lang = said ?? contentLang(), manualOnly = said ? !!page!.settings.machine_translation_approval : !contentShowsMachine();
  const texts = lang ? parts.flatMap(partTexts).map((t) => t.text).filter(hasWords) : [];
  const tr = lang && texts.length ? await readTexts(db, 'catalog', texts, lang, { manualOnly }) : null;
  return (s) => tr?.get(s) ?? s;
}

/** The blocks for the checkout page, worded for it. A choice keeps the shop's own words as its value: that is what the owner reads. */
export async function shownBlocks(db: D1Database): Promise<(Part & { say: (s: string) => string })[]> {
  const parts = (await liveParts(db)).filter((p) => !isRule(p.kind)), say = await partWords(db, parts);
  return parts.map((p) => ({ ...p, say, content: { ...p.content, text: p.content.text && say(p.content.text), label: p.content.label && say(p.content.label), help: p.content.help && say(p.content.help) } }));
}

export type CartOf = {
  country: string; postal: string | null; goodsCents: number; company: boolean; account: boolean;
  lines: readonly { slug: string; quantity: number }[]; products: readonly Product[];
};
/** What the conditions are about. Collections are read only when a part asks for one. */
export async function factsOf(db: D1Database, parts: readonly Part[], x: CartOf): Promise<Omit<CheckoutFacts, 'way'>> {
  const by = new Map(x.products.map((p) => [p.slug, p])), units = new Map<string, number>(), member = new Map<string, string[]>();
  for (const l of x.lines) { const s = l.slug.split(':')[0]!; units.set(s, (units.get(s) ?? 0) + l.quantity); }
  const wanted = new Set(parts.flatMap((p) => p.if.collections ?? []));
  if (wanted.size) for (const c of await loadCollections(db, { status: 'active' })) if (wanted.has(c.handle)) for (const p of collectionProducts(c, [...x.products], {})) member.set(p.slug, [...(member.get(p.slug) ?? []), c.handle]);
  return {
    country: countryCode(x.country), postal: x.postal?.trim() || null, goodsCents: x.goodsCents, company: x.company, account: x.account,
    lines: [...units].map(([slug, quantity]) => ({ slug, quantity, tags: by.get(slug)?.tags ?? [], collections: member.get(slug) ?? [] })),
  };
}
export const asksPostal = (parts: readonly Part[]) => parts.some((p) => !!p.if.postal?.length);

// ── Saving ──────────────────────────────────────────────────────────────

const values = (p: PartDraft) => [p.kind, JSON.stringify(p.content), JSON.stringify(p.if)] as const;
export async function savePart(db: D1Database, id: number | null, p: PartDraft, now = Date.now()): Promise<number | null> {
  const r = id === null
    ? await db.prepare('INSERT INTO checkout_parts (kind, content, conditions, position, created_at, updated_at) SELECT ?1, ?2, ?3, COALESCE(MAX(position), 0) + 1, ?4, ?4 FROM checkout_parts RETURNING id').bind(...values(p), now).first<{ id: number }>()
    // What a program sent is changed by that program.
    : await db.prepare('UPDATE checkout_parts SET kind = ?1, content = ?2, conditions = ?3, updated_at = ?4 WHERE id = ?5 AND ext_id IS NULL RETURNING id').bind(...values(p), now, id).first<{ id: number }>();
  return r?.id ?? null;
}
export const setPartOn = (db: D1Database, id: number, on: boolean) => db.prepare('UPDATE checkout_parts SET enabled = ?2 WHERE id = ?1').bind(id, on ? 1 : 0).run();
export const deletePart = (db: D1Database, id: number) => db.prepare('DELETE FROM checkout_parts WHERE id = ?1').bind(id).run();
/** One place up or down among those shown together. */
export async function movePart(db: D1Database, id: number, up: boolean, together: readonly Part[]): Promise<void> {
  const ids = together.map((p) => p.id), at = ids.indexOf(id), to = at + (up ? -1 : 1);
  if (at < 0 || to < 0 || to >= ids.length) return;
  [ids[at], ids[to]] = [ids[to]!, ids[at]!];
  await db.batch(ids.map((x, i) => db.prepare('UPDATE checkout_parts SET position = ?2 WHERE id = ?1').bind(x, i + 1)));
}

/**
 * All parts of one program, replaced in one go: those it no longer sends go, and one the owner turned off stays off.
 * What an app wants buyers to read waits for an owner's yes, the first time and each time it changes: it stands where they
 * pay. So does a rule, with when it applies, since it can stop orders. When a block shows follows at once.
 * An app's part never changes its kind: the API refuses that, and here nothing of the other kind is taken.
 */
export function replaceParts(db: D1Database, appId: string | null, parts: readonly { ext: string; part: PartDraft }[], now = Date.now()): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM checkout_parts WHERE COALESCE(app_id, '') = ?1 AND ext_id IS NOT NULL AND ext_id NOT IN (SELECT value FROM json_each(?2))").bind(appId ?? '', JSON.stringify(parts.map((p) => p.ext))),
    ...parts.map(({ ext, part }, i) => {
      const rule = isRule(part.kind), waits = appId === null ? null : JSON.stringify(rule ? { content: part.content, if: part.if } : { content: part.content });
      return db.prepare(
        `INSERT INTO checkout_parts (kind, content, conditions, app_id, ext_id, position, created_at, updated_at, enabled, pending) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?4 IS NULL, ?8)
           ON CONFLICT (COALESCE(app_id, ''), ext_id) WHERE ext_id IS NOT NULL DO UPDATE SET
             pending = CASE WHEN app_id IS NOT NULL AND kind <> excluded.kind THEN pending WHEN app_id IS NULL OR (content = excluded.content AND (?9 = 0 OR conditions = excluded.conditions) AND (enabled = 1 OR pending IS NULL)) THEN NULL ELSE excluded.pending END,
             updated_at = CASE WHEN app_id IS NOT NULL OR (kind = excluded.kind AND content = excluded.content) THEN updated_at ELSE excluded.updated_at END,
             conditions = CASE WHEN app_id IS NULL OR ?9 = 0 THEN excluded.conditions ELSE conditions END,
             kind = CASE WHEN app_id IS NULL THEN excluded.kind ELSE kind END, content = CASE WHEN app_id IS NULL THEN excluded.content ELSE content END`,
      ).bind(...values(part), appId, ext, 1000 + i, now, waits, rule ? 1 : 0);
    }),
  ];
}
/** An owner's answer to what an app wants, only for exactly what they read. False: it changed since. No to a change: what was there goes on. */
export async function answerPending(db: D1Database, p: Part, yes: boolean, seen: string, now = Date.now()): Promise<boolean> {
  if (!p.pending || JSON.stringify(p.pending) !== seen) return false;
  const takes = yes || !p.enabled, next = takes ? { content: p.pending.content, if: p.pending.if ?? p.if } : p;
  const r = await db.prepare('UPDATE checkout_parts SET content = ?3, conditions = CASE WHEN ?4 IS NULL THEN conditions ELSE ?4 END, pending = NULL, enabled = ?5, updated_at = ?6 WHERE id = ?1 AND pending = ?2')
    .bind(p.id, seen, JSON.stringify(next.content), p.pending.if ? JSON.stringify(next.if) : null, yes || p.enabled ? 1 : 0, takes ? now : p.rev).run();
  return r.meta.changes === 1;
}
export const programParts = async (db: D1Database, appId: string | null): Promise<Part[]> =>
  (await db.prepare(`SELECT p.* FROM checkout_parts p WHERE COALESCE(p.app_id, '') = ?1 AND p.ext_id IS NOT NULL ${ORDER}`).bind(appId ?? '').all<Row>()).results.flatMap(toPart);
/** How many there are; `notOf`: leaving out those of one program (null: the shop's own programs). */
export const countParts = async (db: D1Database, notOf?: string | null): Promise<number> =>
  (await db.prepare("SELECT COUNT(*) AS n FROM checkout_parts WHERE ?1 = 0 OR ext_id IS NULL OR COALESCE(app_id, '') <> ?2").bind(notOf === undefined ? 0 : 1, notOf ?? '').first<{ n: number }>())?.n ?? 0;

/** What an order says it was asked and answered, in the page's language where the shop has it. */
export const answerWords = (db: D1Database, a: readonly Answer[] | null | undefined) =>
  partWords(db, (a ?? []).map((x) => ({ kind: 'question' as const, content: { label: x.label, choices: x.tick ? [] : [x.value] } })));

/** What the parts can name: checked before one is saved. */
export async function knownFor(db: D1Database, settings: Settings): Promise<Known & { zones: Zone[] }> {
  const [products, collections, zones] = await Promise.all([loadProducts(db), loadCollections(db), shippingZones(db, settings)]);
  return { countries: new Set(COUNTRIES.map((c) => c.code)), products: new Set(products.map((p) => p.slug)), collections: new Set(collections.map((c) => c.handle)), rates: new Set(zones.flatMap((z) => z.rates.map((r) => r.id))), zones };
}

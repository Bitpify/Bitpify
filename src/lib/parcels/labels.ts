// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * Buying, finding and cancelling shipping labels (migrations/0075).
 *
 * A label costs the merchant money at the carrier, so the row is written first and the carrier is called second:
 * - a double click or a resent form finds the same form key, and two tabs meet the one-unfinished-label index;
 * - a clear refusal frees the order again; no clear answer leaves the label "unknown", which blocks another one until
 *   staff have looked for it (`recoverLabel`) or say it was not made (`dropLabel`);
 * - the carrier's id is saved as soon as it answers, before the parcel is put on the order, so nothing after that
 *   can lose it.
 *
 * No buyer data is stored with a label. The one exception is the file of a carrier that gives it only once: it is kept
 * sealed for a while (files.ts). A label from a carrier's test environment never touches the order. Carrier messages can repeat what was sent, so they go to the person who
 * pressed the button and never into the order's log.
 */
import { awaitsBalance, BALANCE_FIRST } from '../../core/deposits';
import type { OrderLine, OrderView, Settings } from '../../types';
import { countryCode } from '../../core/countries';
import { planParcel, shippedQuantities, type Parcel } from '../../core/shipments';
import { emitWebhook } from '../webhooks';
import { orderShippedEmail, sendMail } from '../mail';
import { addEvent, getLines, getOrder, orderLink, updateMeta } from '../orders';
import { hasLiveTracking, refreshTracking } from '../tracking';
import { buildCustoms, needsCustoms, type CustomsInput } from './customs';
import { keepFiles, keptFile, LABEL_FILE_DAYS } from './files';
import { carrierApi } from './index';
import { CarrierRefused, type CarrierCtx, type LabelDoc, type LabelRequest, type LabelResult } from './types';

export type LabelStatus = 'creating' | 'unknown' | 'waiting' | 'created' | 'cancelling' | 'cancelled' | 'failed';
export interface LabelRow {
  id: number; order_id: string; form_key: string; carrier: string; service: string; status: LabelStatus; carrier_ref: string; tracking_number: string;
  cost_cents: number | null; currency: string; weight_g: number; items: string; parcels_before: number; notify: number; shipment_id: number | null; test: number; created_at: number; updated_at: number; created_by: string;
}
type Wait = { waitUntil(p: Promise<unknown>): void };
type Done = { ok: true; message: string } | { ok: false; message: string };

/** A request that has been "creating" or "cancelling" this long has died: nobody is working on it any more. */
export const STALE_MS = 3 * 60_000;
export const isStale = (l: Pick<LabelRow, 'status' | 'updated_at'>, at = Date.now()) => (l.status === 'creating' || l.status === 'cancelling') && l.updated_at < at - STALE_MS;

/** What the carrier prints as the shop's reference, and what a lost label is searched by. */
export const labelReference = (orderId: string, labelId: number) => `${orderId}-L${labelId}`;

export async function labelsOf(db: D1Database, orderId: string): Promise<LabelRow[]> {
  return (await db.prepare('SELECT * FROM shipping_labels WHERE order_id = ?1 ORDER BY id DESC').bind(orderId).all<LabelRow>()).results;
}
export const labelOf = (db: D1Database, orderId: string, id: number) =>
  db.prepare('SELECT * FROM shipping_labels WHERE id = ?1 AND order_id = ?2').bind(id, orderId).first<LabelRow>();
/** An unfinished label: shipping the order by hand meanwhile would send its items twice. */
export async function labelOpen(db: D1Database, orderId: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 FROM shipping_labels WHERE order_id = ?1 AND status IN ('creating', 'unknown', 'waiting', 'cancelling')").bind(orderId).first());
}

/** The lines a parcel can hold: the physical ones, or every line when none is physical (as on the order page). */
export const parcelLines = (lines: OrderLine[]) => (lines.some((l) => !l.digital) ? lines.filter((l) => !l.digital) : lines);

export interface NewLabel {
  order: OrderView; formKey: string; carrier: string; request: Omit<LabelRequest, 'labelId' | 'reference' | 'customs'>;
  /** For a parcel that crosses a customs border, with a worldwide carrier. */
  customs?: CustomsInput;
  /** Items of a partial parcel; null = everything that is left. */
  want: Record<string, number> | null;
  notify: boolean; by: string;
}

/** Asks the carrier for a label and puts the parcel on the order. Safe to send twice: the second one buys nothing. */
export async function buyLabel(ctx: CarrierCtx, s: Settings, n: NewLabel, wait: Wait | null): Promise<Done> {
  const db = ctx.env.DB;
  const api = carrierApi(n.carrier);
  const test = !!api?.testMode?.(ctx.settings);
  const carrier: CarrierCtx = { ...ctx, test };
  if (!api?.createLabel || api.missing(carrier)) return { ok: false, message: api?.missing(carrier) ?? 'This carrier can’t make labels.' };
  const o = n.order;
  if (o.status !== 'paid') return { ok: false, message: 'Only paid orders can be shipped.' };
  if (awaitsBalance(o)) return { ok: false, message: BALANCE_FIRST };
  // Counted before the plan is made; the claim checks that no parcel was added since.
  const before = (await db.prepare('SELECT COUNT(*) AS n FROM order_shipments WHERE order_id = ?1').bind(o.id).first<{ n: number }>())!.n;
  const lines = parcelLines(await getLines(db, o.id));
  const plan = planParcel(lines, await shippedQuantities(db, o.id), n.want);
  if (!plan.ok) return { ok: false, message: plan.error };
  let request: Omit<LabelRequest, 'labelId' | 'reference'> = n.request;
  if (!api.country) {
    // The country is the order's, never the form's: the parcel goes where the buyer's shipping and VAT were worked out for.
    const country = countryCode(o.buyer_country ?? '');
    if (!country) return { ok: false, message: 'This order has no country a carrier can ship to.' };
    const { sender, parcel } = ctx.settings;
    request = { ...request, to: { ...request.to, country }, customs: null };
    if (needsCustoms(sender, { country, postalCode: request.to.postalCode })) {
      const input = n.customs ?? { reason: 'sale', dutiesBy: 'buyer', lines: {} };
      const papers = await buildCustoms(db, { order: o, lines, parcel: plan.parcel, input: { ...input, dutiesBy: api.dutiesByShopOnly ? 'shop' : input.dutiesBy }, itemWeightG: parcel.itemWeightG, parcelWeightG: request.parcel.weightG });
      if (!papers.ok) return { ok: false, message: papers.error };
      request.customs = papers.customs;
    }
  }
  const at = Date.now();
  // The previous attempt's Worker died: what it did is unknown, and someone has to look.
  await db.prepare("UPDATE shipping_labels SET status = 'unknown', updated_at = ?2 WHERE order_id = ?1 AND status = 'creating' AND updated_at < ?3").bind(o.id, at, at - STALE_MS).run();
  const claim = await db.prepare(
    `INSERT INTO shipping_labels (order_id, form_key, carrier, service, status, currency, weight_g, items, parcels_before, notify, created_at, updated_at, created_by, test)
     SELECT ?1, ?2, ?3, ?4, 'creating', ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11, ?12
      WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND status = 'paid' AND shipping_kind <> 'pickup')
        AND NOT EXISTS (SELECT 1 FROM order_edits WHERE order_id = ?1 AND status = 'pending')
        AND (SELECT COUNT(*) FROM order_shipments WHERE order_id = ?1) = ?8
     ON CONFLICT DO NOTHING`,
  ).bind(o.id, n.formKey, api.id, n.request.service, api.currency, n.request.parcel.weightG, JSON.stringify(plan.parcel), before, n.notify && !test ? 1 : 0, at, n.by, test ? 1 : 0).run();
  if (claim.meta.changes !== 1) {
    const twin = await db.prepare('SELECT status FROM shipping_labels WHERE form_key = ?1').bind(n.formKey).first<{ status: LabelStatus }>();
    if (twin) return { ok: false, message: twin.status === 'failed' ? 'That form was already sent, and the carrier refused it. Fill it in again.' : 'That form was already sent. Nothing was bought twice.' };
    return { ok: false, message: (await labelOpen(db, o.id)) ? 'A label for this order is unfinished. Finish or close it first.' : 'The order changed while you were filling this in. Check it and try again.' };
  }
  const id = Number(claim.meta.last_row_id);

  let made: LabelResult;
  try {
    made = await api.createLabel(carrier, { ...request, labelId: id, reference: labelReference(o.id, id) });
  } catch (e) {
    const refused = e instanceof CarrierRefused;
    await db.prepare("UPDATE shipping_labels SET status = ?2, updated_at = ?3 WHERE id = ?1 AND status = 'creating'").bind(id, refused ? 'failed' : 'unknown', Date.now()).run();
    await addEvent(db, o.id, 'fulfillment', refused ? `${api.name} refused label ${id}` : `No clear answer from ${api.name} about label ${id}`, n.by);
    return { ok: false, message: refused ? (e as Error).message : `${e instanceof Error && e.message ? e.message : api.name} The label may exist all the same: look for it on this page before you make another.` };
  }
  await saveAnswer(db, id, made);
  await addEvent(db, o.id, 'fulfillment', `${test ? 'Test label' : 'Label'} ${id} made with ${api.name}`, n.by);
  const done = await finishLabel(carrier, s, o.id, id, wait);
  return made.note ? { ...done, message: `${done.message} ${api.name} says: ${made.note}` } : done;
}

/** Keeps what the carrier answered. A label that staff closed meanwhile stays closed, but its id at the carrier is kept. */
async function saveAnswer(db: D1Database, id: number, r: LabelResult) {
  await db.prepare("UPDATE shipping_labels SET status = CASE WHEN status IN ('creating', 'unknown') THEN 'waiting' ELSE status END, carrier_ref = ?2, tracking_number = ?3, cost_cents = COALESCE(?4, cost_cents), currency = COALESCE(?6, currency), updated_at = ?5 WHERE id = ?1")
    .bind(id, r.ref, r.tracking, r.costCents, Date.now(), r.currency ?? null).run();
  // After the id: a file that can't be kept must not lose the label. finishLabel notices when it is missing.
  if (r.files?.length) await keepFiles(db, id, r.files).catch((e) => console.error('label file not kept', id, e instanceof Error ? e.name : 'Error'));
}

/**
 * Puts a label the carrier made on the order: the parcel, its tracking number and, when nothing is left, the shipped
 * state, in one batch that only one request can win. Then the same email, webhook and tracking as a parcel typed by hand.
 */
export async function finishLabel(carrier: CarrierCtx, s: Settings, orderId: string, id: number, wait: Wait | null): Promise<Done> {
  const env = carrier.env, db = env.DB;
  const l = await labelOf(db, orderId, id);
  if (!l || l.status !== 'waiting') return l?.status === 'created' ? { ok: true, message: 'The label is on the order.' } : { ok: false, message: 'This label can’t be added to the order.' };
  const api = carrierApi(l.carrier)!;
  if (!l.tracking_number) return { ok: true, message: `${api.name} made the label. Its tracking number isn’t ready yet: use “Check again” in a minute.` };
  if (api.fileOnce && !(await db.prepare("SELECT 1 FROM shipping_label_files WHERE label_id = ?1 AND kind = 'label'").bind(id).first())) {
    return { ok: false, message: `${api.name} made this label, but its file is lost, and ${api.name} gives it only once. ${api.cancelLabel ? 'Cancel' : 'Close'} this label and make a new one.` };
  }
  if (l.test) {
    await db.prepare("UPDATE shipping_labels SET status = 'created', updated_at = ?2 WHERE id = ?1 AND status = 'waiting'").bind(id, Date.now()).run();
    return { ok: true, message: `Test label made. ${api.name} is in test mode, so the order stays unshipped and the buyer gets no email.` };
  }
  const items = JSON.parse(l.items) as Parcel[];
  const lines = parcelLines(await getLines(db, orderId));
  const plan = planParcel(lines, await shippedQuantities(db, orderId), Object.fromEntries(items.map((i) => [i.slug, i.quantity])));
  const at = Date.now();
  // The parcel this batch just added for the label.
  const mine = (cols: string) => `SELECT ${cols} FROM order_shipments s JOIN shipping_labels l ON l.order_id = s.order_id AND l.carrier = s.carrier AND l.tracking_number = s.tracking_number
    WHERE l.id = ?1 AND l.status = 'waiting' AND s.shipped_at = ?2 ORDER BY s.id DESC LIMIT 1`;
  let added = false;
  if (plan.ok) {
    const res = await db.batch([
      db.prepare(
        `INSERT INTO order_shipments (order_id, carrier, tracking_number, shipped_at, created_by)
         SELECT order_id, carrier, tracking_number, ?2, created_by FROM shipping_labels
          WHERE id = ?1 AND status = 'waiting' AND EXISTS (SELECT 1 FROM orders WHERE id = shipping_labels.order_id AND status = 'paid')
            AND (SELECT COUNT(*) FROM order_shipments WHERE order_id = shipping_labels.order_id) = parcels_before`,
      ).bind(id, at),
      ...items.map((i) => db.prepare(`INSERT INTO order_shipment_items (shipment_id, slug, quantity) ${mine('s.id, ?3, ?4')}`).bind(id, at, i.slug, i.quantity)),
      db.prepare(`UPDATE shipping_labels SET status = 'created', shipment_id = (${mine('s.id')}), updated_at = ?2 WHERE id = ?1 AND status = 'waiting' AND EXISTS (${mine('1')})`).bind(id, at),
      ...(plan.completes ? [db.prepare("UPDATE orders SET status = 'shipped', updated_at = ?3 WHERE id = ?4 AND status = 'paid' AND EXISTS (SELECT 1 FROM shipping_labels WHERE id = ?1 AND status = 'created' AND updated_at = ?2)").bind(id, at, new Date(at).toISOString(), orderId)] : []),
    ]);
    added = res[1 + items.length].meta.changes === 1;
  }
  if (!added) {
    const now = await labelOf(db, orderId, id);
    if (now?.status === 'created') return { ok: true, message: 'The label is on the order.' };
    // The order moved on by itself (cancelled, or shipped some other way). The label exists and can still be printed or cancelled.
    await db.prepare("UPDATE shipping_labels SET status = 'created', updated_at = ?2 WHERE id = ?1 AND status = 'waiting'").bind(id, at).run();
    await addEvent(db, orderId, 'fulfillment', `Label ${id} was not added: the order had changed`, l.created_by);
    return { ok: false, message: `${api.name} made the label, but the order had changed, so it was not added. Cancel the label if you don’t need it.` };
  }

  const completes = plan.ok && plan.completes;
  const count = items.reduce((a, i) => a + i.quantity, 0);
  await addEvent(db, orderId, 'fulfillment', `${completes ? 'Shipped' : 'Part shipped'} with ${api.name} · ${l.tracking_number} (${count} item${count === 1 ? '' : 's'})`, l.created_by);
  if (completes) await updateMeta(db, orderId, { tracking_carrier: l.carrier, tracking_number: l.tracking_number, tracking_status: '', tracking_code: '', tracking_checked_at: null, shipped_at: at, delivered_at: null });
  const after = (await getOrder(db, orderId))!;
  if (l.notify && !after.pii_erased_at) {
    const m = await sendMail(env, { to: after.buyer_email, ...orderShippedEmail(s, { ...after, tracking_carrier: l.carrier, tracking_number: l.tracking_number }, await orderLink(env, orderId), completes ? undefined : 'part') });
    await addEvent(db, orderId, 'email', m.ok ? 'Shipping email sent to the buyer' : `Shipping email failed: ${m.error}`);
  }
  if (completes) {
    await emitWebhook(env, 'order.shipped', orderId, { ctx: wait });
    if (wait && hasLiveTracking(l.carrier)) wait.waitUntil(refreshTracking(env, [after]));
  }
  return { ok: true, message: completes ? 'Label made, and the order is marked as shipped.' : 'Label made. The rest of the order is still to ship.' };
}

/** "Check again" on an unfinished label: reads it at the carrier, or looks for the one whose answer was lost. */
export async function recoverLabel(ctx: CarrierCtx, s: Settings, orderId: string, id: number, number: string, wait: Wait | null): Promise<Done> {
  const db = ctx.env.DB;
  const l = await labelOf(db, orderId, id);
  const carrier: CarrierCtx = { ...ctx, test: !!l?.test };
  const api = l ? carrierApi(l.carrier) : null;
  if (!l || !api || !(l.status === 'unknown' || l.status === 'waiting' || (l.status === 'creating' && isStale(l)))) return { ok: false, message: 'There is nothing to check on this label.' };
  try {
    if (l.status === 'waiting') {
      if (!l.tracking_number && api.checkLabel) await saveAnswer(db, id, await api.checkLabel(carrier, l.carrier_ref));
    } else {
      if (!api.findLabel) return { ok: false, message: `Check your ${api.name} account.` };
      const found = await api.findLabel(carrier, { reference: labelReference(orderId, id), since: l.created_at, number });
      if (!found) return { ok: false, message: `${api.name} has no such label. If your ${api.name} account doesn’t show one either, close this label and make a new one.` };
      // A number typed by mistake could belong to another order's label.
      if (await db.prepare('SELECT 1 FROM shipping_labels WHERE carrier = ?1 AND carrier_ref = ?2 AND id <> ?3').bind(l.carrier, found.ref, id).first()) return { ok: false, message: 'That number belongs to another label in this shop.' };
      await saveAnswer(db, id, found);
    }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : `${api.name} did not answer.` };
  }
  return finishLabel(carrier, s, orderId, id, wait);
}

/**
 * True while a label's parcel can come off its order. Not once the order was delivered, returned, exchanged or erased:
 * going back to paid would clear the dates retention counts from, and the buyer's details would never be erased.
 */
const MOVABLE = `NOT EXISTS (SELECT 1 FROM cms_order_meta WHERE order_id = ?3 AND (delivered_at IS NOT NULL OR pii_erased_at IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM order_returns WHERE order_id = ?3 OR exchange_order_id = ?3)`;

/**
 * Closes the label and takes its parcel off the order; an order that was complete goes back to paid. An order that can't
 * go back (MOVABLE) keeps its parcel and only the label is closed. `from` is the state the label must still be in.
 */
async function removeFromOrder(db: D1Database, l: LabelRow, from: LabelStatus, by: string, what: string): Promise<'removed' | 'kept' | null> {
  const at = Date.now();
  const own = `SELECT s.id FROM order_shipments s JOIN shipping_labels l ON l.shipment_id = s.id AND l.order_id = s.order_id WHERE l.id = ?1 AND l.status = ?2 AND l.order_id = ?3 AND ${MOVABLE}`;
  const res = await db.batch([
    db.prepare(`UPDATE cms_order_meta SET tracking_number = '', tracking_status = '', tracking_code = '', shipped_at = NULL, updated_at = ?4
      WHERE order_id = ?3 AND EXISTS (SELECT 1 FROM orders WHERE id = ?3 AND status = 'shipped') AND EXISTS (${own})`).bind(l.id, from, l.order_id, at),
    db.prepare(`UPDATE orders SET status = 'paid', updated_at = ?4 WHERE id = ?3 AND status = 'shipped' AND EXISTS (${own})`).bind(l.id, from, l.order_id, new Date(at).toISOString()),
    db.prepare(`DELETE FROM order_shipment_items WHERE shipment_id IN (${own})`).bind(l.id, from, l.order_id),
    db.prepare(`DELETE FROM order_shipments WHERE id IN (${own})`).bind(l.id, from, l.order_id),
    db.prepare(`UPDATE shipping_labels SET status = 'cancelled', shipment_id = CASE WHEN ${MOVABLE} THEN NULL ELSE shipment_id END, updated_at = ?4 WHERE id = ?1 AND status = ?2`).bind(l.id, from, l.order_id, at),
  ]);
  if (res[4].meta.changes !== 1) return null;
  await db.prepare('DELETE FROM shipping_label_files WHERE label_id = ?1').bind(l.id).run();
  const kept = l.shipment_id !== null && res[3].meta.changes === 0;
  await addEvent(db, l.order_id, 'fulfillment', `${what}${kept ? '. Its parcel stays on the order' : ''}`, by);
  return kept ? 'kept' : 'removed';
}
const KEPT = 'The order and its parcel stay as they are, because it was delivered, returned or erased.';

export async function cancelLabel(ctx: CarrierCtx, orderId: string, id: number, by: string): Promise<Done> {
  const db = ctx.env.DB;
  const l = await labelOf(db, orderId, id);
  const carrier: CarrierCtx = { ...ctx, test: !!l?.test };
  const api = l ? carrierApi(l.carrier) : null;
  if (!l || !api?.cancelLabel || !l.carrier_ref || !(l.status === 'created' || l.status === 'waiting' || isStale(l))) return { ok: false, message: api?.noCancel ?? 'This label can’t be cancelled.' };
  // Claimed, so two clicks ask the carrier once. OR IGNORE: another unfinished label of this order holds the place.
  const claim = await db.prepare("UPDATE OR IGNORE shipping_labels SET status = 'cancelling', updated_at = ?3 WHERE id = ?1 AND status = ?2 AND updated_at = ?4").bind(id, l.status, Date.now(), l.updated_at).run();
  if (claim.meta.changes !== 1) return { ok: false, message: 'This label is already being worked on, or another label of this order is unfinished.' };
  try {
    await api.cancelLabel(carrier, l.carrier_ref);
  } catch (e) {
    const back = l.status === 'cancelling' ? (l.shipment_id === null && !l.tracking_number ? 'waiting' : 'created') : l.status;
    await db.prepare("UPDATE shipping_labels SET status = ?2, updated_at = ?3 WHERE id = ?1 AND status = 'cancelling'").bind(id, back, Date.now()).run();
    return { ok: false, message: `${e instanceof Error ? e.message : api.name}${e instanceof CarrierRefused ? '' : ` It may be cancelled all the same: check your ${api.name} account.`}` };
  }
  const done = await removeFromOrder(db, l, 'cancelling', by, `Label ${id} cancelled with ${api.name}`);
  if (done === 'kept') return { ok: true, message: `Label cancelled. ${KEPT}` };
  return { ok: true, message: 'Label cancelled. If the buyer already got its tracking number, tell them.' };
}

/** Closes a label here without asking the carrier: it was never made, or staff dealt with it in the carrier's account. */
export async function dropLabel(db: D1Database, orderId: string, id: number, by: string): Promise<Done> {
  const l = await labelOf(db, orderId, id);
  if (!l || !(l.status === 'unknown' || l.status === 'waiting' || l.status === 'created' || isStale(l))) return { ok: false, message: 'This label can’t be closed now.' };
  const ok = await removeFromOrder(db, l, l.status, by, `Label ${id} closed by hand${l.tracking_number ? ` (${l.tracking_number})` : ''}`);
  return ok ? { ok: true, message: `Label closed. Nothing was sent to the carrier.${ok === 'kept' ? ` ${KEPT}` : ''}` } : { ok: false, message: 'This label changed meanwhile. Check it again.' };
}

/** The file to print: from the carrier each time it is asked for, or the one kept because the carrier gives it once. */
export async function labelFile(ctx: CarrierCtx, l: LabelRow, kind: LabelDoc['kind'] = 'label'): Promise<LabelDoc> {
  const api = carrierApi(l.carrier);
  if (!l.carrier_ref || l.status === 'cancelled') throw new CarrierRefused('This label has no file.');
  let why: unknown = null;
  if (kind === 'label' && api?.getLabelFile) {
    try { return { kind, mime: 'application/pdf', bytes: await api.getLabelFile({ ...ctx, test: !!l.test }, l.carrier_ref) }; } catch (e) { why = e; }
  }
  const kept = await keptFile(ctx.env.DB, l.id, kind);
  if (kept) return kept;
  throw why ?? new CarrierRefused(`This file is not here any more. The shop keeps it for ${LABEL_FILE_DAYS} days, and not after the order's details are erased.`);
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { isLocal, timeText } from '../core/localDelivery';
import { awaitsBalance, balanceCents, onTerms } from '../core/deposits';
import { addonLines, lineTotal } from '../lib/addons';
import type { FC } from 'hono/jsx';
import type { OrderLine, OrderView, Settings } from '../types';
import { awaitingApproval, bitcoinDue, invoiceTotal, orderValue } from '../lib/orders';
import { reverseNote, vatRows } from '../lib/taxView';
import { paymentPolicy, productImageUrl } from '../lib/site';
import { dutyOnDelivery } from '../core/duties';
import { billedAs, chosenAmountText, fmtDate, money, relTime } from '../lib/util';
import { carrierName, carrierOf, trackingLink } from '../lib/carrierChoice';
import type { ShipmentRow } from '../core/shipments';
import { AddressBlock, FulBadge, Icon, orderAddress, PayBadge } from './ui';
import type { DigitalBlock } from '../lib/mail';
import { formatBytes } from '../core/digital';
import { explorerUrl, txidList } from '../lib/txid';
import type { PickupView } from '../lib/pickup';
import { dateLocale, t, tj } from '../i18n/index.ts';
import { formatShipDate } from '../core/backorders';
import { orderDiscounts } from '../core/discounts';

/** The order's downloads and license keys (lib/digital.ts digitalBlock). */
export const DownloadsCard: FC<{ d: DigitalBlock; paid: boolean; contact: string }> = ({ d, paid, contact }) => (
  <div class="card" id="downloads">
    <div class="card-h"><h2 class="hstack"><Icon name="download" /> {t('Downloads')}</h2></div>
    {!paid ? <p class="muted m-0">{t('Your downloads open here and arrive by email once the payment confirms.')}</p> : null}
    {d.items.map((it) => {
      const a = it.access;
      return (
        <div class="dl-item">
          <div class="fw-6">{it.name}</div>
          {paid && a ? (
            a.state === 'ok' ? (
              <>
                <ul class="dl-files">
                  {it.files.map((f) => <li>{f.url ? <a href={f.url} rel="nofollow noopener" download>{f.name}</a> : f.name} <span class="muted">· {formatBytes(f.size)}</span></li>)}
                </ul>
                {it.files.length ? <p class="hint m-0">{[a.maxDownloads ? t('{n} of {max} downloads used', { n: a.downloads, max: a.maxDownloads }) : a.downloads === 1 ? t('1 download so far') : t('{n} downloads so far', { n: a.downloads }), a.expiresAt ? t('links work until {date}', { date: fmtDate(a.expiresAt, false) }) : ''].filter(Boolean).join(' · ')}</p> : null}
              </>
            ) : <p class="muted m-0">{a.state === 'revoked' ? t('Downloads for this order are closed.') : a.state === 'expired' ? t('The download period has ended.') : t('All downloads for this order have been used.')} {t('Write to {email} if you need the files again.', { email: contact })}</p>
          ) : null}
          {it.keys.length ? (
            <div class="dl-keys">
              <div class="lbl">{it.keys.length === 1 ? t('License key') : t('License keys')}</div>
              {it.keys.map((k) => k.key
                ? <code class="dl-key">{k.key}</code>
                : <div class="muted">{tj('Key ending in {hint}: shown once on this page and sent to your email.', { hint: <span class="mono">{k.hint}</span> })}</div>)}
            </div>
          ) : null}
        </div>
      );
    })}
    {paid && d.pendingKeys ? <p class="notice m-0">{d.pendingKeys === 1 ? t('1 license key is on the way. We’ll email it shortly.') : t('{n} license keys are on the way. We’ll email them shortly.', { n: d.pendingKeys })}</p> : null}
  </div>
);

/** Customer-facing order status (account page and guest link). */
/** r***@g***.com: enough for the buyer to recognise, useless to anyone else. */
export function maskEmail(email: string): string {
  const [user, domain = ''] = email.split('@');
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${user.slice(0, 1)}***@${host.slice(0, 1)}***${tld}`;
}

/**
 * `full` = the signed-in, verified owner. Guest links (in emails, never
 * expiring) show only city and country and a masked email: a forwarded or
 * leaked link must not reveal a home address.
 */
/**
 * A pickup order's card (lib/pickup.ts pickupFor). Before payment only the area: the address, instructions and the
 * pickup code are in `p` only once the order is paid, so this view cannot show them earlier.
 */
export const PickupCard: FC<{ o: OrderView; p: PickupView; contact: string }> = ({ o, p, contact }) => {
  const closed = o.status === 'cancelled' || o.status === 'expired';
  const title = closed ? t('Pickup') : !p.revealed ? t('Pickup after payment') : o.status === 'paid' ? t('We are preparing your order for pickup')
    : o.delivered_at ? t('Picked up') : t('Ready for pickup');
  return (
    <div class="card" id="pickup">
      <div class="card-h"><h2 class="hstack"><Icon name="store" /> {title}</h2></div>
      {p.area ? <p class="m-0">{tj('{label} {area}', { label: <span class="muted">{t('Area:')}</span>, area: p.area })}</p> : null}
      {!p.revealed ? (
        <p class="muted" style="margin:6px 0 0">{closed ? t('This order was not paid, so there is nothing to collect.') : t('The pickup address and your pickup code appear here, and in the payment email, once the order is paid.')}</p>
      ) : (
        <>
          {o.status === 'paid' ? <p class="muted" style="margin:6px 0 0">{t('We\'ll email you when it is ready. Please wait for that email before you come.')}</p> : null}
          {o.status === 'shipped' && !o.delivered_at ? <p class="muted" style="margin:6px 0 0">{t('Your order is waiting for you. Bring your pickup code.')}</p> : null}
          <dl class="kv" style="margin-top:10px">
            <dt>{t('Address')}</dt><dd>{p.address ?? t('Write to {email} and we’ll tell you where to collect it.', { email: contact })}</dd>
            {p.instructions ? <><dt>{t('Instructions')}</dt><dd style="white-space:pre-wrap">{p.instructions}</dd></> : null}
            {p.code && !o.delivered_at ? <><dt>{t('Pickup code')}</dt><dd><code class="pickup-code">{p.code}</code></dd></> : null}
          </dl>
        </>
      )}
    </div>
  );
};

export const OrderStatusView: FC<{ /** The shop's own words in the page's language. */ say?: (text: string) => string; o: OrderView; lines: OrderLine[]; s: Settings; full?: boolean; parcels?: ShipmentRow[]; digital?: DigitalBlock | null; reviewLinks?: { name: string; url: string }[]; pickup?: PickupView | null; exchange?: { replaces: string | null; replacedBy: string[] }; change?: { due_cents: number; value_cents: number; checkout_link: string | null; items: { name: string; quantity: number }[] } | null; owed?: number; /** Where the buyer pays the rest of a pre-order paid with a deposit. */ payRest?: string | null }> = ({ o, lines, s, full = false, parcels = [], digital = null, reviewLinks = [], pickup = null, exchange, change = null, owed = 0, payRest = null, say = (x) => x }) => {
  const email = o.pii_erased_at || !o.buyer_email ? '' : full ? o.buyer_email : maskEmail(o.buyer_email);
  const policy = paymentPolicy;
  const invoiced = o.status !== 'reserved' && !awaitingApproval(o);
  const split = awaitsBalance(o);
  // On payment terms: it ships first and is paid by its due date.
  const later = onTerms(o), late = later && !!o.balance_due_at && o.balance_due_at < Date.now();
  const paid = !later && ((o.status === 'paid' && !split) || o.status === 'shipped');
  const accountable = o.terms_days != null && o.status !== 'reserved';
  const shipped = o.status === 'shipped';
  const delivered = shipped && !!o.delivered_at;
  const closed = o.status === 'cancelled' || o.status === 'expired';
  const tUrl = trackingLink(s, o.tracking_carrier, o.tracking_number);
  const tName = carrierOf(s, o.tracking_carrier)?.name;
  const txids = txidList(o.payment_txids);
  const digitalOnly = o.delivery === 'digital' || (lines.length > 0 && lines.every((l) => l.digital));
  const atCounter = o.channel === 'pos';
  const isPickup = !digitalOnly && o.shipping_kind === 'pickup';
  const isLocker = !digitalOnly && o.shipping_kind === 'locker';
  return (
    <div class="stack">
      {/* Shown by shop.js to a buyer who came from a shop front of the owner's own. */}
      <p class="m-0" data-front-only hidden><a class="btn btn-soft" href="/shop" data-back-to-front="ordered">{t('Back to the shop')}</a></p>
      <div class="spread">
        <div>
          <h1>{t('Order {id}', { id: o.id })}</h1>
          <div class="muted">{t('Placed {date}', { date: fmtDate(o.created_ms) })}{o.po_number ? ` · ${t('Your reference: {number}', { number: o.po_number })}` : ''}</div>
        </div>
        <div class="hstack"><PayBadge o={o} /> <FulBadge o={o} /></div>
      </div>

      {closed ? (
        <div class="banner">{o.status === 'cancelled' ? t('This order was cancelled.') : t('This order expired.')} {t('Questions? Write to {email}.', { email: s.contact_email })}</div>
      ) : (
        <div class="steps">
          <div class="st done">{t('Requested')}</div>
          <div class={`st ${invoiced ? 'done' : ''}`}>{accountable ? t('Accepted') : t('Invoiced')}</div>
          {o.deposit_cents != null ? <div class={`st ${split || paid ? 'done' : ''}`}>{t('Deposit paid')}</div> : null}
          {accountable ? null : <div class={`st ${paid ? 'done' : ''}`}>{t('Paid')}</div>}
          {digitalOnly || atCounter ? null : <div class={`st ${shipped ? 'done' : ''}`}>{isPickup ? t('Ready for pickup') : isLocal(o) ? t('Out for delivery') : t('Shipped')}</div>}
          <div class={`st ${delivered ? 'done' : ''}`}>{atCounter ? t('Handed over') : digitalOnly ? t('Downloads ready') : isPickup ? t('Picked up') : t('Delivered')}</div>
          {accountable ? <div class={`st ${paid ? 'done' : ''}`}>{t('Paid')}</div> : null}
        </div>
      )}

      {exchange?.replaces ? <div class="notice">{t('This order replaces items you returned from order {id}.', { id: exchange.replaces })}</div> : null}
      {exchange?.replacedBy.map((id) => <div class="notice">{t('Items from this order are being exchanged. The replacement is order {id}.', { id })}</div>)}

      {later ? (
        <div class="card" data-later>
          <div class="spread">
            <div><h2>{late ? t('Payment overdue') : t('Payment due {date}', { date: fmtDate(o.balance_due_at ?? 0, false) })}</h2><div class="muted">{late
              ? t('{amount} was due on {date}. Pay it now, in on-chain Bitcoin.', { amount: money(balanceCents(o)), date: fmtDate(o.balance_due_at ?? 0, false) })
              : t('There is {amount} to pay, in on-chain Bitcoin. The BTC amount is worked out when you pay.', { amount: money(balanceCents(o)) })}</div></div>
            {payRest ? <form method="post" action={payRest}><button class="btn btn-lg btn-primary" type="submit">{t('Pay now')}</button></form> : null}
          </div>
        </div>
      ) : null}
      {split ? (
        <div class="card" data-rest>
          <div class="spread">
            <div><h2>{o.balance_requested_at ? t('Time to pay the rest') : t('Your deposit is paid')}</h2><div class="muted">{o.balance_requested_at
              ? t('Your pre-order is ready: {amount} is left to pay, in on-chain Bitcoin, by {date}. It ships once that is paid.', { amount: money(balanceCents(o)), date: fmtDate(o.balance_due_at ?? 0, false) })
              : t('{amount} is left to pay. We’ll email you when it is time, or pay it now. Your order ships once it is paid.', { amount: money(balanceCents(o)) })}</div></div>
            {payRest ? <form method="post" action={payRest}><button class={`btn btn-lg${o.balance_requested_at ? ' btn-primary' : ''}`} type="submit">{t('Pay the rest')}</button></form> : null}
          </div>
        </div>
      ) : null}
      {change && o.status === 'paid' ? (
        <div class="card" data-change>
          <div class="spread">
            <div><h2>{t('A change to your order is waiting for payment')}</h2><div class="muted">{t('Pay the difference of {amount} in on-chain Bitcoin. Your order ships once it is paid.', { amount: money(change.due_cents) })}</div></div>
            {change.checkout_link ? <a class="btn btn-primary btn-lg" href={change.checkout_link}>{t('Pay the difference')}</a> : null}
          </div>
          <p class="mt-8"><b>{t('Your order after the change:')}</b> {change.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}. {t('New order total: {amount}', { amount: money(change.value_cents) })}</p>
        </div>
      ) : null}
      {owed && !closed ? <div class="notice">{t('The items of this order were changed: {amount} is owed to you and the shop refunds it separately.', { amount: money(owed) })}</div> : null}
      {o.status === 'reserved' ? (
        <div class="card"><h2>{t('Order request received')}</h2><p class="muted" style="margin:4px 0 0">{o.terms_days ? t('Your items are reserved. We’ll email you when the order is accepted. Your company then has {days} days to pay.', { days: o.terms_days }) : t('Your items are reserved. We\'ll email an on-chain Bitcoin invoice with the shipping cost included.')}</p></div>
      ) : null}
      {isPickup && pickup ? <PickupCard o={o} p={pickup} contact={s.contact_email} /> : null}
      {o.status === 'awaiting_payment' && awaitingApproval(o) && o.flag !== 'invoice_expired' && o.flag !== 'needs_attention' ? (
        <div class="card"><h2>{t('Waiting for the shop to confirm')}</h2><p class="muted" style="margin:4px 0 0">{t('Your items are reserved. We\'ll email you the invoice with the final amount, shipping included, as soon as the order is confirmed. Nothing to pay yet.')}</p></div>
      ) : null}
      {o.status === 'awaiting_payment' && !awaitingApproval(o) && o.flag !== 'invoice_expired' && o.flag !== 'needs_attention' && o.flag !== 'processing' && o.checkout_link ? (
        <div class="card">
          <div class="spread">
            <div><h2>{t('Waiting for your payment')}</h2><div class="muted">{t('Pay {amount} in on-chain Bitcoin. The BTC amount is fixed for {hours} hours after the invoice is sent.', { amount: money(bitcoinDue(o)), hours: policy.invoiceExpiryHours })}</div></div>
            <a class="btn btn-primary btn-lg" href={o.checkout_link}>{t('Pay invoice')}</a>
          </div>
        </div>
      ) : null}
      {o.flag === 'processing' && o.status === 'awaiting_payment' ? (
        <div class="card"><h2>{t('Payment received — confirming')}</h2><p class="muted" style="margin:4px 0 0">{t('We’ve seen your transaction. The order counts as paid after {n} confirmations; nothing to do.', { n: policy.confirmationsBeforeShipment })}</p></div>
      ) : null}
      {o.flag === 'invoice_expired' && o.status === 'awaiting_payment' && o.invoice_hold === 'pending' ? (
        <div class="card"><h2>{t('The order was not confirmed in time')}</h2><p class="muted" style="margin:4px 0 0">{o.stock_release_at
          ? t('The shop did not confirm this order in time and nothing was charged. Your items stay reserved until {date}. Write to {email} if you still want them.', { date: fmtDate(o.stock_release_at), email: s.contact_email })
          : t('The shop did not confirm this order in time and nothing was charged. Write to {email} if you still want the items.', { email: s.contact_email })}</p></div>
      ) : null}
      {o.flag === 'invoice_expired' && o.status === 'awaiting_payment' && o.invoice_hold !== 'pending' ? (
        <div class="card"><h2>{t('The invoice expired')}</h2><p class="muted" style="margin:4px 0 0">{o.stock_release_at
          ? t('No payment arrived in the {hours}-hour window. Your items stay reserved until {date}. Write to {email} if you still want them.', { hours: policy.invoiceExpiryHours, date: fmtDate(o.stock_release_at), email: s.contact_email })
          : t('No payment arrived in the {hours}-hour window. Reply to the invoice email or write to {email} if you still want the items.', { hours: policy.invoiceExpiryHours, email: s.contact_email })}</p></div>
      ) : null}
      {o.flag === 'needs_attention' && !closed ? (
        <div class="card"><h2>{t('We\'re checking your payment')}</h2><p class="muted" style="margin:4px 0 0">{email ? t('We’ll contact you at {email}. You can also write to {contact}.', { email, contact: s.contact_email }) : t('We’ll contact you at the email on the order. You can also write to {contact}.', { contact: s.contact_email })}</p></div>
      ) : null}

      {paid && !o.pii_erased_at && s.txid_explorer && txids.length ? (
        <div class="card">
          <h2 style="margin-bottom:4px">{t('Your payment')}</h2>
          <p class="muted mt-0">{txids.length > 1 ? t('Transactions on the Bitcoin network. The link opens a public block explorer, which can see that someone looked this up.') : t('Transaction on the Bitcoin network. The link opens a public block explorer, which can see that someone looked this up.')}</p>
          <ul class="dl-files">{txids.map((t) => <li><a class="mono" href={explorerUrl(s.txid_explorer, t)} target="_blank" rel="noopener noreferrer nofollow">{t.slice(0, 12)}…{t.slice(-8)} ↗</a></li>)}</ul>
        </div>
      ) : null}

      {o.preorder_note && !closed && !shipped ? <div class="notice">{tj('{label} {note}', { label: <b>{t('Pre-order:')}</b>, note: o.preorder_note })}</div> : null}

      {reviewLinks.length && delivered ? (
        <div class="card" id="review-items">
          <div class="card-h"><h2>{t('Review your items')}</h2></div>
          <p class="muted mt-0">{t('A short review helps other shoppers. It shows your first name and initial, with a verified-buyer badge.')}</p>
          <ul class="dl-files">{reviewLinks.map((l) => <li><a href={l.url} rel="nofollow">{l.name}</a></li>)}</ul>
        </div>
      ) : null}

      {digital?.items.length && (!closed || digital.items.some((it) => it.access)) ? <DownloadsCard d={digital} paid={paid || o.status === 'cancelled'} contact={s.contact_email} /> : null}

      {parcels.length > 1 ? (
        <div class="card">
          <div class="card-h"><h2 class="hstack"><Icon name="truck" /> {t('Shipments ({n})', { n: parcels.length })}</h2></div>
          {parcels.map((pc, i) => {
            const u = trackingLink(s, pc.carrier, pc.tracking_number);
            return (
              <dl class="kv" style={i ? 'margin-top:12px' : ''}>
                <dt>{t('Parcel {n}', { n: i + 1 })}</dt><dd>{pc.items.map((it) => `${it.quantity} × ${lines.find((l) => l.slug === it.slug)?.name ?? it.slug}`).join(', ')}</dd>
                <dt>{t('Carrier')}</dt><dd>{carrierName(s, pc.carrier)}</dd>
                <dt>{t('Tracking no.')}</dt><dd class="mono">{pc.tracking_number}{u ? <> · <a href={u} target="_blank" rel="noopener">{t('Track ↗')}</a></> : null}</dd>
                <dt>{t('Shipped')}</dt><dd class="muted">{fmtDate(pc.shipped_at)}</dd>
              </dl>
            );
          })}
        </div>
      ) : null}

      {o.tracking_number && parcels.length <= 1 ? (
        <div class="card">
          <div class="card-h"><h2 class="hstack"><Icon name="truck" /> {t('Shipment')}</h2>{tUrl ? <a class="btn" href={tUrl} target="_blank" rel="noopener">{tName ? t('Track on {carrier} ↗', { carrier: tName }) : t('Track on the carrier’s site ↗')}</a> : null}</div>
          <dl class="kv">
            <dt>{t('Carrier')}</dt><dd>{tName || o.tracking_carrier}</dd>
            <dt>{t('Tracking no.')}</dt><dd class="mono">{o.tracking_number}</dd>
            {o.tracking_status ? <><dt>{t('Status')}</dt><dd>{o.tracking_status}</dd></> : null}
            {o.tracking_checked_at ? <><dt>{t('Updated')}</dt><dd class="muted">{relTime(o.tracking_checked_at)}</dd></> : null}
          </dl>
        </div>
      ) : null}

      <div class="cols">
        <div class="card">
          <h2 style="margin-bottom:6px">{t('Items')}</h2>
          <div class="lines">
            {lines.map((l) => (
              <div class="line">
                {l.image ? <img class="thumb" src={productImageUrl(l.image)} alt="" /> : <div class="thumb"><Icon name="image" /></div>}
                <div style="flex:1;font-weight:600">{l.name}{chosenAmountText(l) ? <div class="muted" style="font-weight:400">{t('Your price: {amount} each', { amount: chosenAmountText(l) ?? '' })}</div> : null}{l.backorder_qty && l.backorder_date && !closed && !shipped ? <div class="muted" style="font-weight:400" data-backorder>{t('On backorder: {n}, ships by {date}', { n: l.backorder_qty, date: formatShipDate(l.backorder_date, dateLocale()) })}</div> : null}{l.components ? <div class="muted" style="font-weight:400">{l.components.map((x) => `${x.quantity} × ${x.name}`).join(', ')}</div> : null}{addonLines(l).map((x) => <div class="muted" style="font-weight:400" data-addons>{x}</div>)}</div>
                <div class="muted">× {l.quantity}</div>
                <div style="min-width:80px;text-align:right">{money(lineTotal(l))}</div>
              </div>
            ))}
          </div>
          <hr />
          <div class="totals">
            <span class="muted">{t('Items')}</span><span>{money(o.subtotal_cents ?? o.total_cents)}</span>
            {orderDiscounts(o).map((d) => <><span class="muted">{t('Discount')}{d.title ? ` (${d.title})` : ''}</span><span>{d.freeShipping ? t('Free shipping') : `−${money(d.amountCents)}`}</span></>)}
            {o.tip_cents ? <><span class="muted">{t('Tip')}</span><span>{money(o.tip_cents)}</span></> : null}
            {o.duty_cents ? <><span class="muted">{t('Import duties and taxes')}</span><span>{money(o.duty_cents)}</span></> : null}
            {atCounter ? null : <><span class="muted">{t('Shipping')}</span><span>{o.shipping_cents != null ? money(o.shipping_cents) : t('Quoted with the invoice')}</span></>}
            {vatRows(o).map((v) => <><span class="muted">{v.label}</span><span>{v.minus ? '−' : ''}{money(v.cents)}</span></>)}
            <span class="grand">{t('Total')}</span><span class="grand">{money(orderValue(o))}</span>
            {o.deposit_cents != null && o.balance_open ? <><span class="muted">{t('Deposit')}</span><span>{money(o.deposit_cents)}</span><span class="muted">{t('To pay later')}</span><span>{money(balanceCents(o))}</span></> : orderValue(o) !== invoiceTotal(o) ? <><span class="muted">{t('Paid')}</span><span>{money(invoiceTotal(o))}</span></> : null}
            {later && o.owed_less_cents ? <><span class="muted">{t('Taken off')}</span><span>−{money(o.owed_less_cents)}</span><span class="muted">{t('To pay')}</span><span>{money(balanceCents(o))}</span></> : null}
            {o.tender_cents ? <><span class="muted">{t('Balance applied')}</span><span>−{money(o.tender_cents)}</span><span class="muted">{t('To pay in Bitcoin')}</span><span>{money(bitcoinDue(o))}</span></> : null}
          </div>
          {dutyOnDelivery(o) ? <p class="muted mb-0" data-duty>{t('Import duties and taxes are not included. You pay them to the carrier on delivery.')}</p> : null}
          {billedAs(o, orderValue(o)) ? <p class="muted mb-0" data-billed>{billedAs(o, orderValue(o))}</p> : null}
          {o.vat_reverse ? <p class="muted mb-0" data-reverse>{reverseNote(o)}{s.tax_vat_number ? <> {t('Seller’s VAT number: {number}', { number: s.tax_vat_number })}</> : null}</p> : null}
        </div>
        <div class="card">
          <h2 style="margin-bottom:8px">{digitalOnly || isPickup || isLocker || atCounter ? t('Delivery') : t('Shipping to')}</h2>
          {isLocal(o) ? <p class="m-0" data-delivery>{timeText(o, dateLocale()) ? <b>{timeText(o, dateLocale())}</b> : t('We deliver it ourselves')}</p> : null}
          {atCounter ? (
            <p class="m-0">{t('Bought in person: nothing ships.')}</p>
          ) : digitalOnly ? (
            <p class="muted">{lines.length && lines.every((l) => l.giftCard) ? t('Gift card: nothing ships. The code is emailed to you once the order is paid.') : t('Digital: nothing ships. Downloads and keys are on this page and in your email.')}</p>
          ) : isPickup ? (
            <p class="m-0">{t('Pickup')}{o.shipping_rate ? ` (${o.shipping_rate})` : ''}{pickup?.area ? `, ${pickup.area}` : ''}. {t('No address was collected.')}</p>
          ) : o.pii_erased_at ? (
            <p class="muted">{t('Shipping details and email removed after delivery.')}</p>
          ) : isLocker ? (
            <div style="line-height:1.6">
              <div>{t('Locker or parcel shop')}{o.shipping_rate ? ` (${o.shipping_rate})` : ''}</div>
              {full ? <div class="mono">{o.buyer_locker}</div> : <p class="muted" style="margin:6px 0 0;font-size:13px">{t('Sign in to see which.')}</p>}
              <div>{o.buyer_country}</div>
            </div>
          ) : full ? (
            <AddressBlock a={orderAddress(o)} />
          ) : (
            <>
              <div style="line-height:1.6">{[o.buyer_city, o.buyer_country].filter(Boolean).join(', ')}</div>
              <p class="muted" style="margin:6px 0 0;font-size:13px">{t('Sign in to see the full address.')}</p>
            </>
          )}
          {email ? (
            <>
              <hr />
              <div class="muted">{t('Emails go to')}</div>
              <div>{email}</div>
            </>
          ) : null}
          {full && !o.pii_erased_at && o.buyer_answers?.length ? (
            <>
              <hr />
              <div data-answers>{o.buyer_answers.map((x) => <div style="margin-bottom:8px"><div class="muted">{say(x.label)}</div><div style="white-space:pre-wrap;overflow-wrap:anywhere">{x.tick ? (x.value === 'Yes' ? t('Yes') : t('No')) : say(x.value)}</div></div>)}</div>
            </>
          ) : null}
        </div>
      </div>
      {o.status === 'awaiting_payment' || change ? <div data-autoreload="30" hidden></div> : null}
    </div>
  );
};

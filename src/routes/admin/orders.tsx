// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
import { isLocal, parseTime, storedTime, timeOf, timeText } from '../../core/localDelivery';
import { deliveryMovedEmail, outForDeliveryEmail } from '../../lib/mail';
import { getProducts } from '../../core/catalog';
import { asStaffFor } from '../../lib/catalogs';
import type { ReserveOrderInput } from '../../core/stock';
import { addressesOf, getCompany, membersOf } from '../../lib/companies';
import { mostOf } from '../../core/quantityRules';
import { awaitsBalance, BALANCE_FIRST, balanceCents, depositPcts, onTerms, owes } from '../../core/deposits';
import { loadTerms, TermsOffer, TermsSection } from './terms';
import { refreshBalance, stopBalance } from '../../lib/balances';
import { BalanceSection, loadBalance } from './balance';
import { AddonDefs, AddonFields, readPicks } from '../../views/addonForm';
import { addonLines, lineTotal, staffLines } from '../../lib/addons';
import { retentionPolicy } from '../../core/retentionPolicy';
import { quoteShipping } from '../../core/shipping';
import { formatShipDate, readBackorderDates, today } from '../../core/backorders';
import { taxMode } from '../../core/vat';
import { NO_TAX, netShipping, stampedTerms, taxLinesOf, taxTermsFor } from '../../core/orderTax';
import { isEuCountry, parseBuyerVat } from '../../core/euVat';
import { countryCode } from '../../core/countries';
import { lineStockText, orderStockAt } from '../../core/locations';
import { decideVat, type VatDecision } from '../../lib/vies';
import { checkLine, vatRows } from '../../lib/taxView';
import { dutyOnDelivery, dutyTermsFor } from '../../core/duties';
import { countryLock, redutyForCountry, retaxForCountry } from '../../lib/orderTax';
import { shippingZones } from '../../lib/shipping';
import { Hono } from 'hono';
import { raw } from 'hono/html';
import type { Context } from 'hono';
import type { AppEnv, OrderLine, OrderView } from '../../types';
import { digitalBlock, resetAccess, revokeAccess } from '../../lib/digital';
import { flash } from '../../lib/auth';
import { btcpayReady, retryAutoInvoice } from '../../lib/autoInvoice';
import { appOfShop } from '../../lib/paymentApp';
import { invoiceAdminUrl } from '../../lib/btcpay';
import { downloadsEmail, orderShippedEmail, pickupReadyEmail, sendMail, type DigitalBlock } from '../../lib/mail';
import { pickupFor, pickupForStaff } from '../../lib/pickup';
import { normalizePickupCode, pickupCodeIndexInput, PICKUP_CODE_RE } from '../../core/shipping';
import {
  addEvent, awaitingApproval, bitcoinDue, canSendInvoice, closeOrder, declineOrder, emailInvoice, erasePii, getLines, getOrder, invoiceTotal, markPaid, ORDER_SELECT, orderLink, orderValue,
  refreshFromBtcpay, sendInvoice, updateMeta,
} from '../../lib/orders';
import { needsAddress, reopenBlocked, reopenOrder } from '../../lib/reopen';
import { defaultShipping } from '../../lib/settings';
import { CURRENCY, createOrderId, loadProducts, paymentPolicy, productImageUrl, readAllStock, reserveOrder, StockError } from '../../lib/site';
import { hasLiveTracking, refreshTracking } from '../../lib/tracking';
import { creditOn } from '../../lib/credit';
import { cardsOfOrder } from '../../lib/giftcards';
import { GiftCardRow } from './giftCards';
import { centsToInput, chosenAmountText, fmtDate, isEmail, money, moneyOn, now, parseMoney, str } from '../../lib/util';
import { carrierName, carrierOf, moreChoices, shipChoices, trackingLink } from '../../lib/carrierChoice';
import { AddressBlock, Banner, EmptyState, FulBadge, Icon, PageHeader, Pager, PayBadge, ProductBadge, orderAddress, Amount } from '../../views/ui';
import { eidx, openOrders, orderSealKeys, sealOrderPii } from '../../lib/pii';
import { DEFAULT_COUNTRY, OPTIONAL_ACK } from '../../core/store';
import { like, logAccess, logActivity, OrderTable, PAGE_SIZE, pageNum, render, who } from './common';
import { loadExchanged, loadOrderTags, giftContext, loadRefunds, loadReturnRequests, loadReturns, RefundsCard, ReturnsCard, TagsCard } from './orderTools';
import { isOwner } from '../../lib/permissions';
import { exchangeLinks } from '../../lib/exchanges';
import { changeView, pendingChange, refreshChange } from '../../lib/orderEdits';
import { addShipment, clearShipments, listShipments, planParcel, remaining, shippedQuantities } from '../../core/shipments';
import { can, canOpen } from '../../lib/permissions';
import { emitWebhook } from '../../lib/webhooks';
import { explorerUrl, txidList } from '../../lib/txid';
import { addOrderTags, allOrderTags, orderTagsOf, removeOrderTags } from '../../lib/orderTags';
import { parseOrderTags } from '../../core/orderTags';
import { orderDiscounts } from '../../core/discounts';
import { labelOpen } from '../../lib/parcels/labels';
import { LabelSection, loadLabels } from './labels';

const r = new Hono<AppEnv>();


const TABS: [key: string, label: string, where: string][] = [
  ['all', 'All', '1=1'],
  ['requests', 'Requests', "o.status = 'reserved'"],
  ['unpaid', 'Invoiced', "o.status = 'awaiting_payment'"],
  ['attention', 'Needs attention', "(m.flag = 'needs_attention' OR (m.flag = 'invoice_expired' AND o.status = 'awaiting_payment'))"],
  ['balance', 'Deposit paid', "o.status = 'paid' AND o.balance_open = 1 AND o.terms_days IS NULL"],
  ['to_ship', 'Unfulfilled', "o.status = 'paid' AND (o.balance_open = 0 OR o.terms_days IS NOT NULL)"],
  ['terms', 'Payment due', "o.status IN ('paid', 'shipped') AND o.balance_open = 1 AND o.terms_days IS NOT NULL"],
  ['overdue', 'Overdue', "o.status IN ('paid', 'shipped') AND o.balance_open = 1 AND o.terms_days IS NOT NULL AND ob.due_at < CAST(strftime('%s', 'now') AS INTEGER) * 1000"],
  ['shipped', 'Fulfilled', "o.status = 'shipped'"],
  ['closed', 'Closed', "o.status IN ('cancelled','expired')"],
];

// ── Saved views: a named tab + tag the whole team can open in one click ──────
const MAX_VIEWS = 12;
r.post('/views', async (c) => {
  const f = await c.req.parseBody();
  const name = str(f.name, 40).trim();
  const tab = TABS.find((t) => t[0] === f.tab)?.[0] ?? 'all';
  const tag = parseOrderTags(typeof f.tag === 'string' ? f.tag : '')[0] ?? '';
  const n = (await c.env.DB.prepare('SELECT COUNT(*) n FROM order_views').first<{ n: number }>())?.n ?? 0;
  if (!name) flash(c, 'err', 'Give the view a name.');
  else if (n >= MAX_VIEWS) flash(c, 'err', `You can keep up to ${MAX_VIEWS} saved views. Delete one first.`);
  else {
    await c.env.DB.prepare('INSERT INTO order_views(name, tab, tag, created_at) VALUES (?, ?, ?, ?)').bind(name, tab, tag, now()).run();
    await logActivity(c, `Saved order view “${name}”`);
    flash(c, 'ok', 'View saved.');
  }
  return c.redirect(`/admin/orders?tab=${tab}${tag ? `&tag=${encodeURIComponent(tag)}` : ''}`, 303);
});

r.post('/views/:id/delete', async (c) => {
  const v = await c.env.DB.prepare('SELECT name FROM order_views WHERE id = ?').bind(c.req.param('id')).first<{ name: string }>();
  if (v) {
    await c.env.DB.prepare('DELETE FROM order_views WHERE id = ?').bind(c.req.param('id')).run();
    await logActivity(c, `Deleted order view “${v.name}”`);
    flash(c, 'ok', 'View deleted.');
  }
  return c.redirect('/admin/orders', 303);
});

r.get('/', async (c) => {
  const tab = TABS.find((t) => t[0] === c.req.query('tab')) ?? TABS[0];
  const q = str(c.req.query('q'), 100);
  const page = pageNum(c);
  const where = [tab[2]];
  const binds: any[] = [];
  const tag = parseOrderTags(c.req.query('tag'))[0] ?? '';
  if (tag) { where.push('EXISTS (SELECT 1 FROM order_tags g WHERE g.order_id = o.id AND g.tag = ?)'); binds.push(tag); }
  const tagsInUse = await allOrderTags(c.env.DB);
  const { results: views } = await c.env.DB.prepare('SELECT id, name, tab, tag FROM order_views ORDER BY name').all<{ id: number; name: string; tab: string; tag: string }>();
  const viewHref = (v: { tab: string; tag: string }) => `/admin/orders?tab=${v.tab}${v.tag ? `&tag=${encodeURIComponent(v.tag)}` : ''}`;
  const onView = views.find((v) => v.tab === tab[0] && v.tag === tag);
  const qs = `${tag ? `&tag=${encodeURIComponent(tag)}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  if (q) {
    // Buyer details are sealed: search by order id, tracking number, an exact email or a pickup code (their blind indexes).
    where.push("(o.id LIKE ? ESCAPE '\\' OR m.tracking_number = ? OR o.buyer_email_idx = ? OR o.pickup_code_idx = ? OR o.po_number = ? COLLATE NOCASE)");
    const code = normalizePickupCode(q);
    binds.push(like(q), q, isEmail(q) ? await eidx(q) : '-', PICKUP_CODE_RE.test(code) ? await eidx(pickupCodeIndexInput(code)) : '-', q.trim());
  }
  const { results } = await c.env.DB.prepare(`${ORDER_SELECT} WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`)
    .bind(...binds, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all<OrderView>();
  await openOrders(results);
  const own = await c.env.DB.prepare("SELECT EXISTS (SELECT 1 FROM shipping_rates WHERE local_codes <> '') OR EXISTS (SELECT 1 FROM orders WHERE local_delivery IS NOT NULL) AS n").first<{ n: number }>().then((x) => !!x?.n);
  return render(c, 'Orders', 'orders', (
    <div class="page">
      <PageHeader title="Orders">
        {own ? <a class="btn" href="/admin/orders/deliveries">Local deliveries</a> : null}
        {canOpen(c.var.admin!, '/admin/orders/export.csv') ? <a class="btn" href="/admin/orders/export.csv">Export</a> : null}
        <a class="btn btn-primary" href="/admin/orders/new"><Icon name="plus" />Create order</a>
      </PageHeader>
      <div class="card card-flush">
        <div class="tabs">{TABS.map((t) => <a href={`/admin/orders?tab=${t[0]}${tag ? `&tag=${encodeURIComponent(tag)}` : ''}`} class={t === tab ? 'on' : ''}>{t[1]}</a>)}{views.map((v) => <a href={viewHref(v)} class={v === onView && !(tab[0] === 'all' && !tag) ? 'on' : ''} title="Saved view">★ {v.name}</a>)}</div>
        {(tab[0] !== 'all' || tag) && !onView ? (
          <form class="toolbar" method="post" action="/admin/orders/views">
            <input type="hidden" name="tab" value={tab[0]} /><input type="hidden" name="tag" value={tag} />
            <input type="text" name="name" maxlength={40} placeholder="Name this filter to save it as a view" aria-label="View name" />
            <button class="btn" type="submit">Save view</button>
          </form>
        ) : null}
        {onView ? (
          <form class="toolbar" method="post" action={`/admin/orders/views/${onView.id}/delete`} data-confirm="Delete this saved view?">
            <span class="muted">Saved view “{onView.name}”</span>
            <button class="btn btn-plain" type="submit">Delete view</button>
          </form>
        ) : null}
        <form class="toolbar" method="get" action="/admin/orders">
          <input type="hidden" name="tab" value={tab[0]} />
          <input type="search" name="q" value={q} placeholder="Search by order id, exact email, tracking or buyer’s order number" />
          {tagsInUse.length ? <select name="tag" aria-label="Filter by tag"><option value="">All tags</option>{tagsInUse.map((t) => <option value={t} selected={t === tag}>{t}</option>)}</select> : null}
          <button class="btn" type="submit">Search</button>
        </form>
        <form id="bulk-form" method="post" action="/admin/orders/bulk" class="bulk-bar" hidden>
          <input type="hidden" name="back" value={`/admin/orders?tab=${tab[0]}${qs}`} />
          <span data-bulk-count>0 selected</span>
          <input type="text" name="tag" class="bulk-tag" maxlength={60} placeholder="Tag" aria-label="Tag to add or remove" />
          <button class="btn" type="submit" name="action" value="tag_add">Add tag</button>
          <button class="btn" type="submit" name="action" value="tag_remove">Remove tag</button>
          <button class="btn" type="submit" name="action" value="slips" formtarget="_blank">Print packing slips</button>
          <button class="btn" type="submit" name="action" value="invoices" formtarget="_blank">Print invoices</button>
          {canOpen(c.var.admin!, '/admin/orders/export.csv') ? <button class="btn" type="submit" name="action" value="export">Export CSV</button> : null}
          <button class="btn btn-critical" type="submit" name="action" value="cancel" data-confirm="Cancel the selected unpaid orders? Their stock goes back. Paid or shipped orders are skipped.">Cancel unpaid</button>
        </form>
        <OrderTable orders={results.slice(0, PAGE_SIZE)} select="bulk-form" />
        <Pager page={page} hasNext={results.length > PAGE_SIZE} base={`/admin/orders?tab=${tab[0]}${qs}`} />
      </div>
    </div>
  ));
});

r.get('/export.csv', async (c) => {
  // ?ids=a,b,c: only those orders (bulk action from the list).
  const ids = (c.req.query('ids') ?? '').split(',').filter((x) => /^[A-Z]{2,8}-\d{8}-[a-f0-9]{8}$/.test(x)).slice(0, 100);
  const { results } = await (ids.length
    ? c.env.DB.prepare(`${ORDER_SELECT} WHERE o.id IN (${ids.map((_, i) => `?${i + 1}`).join(',')}) ORDER BY o.created_at`).bind(...ids)
    : c.env.DB.prepare(`${ORDER_SELECT} ORDER BY o.created_at`)).all<OrderView>();
  await openOrders(results);
  const cols = ['id', 'created_at', 'status', 'flag', 'buyer_name', 'buyer_email', 'buyer_country', 'subtotal_cents', 'discount_cents', 'discount_title', 'total_cents', 'shipping_cents',
    'invoice_total_cents', 'shipping_rate', 'btcpay_invoice_id', 'tracking_number', 'shipping_kind', 'tip_cents', 'discounts', 'tender_cents', 'vat_relief_cents', 'channel', 'deposit_cents', 'balance_due_cents', 'company_id', 'terms_days', 'payment_due', 'po_number', 'market_id', 'buyer_currency', 'buyer_rate', 'duty_cents'] as const;
  const q = (v: any) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Every discount the order got: "SAVE10 500; Free shipping (free shipping)", amounts in minor units like the other columns.
  const discounts = (o: OrderView) => orderDiscounts(o).map((d) => `${d.title ?? ''} ${d.freeShipping ? '(free shipping)' : d.amountCents}`.trim()).join('; ');
  const rows = results.map((o) => cols.map((k) => q(k === 'discounts' ? discounts(o) : k === 'balance_due_cents' ? (o.deposit_cents == null && o.terms_days == null ? '' : balanceCents(o)) : k === 'payment_due' ? (o.terms_days == null || !o.balance_due_at ? '' : new Date(o.balance_due_at).toISOString()) : (o as any)[k])).join(','));
  await logAccess(c, 'Exported orders CSV', `${results.length} orders`);
  return c.body([cols.join(','), ...rows].join('\n'), 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="orders-${new Date().toISOString().slice(0, 10)}.csv"`,
  });
});

// ── Create order (DM sales) — same reserveOrder the checkout uses ─────────
/**
 * Drafts: orders staff created (Create order) that are still order requests, not yet invoiced or marked paid,
 * like draft orders elsewhere. Each one opens on its order page, where you quote shipping and send the invoice.
 */
r.get('/drafts', async (c) => {
  const page = pageNum(c);
  const { results } = await c.env.DB.prepare(`${ORDER_SELECT} WHERE m.source = 'admin' AND o.status = 'reserved' AND o.channel IS NULL ORDER BY o.created_at DESC LIMIT ? OFFSET ?`)
    .bind(PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all<OrderView>();
  await openOrders(results);
  return render(c, 'Drafts', 'drafts', (
    <div class="page">
      <PageHeader title="Drafts" sub="Orders you created for a customer that haven't been invoiced yet. Open one to quote shipping and send the Bitcoin invoice.">
        <a class="btn btn-primary" href="/admin/orders/new"><Icon name="plus" />Create order</a>
      </PageHeader>
      <div class="card card-flush">
        {results.length ? <OrderTable orders={results.slice(0, PAGE_SIZE)} /> : (
          <EmptyState title="No drafts" action={{ label: 'Create order', href: '/admin/orders/new' }}>Create an order for a sale agreed by email or message. It stays here until you send the invoice or mark it paid.</EmptyState>
        )}
      </div>
      <Pager page={page} hasNext={results.length > PAGE_SIZE} base="/admin/orders/drafts" />
    </div>
  ));
});

r.get('/new', async (c) => {
  const stock = await readAllStock(c.env.DB).catch(() => ({} as Record<string, number>));
  const backorder = await readBackorderDates(c.env.DB);
  const products = (await asStaffFor(c.env.DB, can(c.var.admin!, 'customers') ? c.req.query('company') : undefined, () => loadProducts(c.env.DB))).filter((p) => p.status !== 'archived');
  const email = c.req.query('email') ?? '';
  // Started from a company's page (Customers → Companies): made out to it, with one of its addresses filled in.
  // Its people and addresses are customer data: the Customers permission, as for its page.
  const company = c.req.query('company') && can(c.var.admin!, 'customers') ? await getCompany(c.env.DB, c.req.query('company')!) : null;
  const [people, places] = company ? await Promise.all([membersOf(c.env.DB, company.id), addressesOf(c.env.DB, company.id)]) : [[], []];
  const place = places.find((a) => a.id === c.req.query('address')) ?? places[0];
  if (company) await logAccess(c, 'Viewed company', company.id);
  return render(c, 'Create order', 'orders', (
    <form class="page" method="post" action="/admin/orders/new">
      {company ? <input type="hidden" name="company_id" value={company.id} /> : null}
      <AddonDefs products={products} />
      <PageHeader title="Create order" back="/admin/orders" sub="For sales agreed in DMs. Stock is reserved exactly like a checkout order request." />
      <div class="cols">
        <div>
          <div class="card card-flush">
            <div class="card-h" style="padding-bottom:12px"><h2>Items</h2></div>
            <table class="tbl">
              <thead><tr><th></th><th>Product</th><th class="num">Price</th><th class="num">Available</th><th style="width:90px">Qty</th></tr></thead>
              <tbody>
                {products.flatMap((p) => (p.variants.length ? p.variants.map((v) => ({ p, key: v.key, title: v.title, price: v.priceCents, image: v.image ?? p.image })) : [{ p, key: p.slug, title: null as string | null, price: p.priceCents, image: p.image }]).map(({ p, key, title, price, image }) => (
                  <>
                  <tr>
                    <td style="width:56px"><img class="thumb" src={productImageUrl(image)} alt="" /></td>
                    <td>{p.name}{title ? <span class="muted"> — {title}</span> : null}{p.status === 'draft' ? <ProductBadge status={p.publishAt ? 'scheduled' : 'draft'} class="ml-8" /> : null}{p.minQty > 1 || p.qtyStep > 1 ? <div class="subtle fs-12">Buyers order {[p.minQty > 1 ? `at least ${p.minQty}` : '', p.qtyStep > 1 ? `in cases of ${p.qtyStep}` : ''].filter(Boolean).join(', ')}; you can sell any number.</div> : null}</td>
                    <td class="num"><Amount cents={price} /></td>
                    <td class="num">{stock[key] ?? '—'}{p.kind === 'physical' && backorder[key] >= today() ? <div class="subtle fs-12">Backorder: {formatShipDate(backorder[key], 'en-GB')}</div> : null}</td>
                    <td><input id={`q-${key}`} type="number" name={`qty_${key}`} min="0" max={String(mostOf(p))} placeholder="0" aria-label={`${p.name}${title ? ` ${title}` : ''} quantity`} /></td>
                  </tr>
                  {p.addons?.length && !p.unpriced ? <tr class="addon-tr" data-addon-block={key} hidden><td></td><td colspan={4}><AddonFields prefix={`ad_${key}`} slug={p.slug} qty={`q-${key}`} /><button type="button" class="btn btn-plain" data-addon-more={key}>Add {p.name}{title ? ` ${title}` : ''} with other extras</button></td></tr> : null}
                  </>
                )))}
              </tbody>
            </table>
          </div>
          <div class="card">
            <h2 class="mb-12">Buyer & shipping</h2>
            {company ? (
              <div class="mb-12">
                <p class="m-0">For <a class="strong" href={`/admin/companies/${company.id}`}>{company.name}</a>{company.vatId ? <span class="muted"> · {company.vatId}</span> : null}. The order is made out to the company.</p>
                {places.length > 1 ? <p class="muted" style="margin:4px 0 0">Deliver to: {places.map((a, i) => <>{i ? ' · ' : ''}{a === place ? <b>{a.label || a.city}</b> : <a href={`/admin/orders/new?company=${company.id}&address=${a.id}`}>{a.label || a.city}</a>}</>)}</p> : null}
              </div>
            ) : null}
            <div class="row">
              <div class="field"><label for="name">Name</label><input id="name" type="text" name="name" required maxlength={200} value={place?.name ?? ''} /></div>
              <div class="field"><label for="email">Email</label><input id="email" type="email" name="email" required value={email || (people.length === 1 ? people[0].email : '')} list={company ? 'company-people' : undefined} />{company ? <datalist id="company-people">{people.map((p) => <option value={p.email}>{p.name}</option>)}</datalist> : null}</div>
            </div>
            <div class="field"><label for="street-address-carrier-branch">Street address / carrier branch</label><input id="street-address-carrier-branch" type="text" name="address" maxlength={300} value={place?.address ?? ''} /></div>
            <div class="row3">
              <div class="field"><label for="city">City</label><input id="city" type="text" name="city" maxlength={80} value={place?.city ?? ''} /></div>
              <div class="field"><label for="postal-code">Postal code</label><input id="postal-code" type="text" name="postal" maxlength={20} value={place?.postal_code ?? ''} /></div>
              <div class="field"><label for="country">Country</label><input id="country" type="text" name="country" required maxlength={80} value={place?.country ?? DEFAULT_COUNTRY} /></div>
            </div>
            <div class="row">
              <div class="field"><label for="phone">Phone</label><input id="phone" type="tel" name="phone" maxlength={40} value={place?.phone ?? ''} /></div>
              <div class="field"><label for="note">Note</label><input id="note" type="text" name="note" maxlength={1000} /></div>
            </div>
            {c.var.settings.tax_business && !company ? (
              <div class="row">
                <div class="field"><label for="company">Company (business buyers)</label><input id="company" type="text" name="company" maxlength={200} /></div>
                <div class="field"><label for="vat-id">VAT number</label><input id="vat-id" type="text" name="vat_id" maxlength={40} /><span class="hint">Checked with VIES when you create the order. VAT comes off only if the rules in <a href="/admin/settings/taxes">Taxes</a> allow it.</span></div>
              </div>
            ) : null}
          </div>
        </div>
        <div class="card">
          <h2 class="mb-12">Next step</h2>
          <label class="radio-card"><input type="radio" name="next" value="request" checked /><div><b>Save as order request</b><div class="muted">Then quote shipping and send the invoice from the order page.</div></div></label>
          {products.some((p) => p.preorderNote && p.depositPct) ? <label class="check mb-12"><input type="checkbox" name="deposit" value="1" /> Take only the deposit of pre-order items now, and the rest later</label> : null}
          {isOwner(c.var.admin) ? <label class="radio-card"><input type="radio" name="next" value="paid" /><div><b>Already paid</b><div class="muted">Paid outside the payment app — marks it paid right away.</div></div></label> : null}
          <button class="btn btn-primary btn-block mt-8" type="submit">Create order</button>
        </div>
      </div>
    </form>
  ));
});

r.post('/new', async (c) => {
  const f = await c.req.parseBody();
  const again = f.company_id ? `/admin/orders/new?company=${encodeURIComponent(str(f.company_id, 60))}` : '/admin/orders/new';
  // "Already paid" marks the order paid without a BTCPay payment: the owner's decision, like Mark paid on the order page.
  if (f.next === 'paid' && !isOwner(c.var.admin)) {
    flash(c, 'err', 'Only the store owner can create an order as already paid. Save it as an order request instead.');
    return c.redirect(again, 303);
  }
  // qty_<key>, and qty_<key>~<n> for more of it with other extras; each with its answers in ad_<the same>.
  const lines = staffLines(Object.entries(f)
    .filter(([k, v]) => k.startsWith('qty_') && parseInt(String(v), 10) > 0)
    .map(([k, v]) => ({ slug: k.slice(4).split('~')[0], quantity: parseInt(String(v), 10), picks: readPicks(f, `ad_${k.slice(4)}`) })));
  const email = str(f.email, 254);
  if (!lines.length) { flash(c, 'err', 'Add at least one item.'); return c.redirect(again, 303); }
  if (!isEmail(email)) { flash(c, 'err', 'A valid buyer email is required.'); return c.redirect(again, 303); }
  const id = createOrderId();
  const country = str(f.country, 80);
  // The buyer's country decides the VAT, under the shop's mode; an invoice adds the shipping it quotes. A business
  // buyer's VAT number is checked like at checkout (lib/vies.ts).
  if (f.company_id && !can(c.var.admin!, 'customers')) return c.text('Forbidden', 403);
  const co = f.company_id ? await getCompany(c.env.DB, str(f.company_id, 60)) : null;
  if (f.company_id && !co) { flash(c, 'err', 'That company was deleted.'); return c.redirect('/admin/orders/new', 303); }
  const member = co ? (await membersOf(c.env.DB, co.id)).find((p) => p.email.toLowerCase() === email.toLowerCase()) : null;
  const company = co ? co.name : c.var.settings.tax_business ? str(f.company, 200) : '', vatId = co ? co.vatId : c.var.settings.tax_business ? str(f.vat_id, 40) : '';
  if (vatId && !company) { flash(c, 'err', 'Enter the company name with the VAT number.'); return c.redirect(again, 303); }
  if (!co && vatId && isEuCountry(countryCode(country)) && !parseBuyerVat(vatId, country)) { flash(c, 'err', 'The VAT number does not have the format of an EU VAT number. Check it, or leave it empty.'); return c.redirect(again, 303); }
  let decision: VatDecision | null = null;
  const ordered = await asStaffFor(c.env.DB, co?.id, () => getProducts(c.env.DB, lines.map((l) => l.slug)));
  const pcts = f.deposit ? depositPcts(ordered, lines) : null;
  if (f.deposit && !pcts) { flash(c, 'err', 'None of these items takes a deposit, or one of them is delivered on payment. Untick the deposit to go on.'); return c.redirect(again, 303); }
  const preorder = [...new Set([...ordered.values()].map((p) => p.preorderNote).filter(Boolean))].join('; ').slice(0, 300);
  try {
    const dutyTerms = await dutyTermsFor(c.env.DB, country, lines.map((l) => l.slug));
    decision = vatId && c.var.settings.tax_business ? await decideVat(c.env.DB, eidx, c.var.settings, { vatId, country }) : null;
    const input: ReserveOrderInput = {
      id, lines, buyerName: str(f.name, 200), buyerEmail: email, buyerCountry: country,
      buyerAddress: str(f.address, 300) || null, buyerCity: str(f.city, 80) || null, buyerPostalCode: str(f.postal, 20) || null,
      buyerPhone: str(f.phone, 40) || null, buyerNote: str(f.note, 1000) || null, status: 'reserved',
      seal: orderSealKeys(), deposit: pcts ? { pcts } : null, company: company || null, vatId: decision?.vatId ?? (co ? vatId || null : null), companyId: co?.id ?? null, companyBuyer: member?.id ?? null, vatCheck: decision?.check ?? null,
      taxTerms: await taxTermsFor(c.env.DB, { mode: taxMode(c.var.settings), country, slugs: lines.map((l) => l.slug), reverse: decision?.reverse }),
      duty: dutyTerms && { terms: dutyTerms },
    };
    await asStaffFor(c.env.DB, co?.id, () => reserveOrder(c.env.DB, input));
  } catch (e) {
    flash(c, 'err', e instanceof StockError ? (e.code === 'unavailable' ? `Not enough stock${e.slug ? ` for ${e.slug}` : ''}.` : e.message) : 'Could not create the order.');
    return c.redirect(again, 303);
  }
  await updateMeta(c.env.DB, id, preorder ? { preorder_note: preorder } : {}, 'admin');
  await addEvent(c.env.DB, id, 'system', `Order created by ${who(c)} — stock reserved`, who(c));
  if (f.next === 'paid') await markPaid(c.env, c.var.settings, (await getOrder(c.env.DB, id))!, 'paid outside the payment app', who(c));
  flash(c, 'ok', `Order ${id} created.${decision ? ` ${decision.reverse ? 'Reverse charge: no VAT is charged.' : 'VAT is charged as usual; see the order for why.'}` : ''}`);
  return c.redirect(`/admin/orders/${id}`, 303);
});

// ── Order page ───────────────────────────────────────────────────────────
r.get('/:id', async (c) => {
  let o = await getOrder(c.env.DB, c.req.param('id'));
  if (!o) return c.notFound();
  o = await retryAutoInvoice(c.env, c.var.settings, o);
  o = await refreshFromBtcpay(c.env, c.var.settings, o, 60_000);
  await refreshChange(c.env, c.var.settings, o.id, 60_000);
  if (owes(o)) await refreshBalance(c.env, c.var.settings, o.id, 60_000);
  o = (await getOrder(c.env.DB, o.id))!;
  const change = await changeView(c.env.DB, o.id);
  const balanceRows = await loadBalance(c.env.DB, o);
  if (!o.pii_erased_at) await logAccess(c, 'Viewed order', o.id);
  const s = c.var.settings;
  const policy = paymentPolicy;
  const app = appOfShop(c.var.settings, c.env);
  const lines = await getLines(c.env.DB, o.id);
  const { results: events } = await c.env.DB.prepare('SELECT * FROM cms_order_events WHERE order_id = ? ORDER BY at DESC, id DESC').bind(o.id).all<any>();
  const key = o.buyer_email_idx ?? '-';
  const account = await c.env.DB.prepare('SELECT id, email_verified_at FROM cms_customers WHERE email = ?').bind(key).first<any>();
  const prior = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE buyer_email_idx = ? AND status IN ('paid','shipped') AND balance_open = 0").bind(key).first<{ n: number }>();
  const tUrl = trackingLink(s, o.tracking_carrier, o.tracking_number);
  const holding = o.status === 'reserved' || o.status === 'awaiting_payment';
  const qty = lines.reduce((a, l) => a + l.quantity, 0);
  const shipments = await listShipments(c.env.DB, o.id);
  const labels = await loadLabels(c, o);
  // Digital lines never ship: parcels hold the physical ones (all lines, if an order somehow has only digital ones left unfulfilled).
  const shipLines = physicalLines(lines);
  const left = remaining(shipLines, o.status === 'shipped' ? Object.fromEntries(shipLines.map((l) => [l.slug, l.quantity])) : await shippedQuantities(c.env.DB, o.id));
  const digital = lines.some((l) => l.digital) ? await digitalBlock(c.env, o.id, 'staff') : null;
  const nameOf = (slug: string) => lines.find((l) => l.slug === slug)?.name ?? slug;
  // Invoice shipping: what staff set, else free, else the rate the buyer picked, else the zone's cheapest rate.
  const zoneQuote = o.shipping_cents == null && !o.free_shipping && o.shipping_quote_cents == null
    ? quoteShipping(await shippingZones(c.env.DB, s), o.buyer_country ?? '', o.total_cents - (o.tip_cents ?? 0) - (o.duty_cents ?? 0), false, lines.reduce((a, l) => a + l.quantity * (l.weightG ?? 0), 0)) : null;
  const stockAt = await orderStockAt(c.env.DB, o.id);
  const returns = await loadReturns(c, o.id);
  const links = await exchangeLinks(c.env.DB, o.id);
  const exchanged = await loadExchanged(c, o.id);
  const returnRequests = await loadReturnRequests(c, o.id);
  const refunds = await loadRefunds(c, o.id);
  const gift = await giftContext(c.env.DB, o.id);
  const bought = await cardsOfOrder(c.env.DB, o.id);
  const orderTags = await loadOrderTags(c, o.id);
  const pickup = await pickupForStaff(c.env.DB, o);
  const noReopen = o.status === 'expired' ? await reopenBlocked(c.env, o, lines) : null;
  const payTerms = await loadTerms(c.env.DB, o, lines);
  const terms = stampedTerms(o, lines) ?? NO_TAX;
  const shipDefault = o.shipping_cents ?? (o.free_shipping ? 0 : o.shipping_quote_cents
    // Not picked at checkout: a listed price, so without its VAT under reverse charge.
    ?? netShipping(terms, taxLinesOf(lines), o.discount_cents ?? 0, (zoneQuote?.ok ? zoneQuote.rates[0]?.priceCents : undefined) ?? defaultShipping(s, o.buyer_country)));
  return render(c, o.id, 'orders', (
    <div class="page">
      <PageHeader back="/admin/orders" title={<span class="hstack"><span class="mono" style="font-size:20px">{o.id}</span> <PayBadge o={o} /> <FulBadge o={o} />{o.preorder_note ? <span class="badge b-info">Pre-order</span> : null}{o.backorder_units ? <span class="badge b-info">Backorder</span> : null}</span>}
        sub={`${fmtDate(o.created_ms)} · ${o.channel === 'pos' ? 'Point of sale' : o.source === 'admin' ? 'Created by staff' : 'Shop checkout'}`}>
        <a class="btn" href={`/admin/orders/print?doc=slip&ids=${o.id}`} target="_blank" rel="noopener">Packing slip</a>
        <a class="btn" href={`/admin/orders/print?doc=invoice&ids=${o.id}`} target="_blank" rel="noopener">Invoice</a>
        <a class="btn" href={await orderLink(c.env, o.id)} target="_blank" rel="noopener">Customer view ↗</a>
      </PageHeader>

      {links.replaces ? <div class="notice"><b>Exchange:</b><span> this order replaces items returned from <a class="mono" href={`/admin/orders/${links.replaces}`}>{links.replaces}</a>. It ships free of charge{o.status === 'awaiting_payment' || o.status === 'reserved' ? ', once the difference is paid' : ''}.</span></div> : null}
      {o.preorder_note ? <div class="notice"><b>Pre-order:</b> {o.preorder_note}. Ship when ready; a part shipment keeps the order open.</div> : null}
      {o.flag === 'needs_attention' ? <Banner tone="err" title="Needs attention.">{o.flag_note || 'Check this order in your payment app.'}</Banner> : null}

      <div class="cols">
        <div>
          {/* Items + fulfillment */}
          <div class="card">
            <div class="card-h"><h2 class="hstack">{o.status === 'paid' && !awaitsBalance(o) ? <span class="badge b-warn">Unfulfilled</span> : null} {qty} item{qty === 1 ? '' : 's'}</h2>{o.status === 'reserved' && !links.replaces && o.channel !== 'pos' ? <a class="btn" href={`/admin/orders/${o.id}/edit`}>Edit</a> : null}{o.status === 'paid' && o.deposit_cents == null && o.terms_days == null && !change && !links.replaces && isOwner(c.var.admin) ? <a class="btn" href={`/admin/orders/${o.id}/change`}>Change items</a> : null}</div>
            <div class="lines">
              {lines.map((l) => (
                <div class="line">
                  {l.image ? <img class="thumb" src={productImageUrl(l.image)} alt="" /> : <div class="thumb"><Icon name="tag" /></div>}
                  <div class="flex-1"><div class="fw-6">{l.name}{l.digital ? <> <span class="badge b-info plain">Digital</span></> : null}</div>{addonLines(l).map((x) => <div data-addons>{x}</div>)}<div class="muted mono">{l.slug}</div>{chosenAmountText(l) ? <div class="subtle">Pay what you want: the buyer chose {chosenAmountText(l)} each</div> : null}{l.backorder_qty && l.backorder_date ? <div class="subtle" data-backorder>Backorder: {l.backorder_qty} not in stock when ordered, promised to ship by {formatShipDate(l.backorder_date, 'en-GB')}. {l.backorder_owed && o.status !== 'shipped' && o.status !== 'cancelled' && o.status !== 'expired' ? `${l.backorder_owed} not yet taken from stock.` : null}</div> : null}{l.components ? <div class="subtle">Each contains {l.components.map((x) => `${x.quantity} × ${x.name}`).join(', ')}</div> : null}{lineStockText(l, stockAt) ? <div class="subtle" data-stock-at>Stock from {lineStockText(l, stockAt)}</div> : null}</div>
                  <div class="muted"><Amount cents={l.unit_price_cents} /> × {l.quantity}</div>
                  <div style="min-width:80px;text-align:right"><Amount cents={lineTotal(l)} /></div>
                </div>
              ))}
            </div>
            {change ? (
              <div class="card-section" data-change-pending>
                <h3 class="mb-4">A change is waiting for payment</h3>
                <p class="m-0">{change.summary}</p>
                <dl class="kv">
                  <dt>Buyer pays</dt><dd><b>{money(change.due_cents)}</b></dd>
                  <dt>New order total</dt><dd>{money(change.value_cents)}</dd>
                  {change.invoice_id ? <><dt>Invoice</dt><dd class="mono">{change.invoice_id}</dd><dt>Invoice status</dt><dd>{change.invoice_status}</dd></> : null}
                  {change.checkout_link ? <><dt>Payment link</dt><dd><button type="button" class="btn btn-plain" style="height:24px;padding:0 6px" data-copy={change.checkout_link}>Copy link</button></dd></> : null}
                </dl>
                <p class="hint">The items above are still the ones to ship if the change is cancelled or its invoice runs out. The order can’t ship, be refunded or take a return while this waits.</p>
                {isOwner(c.var.admin) ? <form method="post" action={`/admin/orders/${o.id}/change/cancel`} data-confirm="Cancel the change? Its invoice is voided and the held stock goes back."><button class="btn btn-critical" type="submit">Cancel the change</button></form> : null}
              </div>
            ) : null}
            {pickup && (o.status === 'paid' || o.status === 'shipped') ? (
              <div class="card-section">
                <h3 class="mb-8">Pickup</h3>
                <dl class="kv">
                  <dt>Pickup code</dt><dd>{o.pickup_code ? <code class="pickup-code">{o.pickup_code}</code> : <span class="muted">Erased</span>}</dd>
                  <dt>Status</dt><dd>{o.status === 'paid' ? 'To prepare' : o.delivered_at ? `Picked up ${fmtDate(o.delivered_at)}` : `Ready since ${fmtDate(o.shipped_at ?? 0)}`}</dd>
                </dl>
                <p class="hint">Hand the order over only to someone who gives this code. You can also find the order by typing the code in the Orders search.</p>
                {o.status === 'paid' && change ? <p class="muted mt-8">Ready for pickup opens once the change is paid or cancelled.</p> : awaitsBalance(o) ? null : o.status === 'paid' ? (
                  <form method="post" action={`/admin/orders/${o.id}/pickup-ready`} class="spread mt-8">
                    <label class="check"><input type="checkbox" name="notify" value="1" checked /> Email the buyer that it is ready</label>
                    <button class="btn btn-primary" type="submit">Ready for pickup</button>
                  </form>
                ) : (
                  <div class="hstack mt-8">
                    {!o.delivered_at ? <form class="inline" method="post" action={`/admin/orders/${o.id}/delivered`}><button class="btn btn-primary" type="submit">Mark as picked up</button></form> : null}
                    <form class="inline" method="post" action={`/admin/orders/${o.id}/unship`} data-confirm="Set the order back to paid, not yet ready for pickup?"><button class="btn btn-plain" type="submit">Undo</button></form>
                  </div>
                )}
              </div>
            ) : null}
            {awaitsBalance(o) ? <div class="card-section"><p class="m-0"><b>{BALANCE_FIRST}</b> Ask for it under Payment when the items are ready.</p></div> : null}
            {isLocal(o) && o.status !== 'cancelled' && o.status !== 'expired' ? <LocalDelivery o={o} blocked={!!change} /> : null}
            {o.status === 'paid' && !awaitsBalance(o) && !pickup && !change ? (
              <form method="post" action={`/admin/orders/${o.id}/ship`} class="card-section">
                <h3 class="mb-12">{isLocal(o) ? 'Or ship it with a carrier' : shipments.length ? 'Ship the rest' : 'Ship this order'}</h3>
                {shipLines.length < lines.length ? <p class="muted mt-0">Digital items are delivered by download; only the items below ship.</p> : null}
                {shipLines.reduce((a, l) => a + l.quantity, 0) > 1 ? (
                  <fieldset class="parcel mb-12">
                    <legend class="lbl">Items in this parcel</legend>
                    {shipLines.map((l, i) => left[l.slug] > 0 ? (
                      <div class="parcel-row">
                        <label for={`qty-${i}`}>{l.name} <span class="muted">· {left[l.slug]} left to ship</span></label>
                        <input id={`qty-${i}`} type="number" name={`qty_${i}`} min="0" max={left[l.slug]} step="1" value={left[l.slug]} />
                      </div>
                    ) : null)}
                    <span class="hint">Lower a number to ship only part of the order now. The rest stays to ship, with its own tracking number later.</span>
                  </fieldset>
                ) : null}
                <div class="row">
                  <div class="field"><label for="carrier">Carrier</label><select id="carrier" name="carrier">
                    <optgroup label="Your carriers">{shipChoices(c.var.settings).map((x) => <option value={x.id}>{x.name}</option>)}</optgroup>
                    <optgroup label="All other carriers">{moreChoices(c.var.settings).map((x) => <option value={x.id}>{x.name}</option>)}</optgroup>
                  </select></div>
                  <div class="field"><label for="tracking-number-ttn">Tracking number</label><input id="tracking-number-ttn" type="text" name="tracking" required /></div>
                </div>
                <div class="spread">
                  <label class="check"><input type="checkbox" name="notify" value="1" checked /> Email the buyer the tracking number</label>
                  <button class="btn btn-primary" type="submit"><Icon name="truck" />Mark as shipped</button>
                </div>
              </form>
            ) : null}
            <LabelSection o={o} d={labels} blocked={!!change} />
            {shipments.length > 1 || (o.status === 'paid' && shipments.length) ? (
              <div class="card-section">
                <h3 class="mb-8">Shipments</h3>
                {shipments.map((s) => {
                  const u = trackingLink(c.var.settings, s.carrier, s.tracking_number);
                  return (
                    <div class="parcel-line">
                      <div><span class="muted">{carrierName(c.var.settings, s.carrier)}</span> <span class="mono">{u ? <a href={u} target="_blank" rel="noopener">{s.tracking_number} ↗</a> : s.tracking_number}</span> <span class="subtle fs-12">{fmtDate(s.shipped_at)}</span></div>
                      <div class="muted">{s.items.map((i) => `${i.quantity} × ${nameOf(i.slug)}`).join(', ')}</div>
                    </div>
                  );
                })}
                {o.status === 'paid' ? <form method="post" action={`/admin/orders/${o.id}/unship`} data-confirm="Remove all shipments? The order goes back to unfulfilled."><button class="btn btn-plain mt-8" type="submit">Remove shipments</button></form> : null}
              </div>
            ) : null}
            {o.tracking_number ? (
              <div class="card-section spread">
                <div>
                  <div class="muted">{carrierName(s, o.tracking_carrier)}</div>
                  <div class="mono" style="font-size:14px">{tUrl ? <a href={tUrl} target="_blank" rel="noopener">{o.tracking_number} ↗</a> : o.tracking_number}</div>
                  {o.tracking_status ? <div style="margin-top:4px">{o.tracking_status}</div> : null}
                  {o.tracking_checked_at ? <div class="subtle fs-12">checked {fmtDate(o.tracking_checked_at)}</div> : null}
                </div>
                <div class="hstack">
                  {hasLiveTracking(o.tracking_carrier) && !o.delivered_at ? <form class="inline" method="post" action={`/admin/orders/${o.id}/track`}><button class="btn" type="submit">Refresh tracking</button></form> : null}
                  {!o.delivered_at ? <form class="inline" method="post" action={`/admin/orders/${o.id}/delivered`}><button class="btn" type="submit">Mark delivered</button></form> : null}
                  <form class="inline" method="post" action={`/admin/orders/${o.id}/unship`} data-confirm="Remove tracking and set the order back to paid / unfulfilled?"><button class="btn btn-plain" type="submit">Undo</button></form>
                </div>
              </div>
            ) : null}
          </div>

          {digital?.items.length ? <DigitalCard o={o} d={digital} /> : null}

          {/* Payment */}
          <div class="card">
            <div class="card-h"><h2 class="hstack"><PayBadge o={o} /> Payment</h2></div>
            <div class="totals">
              <span class="muted">Items</span><span><Amount cents={o.subtotal_cents ?? o.total_cents} /></span>
              {orderDiscounts(o).map((d) => <><span class="muted">Discount{d.title ? ` (${d.title})` : ''}</span><span>{d.freeShipping ? 'Free shipping' : <Amount prefix="−" cents={d.amountCents} />}</span></>)}
              {o.tip_cents ? <><span class="muted">Tip from the buyer</span><span><Amount cents={o.tip_cents} /></span></> : null}
              {o.duty_cents ? <><span class="muted">Import duties and taxes</span><span><Amount cents={o.duty_cents} /></span></> : null}
              <span class="muted">Shipping{o.shipping_rate ? ` (${o.shipping_rate})` : ''}{o.free_shipping ? ' (free shipping discount)' : ''}</span><span>{o.shipping_cents != null ? <Amount cents={o.shipping_cents} /> : o.shipping_quote_cents != null ? <><Amount cents={o.shipping_quote_cents} /> <span class="subtle">picked at checkout</span></> : 'not quoted yet'}</span>
              {vatRows(o).map((v) => <><span class="muted">{v.label}</span><span>{v.minus ? <Amount prefix="−" cents={v.cents} /> : <Amount cents={v.cents} />}</span></>)}
              <span class="grand">{o.tender_cents || o.deposit_cents != null || o.terms_days != null || orderValue(o) !== invoiceTotal(o) ? 'Order total' : 'Invoice total'}</span><span class="grand"><Amount cents={orderValue(o)} /></span>
              {onTerms(o) ? null : o.balance_open ? <><span class="muted">Deposit</span><span><Amount cents={o.deposit_cents ?? 0} /></span></> : orderValue(o) !== invoiceTotal(o) ? <><span class="muted">Paid</span><span><Amount cents={invoiceTotal(o)} /></span></> : null}
              {o.tender_cents ? <>
                <span class="muted">Paid from a balance</span><span><Amount prefix="−" cents={o.tender_cents} /></span>
                <span class="grand">Invoice total</span><span class="grand"><Amount cents={bitcoinDue(o)} /></span>
              </> : null}
            </div>
            {o.buyer_currency ? <p class="hint" data-buyer-money>The buyer reads this order in {o.buyer_currency}: {moneyOn(o, orderValue(o))}, at 1 {o.currency} = {o.buyer_rate} {o.buyer_currency}. It is billed, paid and refunded in {o.currency}.</p> : null}
            {dutyOnDelivery(o) ? <p class="hint">The buyer was told that import duties and taxes are not included and are paid on delivery.</p> : null}
            <TermsSection o={o} invoices={balanceRows} admin={c.var.admin} ready={btcpayReady(c.env)} link={await orderLink(c.env, o.id)} />
            <BalanceSection o={o} invoices={balanceRows} owner={isOwner(c.var.admin)} ready={btcpayReady(c.env)} link={await orderLink(c.env, o.id)} />
            {o.vat_reverse || o.vat_check ? <p class="hint" data-vat-check>{o.vat_reverse ? 'Sold without VAT under reverse charge: enter shipping without VAT too. ' : ''}{checkLine(o, (ms) => fmtDate(ms)) ?? ''}</p> : null}
            {o.stock_release_at && o.status === 'awaiting_payment' ? (
              <p class="muted" style="margin:8px 0 0">Reserved stock goes back at {fmtDate(o.stock_release_at)} unless a payment arrives or you send a new invoice.</p>
            ) : null}

            {canSendInvoice(o) && !btcpayReady(c.env) ? (
              <div class="card-section">
                <h3 class="mb-4">{o.status === 'reserved' ? 'Approve this order' : 'Send a new invoice'}</h3>
                <p class="muted">No payment app is connected, so no invoice can be created yet. Connect Bitpify Payments or BTCPay Server in <a href="/admin/settings/checkout">Settings → Payments</a>, then come back to approve the order. Its stock stays reserved until then.</p>
              </div>
            ) : null}

            {payTerms ? <TermsOffer o={o} d={payTerms} shipping={shipDefault} /> : null}
            {canSendInvoice(o) && btcpayReady(c.env) ? (
              <form method="post" action={`/admin/orders/${o.id}/invoice`} class="card-section">
                <h3 class="mb-4">{o.status === 'reserved' ? (paymentPolicy.autoInvoice === false ? 'Approve: quote shipping & send the invoice' : 'Quote shipping & send the invoice') : 'Send a new invoice'}</h3>
                <p class="muted">{app.short} invoice in {o.currency || CURRENCY}, on-chain, valid {policy.invoiceExpiryHours} h, paid after {policy.confirmationsBeforeShipment} confirmations.</p>
                <div class="row">
                  <div class="field"><label>Shipping ({o.currency || CURRENCY}) to {o.buyer_country}</label><input type="text" name="shipping" value={centsToInput(shipDefault)} inputmode="decimal" required /></div>
                  {o.buyer_email ? <div class="field"><label>&nbsp;</label><label class="check" style="height:36px;align-items:center"><input type="checkbox" name="email" value="1" checked /> Email it to {o.buyer_email}</label></div> : null}
                </div>
                <button class="btn btn-primary" type="submit">{o.status === 'reserved' && paymentPolicy.autoInvoice === false ? `Approve and create ${app.short} invoice` : `Create ${app.short} invoice`}</button>
              </form>
            ) : null}

            {o.status === 'expired' && noReopen ? <p class="muted" style="margin:8px 0 0">{noReopen}</p> : null}
            {o.status === 'expired' && !noReopen ? (
              <form method="post" action={`/admin/orders/${o.id}/reopen`} class="card-section">
                <h3 class="mb-4">Reopen and send a new invoice</h3>
                <p class="muted">Takes the items from stock again, at the prices of this order, and creates a new {app.short} invoice, valid {policy.invoiceExpiryHours} h.</p>
                {needsAddress(o, lines) ? (o.shipping_kind === 'locker' ? (
                  <div class="field"><label for="reopen-locker">Locker or parcel shop id</label><input id="reopen-locker" type="text" name="locker" maxlength={64} required /><div class="hint">It was erased when the order closed. Ask the buyer for it.</div></div>
                ) : (
                  <>
                    <p class="hint">The shipping address was erased when the order closed. Ask the buyer for it and type it here.</p>
                    <div class="field"><label for="reopen-address">Street address / carrier branch</label><input id="reopen-address" type="text" name="address" maxlength={300} required /></div>
                    <div class="row3">
                      <div class="field"><label for="reopen-city">City</label><input id="reopen-city" type="text" name="city" maxlength={80} /></div>
                      <div class="field"><label for="reopen-postal">Postal code</label><input id="reopen-postal" type="text" name="postal" maxlength={20} /></div>
                      <div class="field"><label for="reopen-phone">Phone</label><input id="reopen-phone" type="tel" name="phone" maxlength={40} /></div>
                    </div>
                  </>
                )) : null}
                <div class="row">
                  <div class="field"><label for="reopen-shipping">Shipping ({o.currency || CURRENCY}) to {o.buyer_country}</label><input id="reopen-shipping" type="text" name="shipping" value={centsToInput(shipDefault)} inputmode="decimal" required /></div>
                  <div class="field"><label>&nbsp;</label><label class="check" style="height:36px;align-items:center"><input type="checkbox" name="email" value="1" checked /> Email it to {o.buyer_email}</label></div>
                </div>
                <button class="btn btn-primary" type="submit">Reopen and create {app.short} invoice</button>
              </form>
            ) : null}

            {o.status === 'reserved' && !o.btcpay_invoice_id && !o.pii_erased_at && o.buyer_email ? (
              <form method="post" action={`/admin/orders/${o.id}/decline`} class="card-section" data-confirm="Decline this order? It is cancelled, its stock goes back on sale, and the buyer is emailed.">
                <h3 class="mb-4">Decline this order</h3>
                <p class="muted">Cancels the request and emails {o.buyer_email}. Nothing was charged, so there is nothing to refund.</p>
                <div class="field"><label for="decline-reason">Note to the buyer (optional)</label><input id="decline-reason" type="text" name="reason" maxlength={300} /></div>
                <button class="btn btn-critical" type="submit">Decline order</button>
              </form>
            ) : null}

            {awaitingApproval(o) ? (
              <div class="card-section">
                <h3 class="mb-4">Approve or decline in {app.short}</h3>
                <p class="muted">This invoice is held until you decide it in the {app.short} dashboard (it asks for your passkey or a recovery code; it cannot be done from here or with an API key). Change the amount there if you need to add shipping: this order follows the amount you approve. The buyer has been told the order is received, has no payment link yet, and is emailed the invoice when you approve. Decline there and the order is cancelled, its stock goes back, and the buyer is emailed.</p>
              </div>
            ) : null}

            {o.btcpay_invoice_id ? (
              <div class="card-section">
                <dl class="kv">
                  <dt>{app.short} invoice</dt><dd>{app.id === 'btcpay' ? <a class="mono" href={invoiceAdminUrl(c.env, o.btcpay_invoice_id)} target="_blank" rel="noopener">{o.btcpay_invoice_id} ↗</a> : <span class="mono">{o.btcpay_invoice_id}</span>}</dd>
                  <dt>Invoice status</dt><dd>{awaitingApproval(o) ? `Held for your approval in ${app.short}` : o.invoice_status}{o.invoice_additional && o.invoice_additional !== 'None' ? ` · ${o.invoice_additional}` : ''}{o.invoice_hold === 'approved' ? ` · approved in ${app.short}` : ''}</dd>
                  {o.invoice_sent_at ? <><dt>Invoiced</dt><dd>{fmtDate(Date.parse(o.invoice_sent_at))}</dd></> : null}
                  {o.paid_at ? <><dt>Paid</dt><dd>{fmtDate(o.paid_at)}</dd></> : null}
                  {txidList(o.payment_txids).map((t) => <><dt>Transaction</dt><dd class="mono">{explorerUrl(s.txid_explorer, t) ? <a href={explorerUrl(s.txid_explorer, t)} target="_blank" rel="noopener noreferrer">{t.slice(0, 12)}…{t.slice(-8)} ↗</a> : t}</dd></>)}
                  {o.checkout_link && o.status === 'awaiting_payment' && !awaitingApproval(o) ? <><dt>Payment link</dt><dd><button type="button" class="btn btn-plain" style="height:24px;padding:0 6px" data-copy={o.checkout_link}>Copy link</button></dd></> : null}
                </dl>
              </div>
            ) : null}

            {o.status === 'awaiting_payment' ? (
              <div class="card-section hstack">
                <form class="inline" method="post" action={`/admin/orders/${o.id}/recheck`}><button class="btn" type="submit">Re-check payment</button></form>
                {o.flag !== 'invoice_expired' && !awaitingApproval(o) ? <form class="inline" method="post" action={`/admin/orders/${o.id}/resend`}><button class="btn" type="submit">Email invoice again</button></form> : null}
                <form class="inline right" method="post" action={`/admin/orders/${o.id}/mark-paid`} data-confirm="Mark as paid? Only if the money arrived (checked in your payment app or paid outside it). The buyer gets a confirmation email.">
                  <button class="btn btn-primary" type="submit">Mark as paid</button>
                </form>
              </div>
            ) : null}
            {o.status === 'reserved' ? (
              <div class="card-section">
                <form class="inline" method="post" action={`/admin/orders/${o.id}/mark-paid`} data-confirm="Mark as paid without an invoice? Only if the money already arrived another way.">
                  <button class="btn btn-plain" type="submit">Mark as paid (outside the payment app)</button>
                </form>
              </div>
            ) : null}
          </div>

          <TagsCard o={o} tags={orderTags} />
          <ReturnsCard o={o} rows={returns} lines={lines} requests={returnRequests} />
          <RefundsCard o={o} rows={refunds} exchanged={exchanged} owner={isOwner(c.var.admin)} app={appOfShop(c.var.settings, c.env)} credit={creditOn(c.var.settings)} gift={gift} />
          {bought.length ? (
            <div class="card">
              <div class="card-h"><h2>Gift cards bought</h2></div>
              {bought.map((g) => can(c.var.admin!, 'credit') ? <GiftCardRow g={g} back={`/admin/orders/${o.id}`} /> : <p class="m-0">····{g.last4} · {money(g.value_cents)}</p>)}
            </div>
          ) : null}

          {/* Timeline */}
          <div class="card">
            <h2 class="mb-12">Timeline</h2>
            <form method="post" action={`/admin/orders/${o.id}/comment`} class="hstack" style="margin-bottom:16px">
              <input type="text" name="message" placeholder="Leave a comment…" required style="flex:1" maxlength={1000} />
              <button class="btn" type="submit">Post</button>
            </form>
            <div class="timeline">
              {events.map((e) => (
                <div class={`tl-item k-${e.kind}`}>
                  <div class="msg">{e.message}</div>
                  <div class="when">{fmtDate(e.at)}{e.author && e.kind === 'comment' ? ` · ${e.author}` : ''}</div>
                </div>
              ))}
              <div class="tl-item"><div class="msg">Order request placed{o.source === 'admin' ? ' (staff)' : ' on the shop checkout'}</div><div class="when">{fmtDate(o.created_ms)}</div></div>
            </div>
          </div>
        </div>

        <div>
          {o.buyer_note ? <div class="card"><h2 class="mb-8">Buyer note</h2><p style="white-space:pre-wrap;margin:0">{o.buyer_note}</p></div> : null}
          {o.ack_optional ? <div class="card"><span class="badge b-info plain">Optional box ticked at checkout</span><p class="muted" style="margin:8px 0 0">“{OPTIONAL_ACK || 'Optional confirmation'}”</p></div> : null}
          <div class="card">
            <h2 class="mb-8">Customer</h2>
            {o.pii_erased_at ? <div class="fw-6">Erased buyer</div> : !o.buyer_email_idx && o.channel === 'pos' ? <div class="fw-6">Counter sale, no customer details</div> : <a href={`/admin/customers/view?k=${o.buyer_email_idx ?? ""}`} style="font-weight:600">{o.buyer_name || (o.channel === 'pos' ? 'Counter sale' : '')}</a>}
            <div class="muted">{prior?.n ?? 0} paid order{prior?.n === 1 ? '' : 's'} · {account ? (account.email_verified_at ? 'has account' : 'account (unverified)') : 'no account'}</div>
            <div class="card-section"><h3 class="mb-4">Contact</h3>{o.pii_erased_at ? <span class="muted">Erased</span> : o.buyer_email ? <a href={`mailto:${o.buyer_email}`}>{o.buyer_email}</a> : <span class="muted">None given</span>}{!o.pii_erased_at && o.shipping_erased_at ? <div class="hint">Kept until {fmtDate(o.shipping_erased_at + retentionPolicy(s).contactAfterCloseDays * 86_400_000, false)} so you can contact the buyer, then erased.</div> : null}</div>
            {pickup ? (
              <div class="card-section">
                <h3 class="mb-4">Pickup</h3>
                <div class="muted">{o.shipping_rate}{pickup.area ? ` · ${pickup.area}` : ''}</div>
                <div>{pickup.address ?? <span class="muted">The pickup rate was deleted or changed: the buyer is told to ask you where to collect it.</span>}</div>
                {pickup.instructions ? <div class="muted" style="white-space:pre-wrap">{pickup.instructions}</div> : null}
                {o.pickup_code ? <div class="mt-8">Pickup code <code class="pickup-code">{o.pickup_code}</code></div> : null}
                <p class="hint">The buyer sees the address and the pickup code only once the order is paid.</p>
                {!o.pii_erased_at && !o.shipping_erased_at ? <div class="spread mt-8"><span>{o.buyer_name}{o.buyer_phone ? <span class="muted"> · {o.buyer_phone}</span> : null}</span><a href={`/admin/orders/${o.id}/address`} style="font-size:13px">Edit</a></div> : <p class="muted">Erased {fmtDate((o.shipping_erased_at ?? o.pii_erased_at)!, false)}</p>}
              </div>
            ) : o.channel === 'pos' ? null : (
              <div class="card-section">
                <div class="spread mb-4"><h3>{o.shipping_kind === 'locker' ? 'Locker or parcel shop' : 'Shipping address'}</h3>{!o.pii_erased_at && !o.shipping_erased_at ? <a href={`/admin/orders/${o.id}/address`} style="font-size:13px">Edit</a> : null}</div>
                {o.pii_erased_at || o.shipping_erased_at ? <p class="muted">Erased {fmtDate((o.shipping_erased_at ?? o.pii_erased_at)!, false)}</p> : o.shipping_kind === 'locker' ? (
                  <div style="line-height:1.6"><div>{o.buyer_name}</div><div class="mono">{o.buyer_locker || '—'}</div><div>{o.buyer_country}</div>{o.buyer_phone ? <div class="muted">{o.buyer_phone}</div> : null}</div>
                ) : <AddressBlock a={orderAddress(o)} />}
                {o.company_id && can(c.var.admin!, 'customers') ? <p style="margin:8px 0 0"><a href={`/admin/companies/${o.company_id}`}>Company account →</a></p> : null}
              </div>
            )}
          </div>
          <div class="card">
            <h2 class="mb-12">More actions</h2>
            <div class="stack" style="gap:8px">
              {holding ? (
                <div class="hstack">
                  <form class="inline" method="post" action={`/admin/orders/${o.id}/close`} data-confirm="Cancel this order? Its stock goes back to the shop.">
                    <button class="btn btn-critical" type="submit" name="to" value="cancelled">Cancel order</button>
                  </form>
                  <form class="inline" method="post" action={`/admin/orders/${o.id}/close`} data-confirm="Mark as expired (unpaid)? Its stock goes back to the shop.">
                    <button class="btn" type="submit" name="to" value="expired">Expire (unpaid)</button>
                  </form>
                </div>
              ) : null}
              {o.status === 'paid' ? (
                <form method="post" action={`/admin/orders/${o.id}/close`} data-confirm={onTerms(o) ? 'Cancel this order? Nothing was paid yet, so there is nothing to refund.' : 'Cancel a PAID order? Refund it yourself: in BTCPay (Invoice → Issue refund), or from your own wallet if you use Bitpify Payments.'}>
                  <label class="check mb-8"><input type="checkbox" name="restock" value="1" checked /> Put the items back in stock</label>
                  <button class="btn btn-critical" type="submit" name="to" value="cancelled">{onTerms(o) ? 'Cancel order' : 'Cancel paid order'}</button>
                </form>
              ) : null}
              {o.flag === 'needs_attention' ? (
                <form method="post" action={`/admin/orders/${o.id}/clear-flag`}><button class="btn" type="submit">Mark attention item resolved</button></form>
              ) : null}
              {!o.pii_erased_at && (o.delivered_at || o.status === 'cancelled' || o.status === 'expired') ? (
                <form method="post" action={`/admin/orders/${o.id}/erase`} data-confirm="Erase name, email, phone and address from this order now? This can't be undone.">
                  <button class="btn btn-plain" type="submit">Erase buyer details now (privacy)</button>
                </form>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  ));
});

const CHANGE_WAITS = 'A change to this order is waiting for payment. Cancel it first, or wait until it is paid.';

const load = (c: Context<AppEnv>) => getOrder(c.env.DB, c.req.param('id')!);

/** The lines a parcel can hold: the physical ones, or every line when none is physical. */
const physicalLines = (lines: OrderLine[]) => (lines.some((l) => !l.digital) ? lines.filter((l) => !l.digital) : lines);

/** Downloads and keys of the order, for staff: terms, use, key ends. Never the keys themselves. */
const DigitalCard = ({ o, d }: { o: OrderView; d: DigitalBlock }) => {
  const paid = d.items.some((it) => it.access);
  const closed = d.items.some((it) => it.access && it.access.state !== 'ok');
  return (
    <div class="card">
      <div class="card-h"><h2 class="hstack"><Icon name="download" /> Downloads</h2></div>
      {!paid ? <p class="muted m-0">Downloads open and keys are assigned when the order is paid.</p> : null}
      {d.items.map((it) => (
        <div class="card-section">
          <div class="spread"><b>{it.name}</b>{it.access ? <span class={`badge ${it.access.state === 'ok' ? 'b-ok' : 'b-bad'}`}>{{ ok: 'Open', revoked: 'Closed', expired: 'Expired', used_up: 'All used' }[it.access.state]}</span> : null}</div>
          {it.access ? (
            <p class="muted m-0">{it.access.maxDownloads ? `${it.access.downloads} of ${it.access.maxDownloads} downloads used` : `${it.access.downloads} downloads, no limit`} · {it.access.expiresAt ? `until ${fmtDate(it.access.expiresAt)}` : 'no end date'} · {it.files.length} file{it.files.length === 1 ? '' : 's'}</p>
          ) : null}
          {it.keys.length ? <p class="m-0 mt-8">License key{it.keys.length === 1 ? '' : 's'}: {it.keys.map((k) => <span class="mono">…{k.hint} </span>)}</p> : null}
        </div>
      ))}
      {d.pendingKeys ? <div class="card-section"><Banner tone="warn" title={`${d.pendingKeys} license key${d.pendingKeys === 1 ? '' : 's'} waiting.`}>The product's key pool is empty. Add keys on the product page: waiting orders get them first, by email.</Banner></div> : null}
      {paid ? (
        <div class="card-section hstack">
          <form class="inline" method="post" action={`/admin/orders/${o.id}/digital/resend`}><button class="btn" type="submit">Email downloads again</button></form>
          <form class="inline" method="post" action={`/admin/orders/${o.id}/digital/reset`} data-confirm="Reset download access? The count starts again, and an ended period restarts from today."><button class="btn" type="submit">{closed ? 'Restore access' : 'Reset access'}</button></form>
          {!closed ? <form class="inline right" method="post" action={`/admin/orders/${o.id}/digital/revoke`} data-confirm="Close this order's downloads? The links stop working. License keys stay with the order."><button class="btn btn-plain" type="submit">Close downloads</button></form> : null}
        </div>
      ) : null}
    </div>
  );
};
const back = (c: Context<AppEnv>, id: string) => c.redirect(`/admin/orders/${id}`, 303);

r.post('/:id/return-requests/:rid/close', async (c) => {
  const id = c.req.param('id');
  const res = await c.env.DB.prepare("UPDATE return_requests SET status = 'closed', closed_at = ?1 WHERE id = ?2 AND order_id = ?3 AND status = 'open'")
    .bind(now(), Number(c.req.param('rid')) || 0, id).run();
  if (res.meta.changes) {
    await addEvent(c.env.DB, id, 'return', `Return request marked as handled by ${who(c)}`, who(c));
    await logActivity(c, `Return request handled: ${id}`);
  }
  flash(c, 'ok', res.meta.changes ? 'Return request marked as handled.' : 'That request was already handled.');
  return c.redirect(`/admin/orders/${id}`, 303);
});

r.post('/:id/comment', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const msg = str((await c.req.parseBody()).message, 1000);
  if (msg) await addEvent(c.env.DB, o.id, 'comment', msg, who(c));
  return back(c, o.id);
});

r.post('/:id/invoice', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const f = await c.req.parseBody();
  const ship = parseMoney(f.shipping);
  if (ship === null) { flash(c, 'err', 'Enter the shipping cost, e.g. 3.00 (0 for free).'); return back(c, o.id); }
  if (!canSendInvoice(o)) { flash(c, 'err', 'This order already has an open invoice.'); return back(c, o.id); }
  if (o.channel === 'pos' && ship) { flash(c, 'err', 'Nothing ships on a counter sale: the shipping cost must be 0.'); return back(c, o.id); }
  try {
    const fresh = await sendInvoice(c.env, c.var.settings, o, ship, { email: !!f.email, author: who(c) });
    if (fresh.status === 'paid' && !fresh.btcpay_invoice_id) flash(c, 'ok', 'The balance covers this order: it is marked as paid and needs no invoice.');
    else flash(c, 'ok', `Invoice for ${money(bitcoinDue(fresh))} created${f.email ? ` and emailed to ${o.buyer_email}` : ''}.`);
  } catch (e: any) {
    flash(c, 'err', `Payment app: ${String(e?.message || e).slice(0, 200)}`);
  }
  return back(c, o.id);
});

r.post('/:id/reopen', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const f = await c.req.parseBody();
  const ship = parseMoney(f.shipping);
  if (ship === null) { flash(c, 'err', 'Enter the shipping cost, e.g. 3.00 (0 for free).'); return back(c, o.id); }
  const opened = await reopenOrder(c.env, o, {
    author: who(c),
    address: { address: str(f.address, 300), city: str(f.city, 80), postalCode: str(f.postal, 20), phone: str(f.phone, 40), locker: str(f.locker, 64) },
  });
  if (!opened.ok) { flash(c, 'err', opened.error); return back(c, o.id); }
  try {
    const fresh = await sendInvoice(c.env, c.var.settings, opened.order, ship, { email: !!f.email, author: who(c) });
    flash(c, 'ok', `Order reopened. Invoice for ${money(bitcoinDue(fresh))} created${f.email && !awaitingApproval(fresh) ? ` and emailed to ${o.buyer_email}` : ''}.`);
  } catch (e: any) {
    flash(c, 'err', `The order is open again and its stock is reserved, but no invoice was created. Try again below. Payment app: ${String(e?.message || e).slice(0, 200)}`);
  }
  return back(c, o.id);
});

r.post('/:id/decline', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const f = await c.req.parseBody();
  const done = await declineOrder(c.env, c.var.settings, o, str(f.reason, 300), who(c));
  flash(c, done ? 'ok' : 'err', done ? `Order declined; stock restored and ${o.buyer_email} emailed.` : 'Nothing changed. This order already has an invoice or was closed.');
  return back(c, o.id);
});

r.post('/:id/resend', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  if (awaitingApproval(o)) { flash(c, 'err', 'This invoice is held for your approval, so there is nothing to send yet. The buyer gets it when you approve it.'); return back(c, o.id); }
  await emailInvoice(c.env, c.var.settings, o);
  flash(c, 'ok', `Invoice emailed to ${o.buyer_email}.`);
  return back(c, o.id);
});

r.post('/:id/recheck', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const after = await refreshFromBtcpay(c.env, c.var.settings, o, 0);
  flash(c, 'ok', `Payment app says: ${after.invoice_status ?? 'unknown'}.`);
  return back(c, o.id);
});

r.post('/:id/mark-paid', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  await markPaid(c.env, c.var.settings, o, 'manual', who(c));
  flash(c, 'ok', 'Marked as paid.');
  return back(c, o.id);
});

r.post('/:id/ship', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const f = await c.req.parseBody();
  // Any carrier the shop knows: the list on the page may be older than the saved choice.
  const carrier = carrierOf(c.var.settings, String(f.carrier))?.id ?? 'other';
  const tracking = str(f.tracking, 40).replace(/\s+/g, '');
  if (!tracking) { flash(c, 'err', 'Enter a tracking number.'); return back(c, o.id); }
  if (o.status !== 'paid') { flash(c, 'err', 'Only paid orders can be shipped.'); return back(c, o.id); }
  if (awaitsBalance(o)) { flash(c, 'err', BALANCE_FIRST); return back(c, o.id); }
  if (o.shipping_kind === 'pickup') { flash(c, 'err', 'A pickup order is not shipped: use Ready for pickup.'); return back(c, o.id); }
  if (await pendingChange(c.env.DB, o.id)) { flash(c, 'err', CHANGE_WAITS); return back(c, o.id); }
  if (await labelOpen(c.env.DB, o.id)) { flash(c, 'err', 'A label for this order is unfinished. Finish or close it first.'); return back(c, o.id); }
  const db = c.env.DB;
  const lines = physicalLines(await getLines(db, o.id));
  // `qty_<n>` fields (n = the line's position among the lines that ship) put only some items in this parcel; none means everything that is left.
  const partial = Object.keys(f).some((k) => k.startsWith('qty_'));
  const want = partial ? Object.fromEntries(lines.map((l, i) => [l.slug, Number(String(f[`qty_${i}`] ?? '0').trim() === '' ? 0 : f[`qty_${i}`])])) : null;
  const plan = planParcel(lines, await shippedQuantities(db, o.id), want);
  if (!plan.ok) { flash(c, 'err', plan.error); return back(c, o.id); }
  await addShipment(db, { orderId: o.id, carrier, tracking, at: now(), by: who(c), parcel: plan.parcel });
  const count = plan.parcel.reduce((a, p) => a + p.quantity, 0);
  const what = plan.completes && !partial ? '' : ` (${count} item${count === 1 ? '' : 's'})`;
  await addEvent(db, o.id, 'fulfillment', `${plan.completes ? 'Shipped' : 'Part shipped'} with ${carrierName(c.var.settings, carrier)} · ${tracking}${what}`, who(c));
  if (plan.completes) {
    // The "shipped" transition; the order's own tracking fields follow the last parcel.
    const res = await db.prepare("UPDATE orders SET status = 'shipped', updated_at = ? WHERE id = ? AND status = 'paid'").bind(new Date().toISOString(), o.id).run();
    if (!res.meta.changes) { flash(c, 'err', 'Only paid orders can be shipped.'); return back(c, o.id); }
    await updateMeta(db, o.id, { tracking_carrier: carrier, tracking_number: tracking, tracking_status: '', tracking_code: '', tracking_checked_at: null, shipped_at: now(), delivered_at: null });
  }
  if (f.notify) {
    const after = (await getOrder(db, o.id))!;
    const parcelOrder = { ...after, tracking_carrier: carrier, tracking_number: tracking };
    const m = await sendMail(c.env, { to: after.buyer_email, ...orderShippedEmail(c.var.settings, parcelOrder, await orderLink(c.env, o.id), plan.completes ? undefined : 'part') });
    await addEvent(db, o.id, 'email', m.ok ? 'Shipping email sent to the buyer' : `Shipping email failed: ${m.error}`);
  }
  if (plan.completes) await emitWebhook(c.env, 'order.shipped', o.id, { ctx: c.executionCtx });
  if (plan.completes && hasLiveTracking(carrier)) c.executionCtx.waitUntil(refreshTracking(c.env, [(await getOrder(db, o.id))!]));
  flash(c, 'ok', plan.completes ? 'Marked as shipped.' : `Parcel saved. ${count} item${count === 1 ? '' : 's'} shipped, the rest is still to ship.`);
  return back(c, o.id);
});

/** The shop's own delivery (core/localDelivery.ts): the time, and out for delivery → delivered. */
const LocalDelivery = ({ o, blocked }: { o: OrderView; blocked: boolean }) => {
  const when = timeText(o, 'en-GB'), t = timeOf(o.local_delivery);
  return (
    <div class="card-section" data-local>
      <h3 class="mb-8">Local delivery</h3>
      <dl class="kv">
        <dt>Time</dt><dd>{when || 'The buyer picked none'}</dd>
        {o.status === 'paid' || o.status === 'shipped' ? <><dt>Status</dt><dd>{o.status === 'paid' ? 'To deliver' : o.delivered_at ? `Delivered ${fmtDate(o.delivered_at)}` : `Out for delivery since ${fmtDate(o.shipped_at ?? 0)}`}</dd></> : null}
      </dl>
      {o.status === 'paid' && !awaitsBalance(o) && !blocked ? (
        <form method="post" action={`/admin/orders/${o.id}/local-out`} class="spread mt-8">
          <label class="check"><input type="checkbox" name="notify" value="1" checked /> Email the buyer that it is on its way</label>
          <button class="btn btn-primary" type="submit"><Icon name="truck" />Out for delivery</button>
        </form>
      ) : null}
      {o.status === 'shipped' && !o.delivered_at ? (
        <div class="hstack mt-8">
          <form class="inline" method="post" action={`/admin/orders/${o.id}/delivered`}><button class="btn btn-primary" type="submit">Mark as delivered</button></form>
          <form class="inline" method="post" action={`/admin/orders/${o.id}/unship`} data-confirm="Set the order back to paid, not out for delivery?"><button class="btn btn-plain" type="submit">Undo</button></form>
        </div>
      ) : null}
      {o.status !== 'shipped' ? (
        <details class="mt-8"><summary class="link">Change the time</summary>
          <form method="post" action={`/admin/orders/${o.id}/delivery-time`} class="mt-8" data-nosavebar>
            <div class="row3">
              <div class="field"><label for="dt-on">Day</label><input id="dt-on" type="date" name="on" value={t?.on ?? ''} required /></div>
              <div class="field"><label for="dt-from">From</label><input id="dt-from" type="time" name="from" value={t?.from ?? ''} required /></div>
              <div class="field"><label for="dt-to">To</label><input id="dt-to" type="time" name="to" value={t?.to === '24:00' ? '23:59' : t?.to ?? ''} required /></div>
            </div>
            <div class="spread"><label class="check"><input type="checkbox" name="notify" value="1" checked /> Email the buyer the new time</label><button class="btn" type="submit">Save time</button></div>
          </form>
        </details>
      ) : null}
    </div>
  );
};

r.post('/:id/local-out', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const f = await c.req.parseBody(), db = c.env.DB;
  if (!isLocal(o) || o.status !== 'paid') { flash(c, 'err', 'Only a paid order with local delivery can go out for delivery.'); return back(c, o.id); }
  if (awaitsBalance(o)) { flash(c, 'err', BALANCE_FIRST); return back(c, o.id); }
  if (await pendingChange(db, o.id)) { flash(c, 'err', CHANGE_WAITS); return back(c, o.id); }
  if (await labelOpen(db, o.id)) { flash(c, 'err', 'A label for this order is unfinished. Finish or close it first.'); return back(c, o.id); }
  const res = await db.prepare("UPDATE orders SET status = 'shipped', updated_at = ? WHERE id = ? AND status = 'paid'").bind(new Date().toISOString(), o.id).run();
  if (!res.meta.changes) { flash(c, 'err', 'Only a paid order with local delivery can go out for delivery.'); return back(c, o.id); }
  await updateMeta(db, o.id, { shipped_at: now(), delivered_at: null });
  await addEvent(db, o.id, 'fulfillment', 'Out for delivery', who(c));
  const after = (await getOrder(db, o.id))!;
  if (f.notify && !after.pii_erased_at) {
    const m = await sendMail(c.env, { to: after.buyer_email, ...outForDeliveryEmail(c.var.settings, after, await orderLink(c.env, o.id)) });
    await addEvent(db, o.id, 'email', m.ok ? 'Out-for-delivery email sent to the buyer' : `Out-for-delivery email failed: ${m.error}`);
  }
  await emitWebhook(c.env, 'order.shipped', o.id, { ctx: c.executionCtx });
  flash(c, 'ok', 'Out for delivery.');
  return back(c, o.id);
});

/** Staff may pick any time, also a full one or one the shop doesn't offer: they know what they can do. */
r.post('/:id/delivery-time', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const f = await c.req.parseBody(), at = parseTime({ on: str(f.on, 10), from: str(f.from, 5), to: str(f.to, 5) }), db = c.env.DB;
  if (!at || at === 'bad' || at.from >= at.to) { flash(c, 'err', 'Enter a day, and a time that ends after it begins.'); return back(c, o.id); }
  const res = await db.prepare("UPDATE orders SET local_delivery = ?2 WHERE id = ?1 AND local_delivery IS NOT NULL AND status IN ('reserved', 'awaiting_payment', 'paid')").bind(o.id, storedTime(at)).run();
  if (!res.meta.changes) { flash(c, 'err', 'The time of this order can’t change any more.'); return back(c, o.id); }
  const after = (await getOrder(db, o.id))!;
  await addEvent(db, o.id, 'fulfillment', `Delivery time: ${timeText(after, 'en-GB')}`, who(c));
  let mailed = '';
  if (f.notify && !after.pii_erased_at) {
    const m = await sendMail(c.env, { to: after.buyer_email, ...deliveryMovedEmail(c.var.settings, after, await orderLink(c.env, o.id)) });
    await addEvent(db, o.id, 'email', m.ok ? 'New delivery time emailed to the buyer' : `Email with the new delivery time failed: ${m.error}`);
    mailed = m.ok ? ' The buyer was emailed.' : ' The email to the buyer failed.';
  }
  flash(c, 'ok', `Delivery time saved.${mailed}`);
  return back(c, o.id);
});

/** A paid pickup order is ready to collect: the "shipped" state without tracking (lib/orders.ts fulfillmentBadge). */
r.post('/:id/pickup-ready', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  if (o.shipping_kind !== 'pickup' || o.status !== 'paid') { flash(c, 'err', 'Only a paid pickup order can be made ready for pickup.'); return back(c, o.id); }
  if (awaitsBalance(o)) { flash(c, 'err', BALANCE_FIRST); return back(c, o.id); }
  const f = await c.req.parseBody();
  const db = c.env.DB;
  if (await pendingChange(db, o.id)) { flash(c, 'err', CHANGE_WAITS); return back(c, o.id); }
  const res = await db.prepare("UPDATE orders SET status = 'shipped', updated_at = ? WHERE id = ? AND status = 'paid'").bind(new Date().toISOString(), o.id).run();
  if (!res.meta.changes) { flash(c, 'err', 'Only a paid pickup order can be made ready for pickup.'); return back(c, o.id); }
  await updateMeta(db, o.id, { shipped_at: now(), delivered_at: null });
  await addEvent(db, o.id, 'fulfillment', 'Ready for pickup', who(c));
  const after = (await getOrder(db, o.id))!;
  if (f.notify && !after.pii_erased_at) {
    const p = await pickupFor(db, after);
    if (p) {
      const m = await sendMail(c.env, { to: after.buyer_email, ...pickupReadyEmail(c.var.settings, after, p, await orderLink(c.env, o.id)) });
      await addEvent(db, o.id, 'email', m.ok ? 'Ready-for-pickup email sent to the buyer' : `Ready-for-pickup email failed: ${m.error}`);
    }
  }
  await emitWebhook(c.env, 'order.shipped', o.id, { ctx: c.executionCtx });
  flash(c, 'ok', 'Marked ready for pickup.');
  return back(c, o.id);
});

r.post('/:id/track', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  await refreshTracking(c.env, [o]);
  const after = (await getOrder(c.env.DB, o.id))!;
  flash(c, after.tracking_status ? 'ok' : 'err', after.tracking_status ? `Tracking: ${after.tracking_status}` : 'No tracking status (check the carrier’s key and the number).');
  return back(c, o.id);
});

r.post('/:id/digital/revoke', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  if (await revokeAccess(c.env.DB, o.id)) await addEvent(c.env.DB, o.id, 'digital', 'Downloads closed', who(c));
  flash(c, 'ok', 'Downloads closed.');
  return back(c, o.id);
});

r.post('/:id/digital/reset', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  if (o.status !== 'paid' && o.status !== 'shipped') { flash(c, 'err', 'Only a paid order has downloads.'); return back(c, o.id); }
  if (await resetAccess(c.env.DB, o.id)) await addEvent(c.env.DB, o.id, 'digital', 'Download access reset', who(c));
  flash(c, 'ok', 'Download access reset.');
  return back(c, o.id);
});

r.post('/:id/digital/resend', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  if (o.status !== 'paid' && o.status !== 'shipped') { flash(c, 'err', 'Only a paid order has downloads.'); return back(c, o.id); }
  if (o.pii_erased_at) { flash(c, 'err', 'The buyer\'s email was erased with the order\'s personal data.'); return back(c, o.id); }
  const d = await digitalBlock(c.env, o.id, 'email');
  const m = await sendMail(c.env, { to: o.buyer_email, ...downloadsEmail(c.var.settings, o, d, await orderLink(c.env, o.id)) });
  await addEvent(c.env.DB, o.id, 'email', m.ok ? 'Downloads emailed to the buyer again' : `Downloads email failed: ${m.error}`, who(c));
  flash(c, m.ok ? 'ok' : 'err', m.ok ? `Downloads emailed to ${o.buyer_email}.` : `The email failed: ${m.error}`);
  return back(c, o.id);
});

r.post('/:id/delivered', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  if (o.status === 'shipped') {
    await updateMeta(c.env.DB, o.id, { delivered_at: now() });
    await addEvent(c.env.DB, o.id, 'fulfillment', o.shipping_kind === 'pickup' ? 'Picked up' : 'Marked as delivered', who(c));
  }
  return back(c, o.id);
});

r.post('/:id/unship', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const res = await c.env.DB.prepare("UPDATE orders SET status = 'paid', updated_at = ? WHERE id = ? AND status IN ('shipped', 'paid')").bind(new Date().toISOString(), o.id).run();
  if (res.meta.changes) {
    await clearShipments(c.env.DB, o.id);
    await updateMeta(c.env.DB, o.id, { tracking_number: '', tracking_status: '', tracking_code: '', shipped_at: null, delivered_at: null });
    await addEvent(c.env.DB, o.id, 'fulfillment', 'Shipments removed', who(c));
  }
  return back(c, o.id);
});

r.post('/:id/close', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const f = await c.req.parseBody();
  const to = f.to === 'expired' ? 'expired' : 'cancelled';
  if (o.status === 'paid' && await pendingChange(c.env.DB, o.id)) { flash(c, 'err', CHANGE_WAITS); return back(c, o.id); }
  if (owes(o)) {
    // Its open invoice must not stay payable.
    const stopped = await stopBalance(c.env, c.var.settings, o);
    if (!stopped.ok) { flash(c, 'err', stopped.error); return back(c, o.id); }
  }
  const ok = await closeOrder(c.env, o, to, !!f.restock, who(c));
  flash(c, ok ? 'ok' : 'err', ok ? (o.status === 'paid' ? (onTerms(o) ? 'Cancelled. Nothing was paid yet, so there is nothing to refund.' : o.balance_open ? `Cancelled. Its deposit of ${money(invoiceTotal(o))} was paid: refund it from this page, or keep it if your terms say so.` : o.tender_cents ? 'Cancelled. Part of it was paid from a balance: refund it from this page.' : 'Cancelled. Refund it yourself: in BTCPay (Invoice → Issue refund), or from your own wallet if you use Bitpify Payments.') : `Order ${to}; stock restored.`) : 'Nothing changed — the order moved on meanwhile.');
  return back(c, o.id);
});

r.post('/:id/clear-flag', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  await updateMeta(c.env.DB, o.id, { flag: '', flag_note: '' });
  await addEvent(c.env.DB, o.id, 'system', `Attention item resolved by ${who(c)}`, who(c));
  return back(c, o.id);
});

r.post('/:id/erase', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  await erasePii(c.env.DB, o.id, who(c), 'by hand');
  await logAccess(c, 'Erased order data', o.id);
  flash(c, 'ok', 'Shipping details and email erased.');
  return back(c, o.id);
});

r.get('/:id/address', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  if (!o.pii_erased_at) await logAccess(c, 'Viewed shipping address', o.id);
  return render(c, `Address · ${o.id}`, 'orders', (
    <form class="page-narrow" method="post" action={`/admin/orders/${o.id}/address`}>
      <PageHeader title={o.shipping_kind === 'pickup' ? 'Buyer details' : 'Shipping address'} sub={o.id} back={`/admin/orders/${o.id}`} />
      <div class="card">
        <div class="row">
          <div class="field"><label for="name-2">Name</label><input id="name-2" type="text" name="name" required maxlength={200} value={o.buyer_name} /></div>
          <div class="field"><label for="phone-2">Phone</label><input id="phone-2" type="tel" name="phone" maxlength={40} value={o.buyer_phone ?? ''} /></div>
        </div>
        {o.shipping_kind === 'locker' ? <div class="field"><label for="locker-2">Locker or parcel shop id</label><input id="locker-2" type="text" name="locker" maxlength={64} value={o.buyer_locker ?? ''} /></div> : null}
        {/* A pickup or locker order collects no street address, so there is none to edit. */}
        {o.shipping_kind === 'pickup' || o.shipping_kind === 'locker' ? (
          <div class="field"><label for="country-2">Country</label><input id="country-2" type="text" name="country" required maxlength={80} value={o.buyer_country} /></div>
        ) : (
          <>
            <div class="field"><label for="street-address-carrier-branch-2">Street address / carrier branch</label><input id="street-address-carrier-branch-2" type="text" name="address" maxlength={300} value={o.buyer_address ?? ''} /></div>
            <div class="row3">
              <div class="field"><label for="city-2">City</label><input id="city-2" type="text" name="city" maxlength={80} value={o.buyer_city ?? ''} /></div>
              <div class="field"><label for="postal-code-2">Postal code</label><input id="postal-code-2" type="text" name="postal" maxlength={20} value={o.buyer_postal_code ?? ''} /></div>
              <div class="field"><label for="country-2">Country</label><input id="country-2" type="text" name="country" required maxlength={80} value={o.buyer_country} /></div>
            </div>
          </>
        )}
        <button class="btn btn-primary" type="submit">Save</button>
      </div>
    </form>
  ));
});

r.post('/:id/address', async (c) => {
  const o = await load(c); if (!o) return c.notFound();
  const f = await c.req.parseBody();
  const name = str(f.name, 200), country = str(f.country, 80);
  if (!name || !country) { flash(c, 'err', 'Name and country are required.'); return c.redirect(`/admin/orders/${o.id}/address`, 303); }
  if (o.pii_erased_at) { flash(c, 'err', 'This order\'s details were erased.'); return back(c, o.id); }
  if (o.channel === 'pos') { flash(c, 'err', 'A counter sale has no address.'); return back(c, o.id); }
  const locked = countryLock(o, country);
  if (locked) { flash(c, 'err', locked); return c.redirect(`/admin/orders/${o.id}/address`, 303); }
  const street = o.shipping_kind !== 'pickup' && o.shipping_kind !== 'locker'; // pickup and locker orders keep no street address
  const { pii, idx } = await sealOrderPii(o.id, {
    name, email: o.buyer_email, phone: str(f.phone, 40) || null, address: street ? str(f.address, 300) || null : null,
    city: street ? str(f.city, 80) || null : null, postalCode: street ? str(f.postal, 20) || null : null, note: o.buyer_note,
    // Kept through the edit: the pickup code never changes, and a locker id only from its own field.
    ...(o.shipping_kind === 'locker' ? { locker: str(f.locker, 64) || null } : {}), ...(o.pickup_code ? { pickupCode: o.pickup_code } : {}),
    ...(o.buyer_company ? { company: o.buyer_company } : {}), ...(o.buyer_vat_id ? { vatId: o.buyer_vat_id } : {}),
  });
  await c.env.DB.prepare(
    `UPDATE orders SET buyer_pii = ?, buyer_email_idx = ?, buyer_name = '[sealed]', buyer_email = '[sealed]', buyer_phone = NULL, buyer_address = NULL,
       buyer_city = NULL, buyer_postal_code = NULL, buyer_note = NULL, buyer_country = ?, ship_country = ?, updated_at = ? WHERE id = ?`,
  ).bind(pii, idx, country, countryCode(country), new Date().toISOString(), o.id).run();
  await addEvent(c.env.DB, o.id, 'system', 'Shipping address edited', who(c));
  const retaxed = await retaxForCountry(c.env.DB, c.var.settings, o.id);
  if (retaxed) await addEvent(c.env.DB, o.id, 'system', retaxed, who(c));
  const reduty = await redutyForCountry(c.env.DB, c.var.settings, o.id, o.buyer_country);
  if (reduty) await addEvent(c.env.DB, o.id, 'system', reduty, who(c));
  await logAccess(c, 'Edited shipping address', o.id);
  flash(c, 'ok', `Address updated.${retaxed ? ` ${retaxed}` : ''}${reduty ? ` ${reduty}` : ''}`);
  return back(c, o.id);
});

export default r;

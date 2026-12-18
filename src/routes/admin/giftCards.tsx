// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/** Gift cards (lib/giftcards.ts): find one, disable or void it, send a new code. Needs the Store credit permission. */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../../types';
import { flash } from '../../lib/auth';
import { getCard, listCards, outstandingGiftCards, sendNewCode, setCardDisabled, voidCard, type GiftCard } from '../../lib/giftcards';
import { addEvent } from '../../lib/orders';
import { fmtDate, money, str } from '../../lib/util';
import { EmptyState, PageHeader } from '../../views/ui';
import { logActivity, render, who } from './common';

const r = new Hono<AppEnv>();

const state = (g: GiftCard) => (g.voided_at ? ['b-warn', 'Voided'] : g.disabled_at ? ['b-warn', 'Disabled'] : g.balance <= 0 ? ['', 'Spent'] : ['b-ok', 'Active']);

/** One card with its actions; `back` is where the actions return to. */
export const GiftCardRow = ({ g, back }: { g: GiftCard; back: string }) => {
  const [tone, label] = state(g);
  const act = (name: string, text: string, confirm: string) => (
    <form method="post" action={`/admin/gift-cards/${g.id}/${name}`} data-confirm={confirm} style="display:inline">
      <input type="hidden" name="back" value={back} />
      <button class="btn btn-sm" type="submit">{text}</button>
    </form>
  );
  return (
    <div class="card-section mt-0">
      <div class="spread"><b>····{g.last4}</b><span><span class={`badge ${tone}`}>{label}</span> {money(g.balance)} of {money(g.value_cents)}</span></div>
      <div class="subtle">Bought {fmtDate(g.created_at, false)} with <a href={`/admin/orders/${g.order_id}`}>{g.order_id}</a>{g.emailed_at ? '' : ' · code not emailed yet'}</div>
      {g.voided_at && g.balance <= 0 ? null : (
        <div class="hstack" style="margin-top:6px">
          {!g.voided_at ? (g.disabled_at ? act('enable', 'Enable', 'Let this card be spent again?') : act('disable', 'Disable', 'Stop this card from being spent? You can enable it again.')) : null}
          {!g.voided_at ? act('resend', 'Send a new code', 'Email the buyer a new code? The old one stops working.') : null}
          {act('void', 'Void', `Remove the ${money(g.balance)} left on this card for good? Do this before refunding its purchase.`)}
        </div>
      )}
    </div>
  );
};

r.get('/', async (c) => {
  const q = str(c.req.query('q'), 30).replace(/[\s-]/g, '').toUpperCase().slice(-4);
  const [cards, owed] = await Promise.all([listCards(c.env.DB, q), outstandingGiftCards(c.env.DB)]);
  return render(c, 'Gift cards', 'giftcards', (
    <div class="page-narrow">
      <PageHeader title="Gift cards" sub={`Outstanding: ${money(owed)}`} />
      <form class="toolbar" method="get" action="/admin/gift-cards"><input type="search" name="q" value={q} placeholder="Last 4 characters of a code" aria-label="Last 4 characters of a code" /></form>
      <div class="card">
        {cards.map((g) => <GiftCardRow g={g} back="/admin/gift-cards" />)}
        {!cards.length ? <EmptyState title="No gift cards">Cards appear here once an order that buys one is paid.</EmptyState> : null}
      </div>
    </div>
  ));
});

async function target(c: Context<AppEnv>) {
  const g = await getCard(c.env.DB, str(c.req.param('id'), 40));
  const f = await c.req.parseBody();
  // Back to where the button was: this list, or the order page. Nothing else.
  const back = g && f.back === `/admin/orders/${g.order_id}` ? `/admin/orders/${g.order_id}` : '/admin/gift-cards';
  return { g, back };
}

async function log(c: Context<AppEnv>, g: GiftCard, what: string) {
  await logActivity(c, `Gift card ····${g.last4} (${g.order_id}): ${what}`);
  await addEvent(c.env.DB, g.order_id, 'digital', `Gift card ····${g.last4} ${what} by ${who(c)}`, who(c));
}

r.post('/:id/disable', async (c) => {
  const { g, back } = await target(c);
  if (!g) return c.notFound();
  if (await setCardDisabled(c.env.DB, g.id, true)) { await log(c, g, 'disabled'); flash(c, 'ok', 'Card disabled.'); } else flash(c, 'err', 'Nothing changed.');
  return c.redirect(back, 303);
});

r.post('/:id/enable', async (c) => {
  const { g, back } = await target(c);
  if (!g) return c.notFound();
  if (await setCardDisabled(c.env.DB, g.id, false)) { await log(c, g, 'enabled'); flash(c, 'ok', 'Card enabled.'); } else flash(c, 'err', 'Nothing changed.');
  return c.redirect(back, 303);
});

r.post('/:id/void', async (c) => {
  const { g, back } = await target(c);
  if (!g) return c.notFound();
  const removed = await voidCard(c.env.DB, g.id, who(c));
  await log(c, g, `voided, ${money(removed)} removed`);
  flash(c, 'ok', `Card voided. ${money(removed)} removed.`);
  return c.redirect(back, 303);
});

r.post('/:id/resend', async (c) => {
  const { g, back } = await target(c);
  if (!g) return c.notFound();
  const res = await sendNewCode(c.env, c.var.settings, g.id);
  if (res.ok) { await log(c, g, 'given a new code'); flash(c, 'ok', 'A new code was emailed to the buyer.'); } else flash(c, 'err', res.error!);
  return c.redirect(back, 303);
});

export default r;

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import type { Child } from 'hono/jsx';
import type { SetupCard, SetupCardId } from '../lib/setupCards';

/** Simple line pictures drawn for Bitpify. They take their color from the admin's accent (`.setup-ico`). */
const PICTURES: Record<SetupCardId, Child> = {
  product: <><path d="M8 20 24 12l16 8v16L24 44 8 36z" /><path d="M8 20l16 8 16-8M24 28v16" /></>,
  design: <><rect x="6" y="8" width="36" height="32" rx="4" /><path d="M6 18h36M16 18v22" /><circle cx="12" cy="13" r="1" /></>,
  payments: <><circle cx="24" cy="24" r="17" /><path d="M20 15v18M20 15h6a4.5 4.5 0 0 1 0 9h-6m0 0h7a4.5 4.5 0 0 1 0 9h-7" /></>,
  shipping: <><path d="M5 12h25v22H5zM30 20h8l5 6v8H30z" /><circle cx="14" cy="36" r="4" /><circle cx="36" cy="36" r="4" /></>,
  email: <><rect x="5" y="10" width="38" height="28" rx="4" /><path d="m6 13 18 14 18-14" /></>,
  details: <><path d="M6 20 10 9h28l4 11" /><path d="M8 20v20h32V20" /><path d="M6 20a6 6 0 0 0 12 0 6 6 0 0 0 12 0 6 6 0 0 0 12 0M20 40V30h8v10" /></>,
};

export function SetupCards({ storeName, cards, canHide }: { storeName: string; cards: SetupCard[]; canHide: boolean }) {
  return (
    <section class="setup" aria-labelledby="setup-h">
      <div class="setup-head">
        <h2 id="setup-h">Let’s set up {storeName}</h2>
        {canHide ? <form method="post" action="/admin/setup-cards/hide"><button class="btn btn-plain" type="submit">Hide setup</button></form> : null}
      </div>
      <div class="setup-grid">
        {cards.map((card) => (
          <article class="card setup-card">
            <svg class="setup-ico" viewBox="0 0 48 48" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{PICTURES[card.id]}</svg>
            <h3>{card.title}</h3>
            <p>{card.text}</p>
            <a class="btn" href={card.href}>{card.button}</a>
          </article>
        ))}
      </div>
    </section>
  );
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/**
 * The storefront contact form (theme section "Contact form"; POST /contact in routes/shop.tsx).
 * A plain form post: it works without JavaScript apart from the bot check.
 */
import type { FC } from 'hono/jsx';
import { t } from '../i18n/index.ts';

export const MAX_CONTACT_NAME = 100;
export const MAX_CONTACT_MESSAGE = 4000;

export type ContactAttempt = {
  values: { name: string; email: string; message: string };
  /** The page to return to once it is sent. */
  back: string;
  error: { field: 'email' | 'message' | 'form'; text: string };
};

export const ContactForm: FC<{ siteKey: string; button?: string; attempt?: ContactAttempt }> = ({ siteKey, button, attempt }) => {
  const v = attempt?.values;
  const err = (f: string) => (attempt?.error.field === f ? <span class="field-error" id={`ct-${f}-err`}>{attempt.error.text}</span> : null);
  const bad = (f: string) => (attempt?.error.field === f ? { 'aria-invalid': 'true' as const, 'aria-describedby': `ct-${f}-err` } : {});
  return (
    <form class="t-contact-form" method="post" action="/contact">
      {attempt ? <input type="hidden" name="back" value={attempt.back} /> : null}
      {attempt?.error.field === 'form' ? <p class="notice err" role="alert">{attempt.error.text}</p> : null}
      <div class="field">
        <label for="ct-name">{t('Name')} <span class="muted">{t('(optional)')}</span></label>
        <input id="ct-name" name="name" type="text" maxlength={MAX_CONTACT_NAME} autocomplete="name" value={v?.name ?? ''} />
      </div>
      <div class="field">
        <label for="ct-email">{t('Email')}</label>
        <input id="ct-email" name="email" type="email" maxlength={254} autocomplete="email" required value={v?.email ?? ''} {...bad('email')} />
        {err('email')}
      </div>
      <div class="field">
        <label for="ct-message">{t('Message')}</label>
        <textarea id="ct-message" name="message" rows={6} maxlength={MAX_CONTACT_MESSAGE} required {...bad('message')}>{v?.message ?? ''}</textarea>
        {err('message')}
      </div>
      {/* Bots fill every field; people never see this one. */}
      <div class="honeypot" aria-hidden="true"><label for="ct-website">{t('Website')}</label><input id="ct-website" name="website" type="text" tabindex={-1} autocomplete="off" /></div>
      {siteKey ? <div class="cf-turnstile" data-sitekey={siteKey} data-theme="auto" style="margin:4px 0 12px"></div> : null}
      <button class="btn btn-primary" type="submit">{button || t('Send message')}</button>
      {siteKey ? <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script> : null}
    </form>
  );
};

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** @jsxImportSource hono/jsx */
/**
 * The password page (Online store → Preferences → Password protection). Its
 * layout is the theme's "Password page" template, edited in the theme editor
 * like any other: the Password page section (logo, the message from
 * Preferences, an email signup tagged "password-page" and the password form)
 * plus any sections the merchant adds. No header or footer, since every other
 * page leads back here.
 */
import { raw } from 'hono/html';
import { currentLang } from '../i18n/index.ts';
import type { FC } from 'hono/jsx';
import type { Settings } from '../types';
import type { Theme } from '../theme/schema';
import { GroupSections, type RenderCtx } from '../theme/render';
import { Flash, StoreHead } from './ui';

export const PasswordPage: FC<{
  settings: Settings;
  theme: Theme;
  next: string;
  error?: string;
  editor?: boolean;
  flash?: { kind: string; msg: string } | null;
}> = ({ settings, theme, next, error, editor, flash }) => {
  const ctx: RenderCtx = { theme, settings, customer: null, editor, turnstileKey: '', password: { next, error } };
  return (
    <>
      {raw('<!DOCTYPE html>')}
      <html lang={currentLang()} class={editor ? 't-editor' : undefined}>
        <StoreHead title={`Opening soon · ${settings.store_name}`} theme={theme} noindex editor={editor} />
        <body class={`shop scheme-${theme.settings.page_scheme}`}>
          <main class="t-main" id="main" tabindex={-1}>
            <Flash f={flash ?? null} />
            <GroupSections group="password" ctx={ctx} />
          </main>
        </body>
      </html>
    </>
  );
};

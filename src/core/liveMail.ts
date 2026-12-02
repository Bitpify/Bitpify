// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/** The sender address: MAIL_FROM is the default, Admin → Settings → Notifications can replace it. Set by loadSettings. */
export const MAIL = { from: '' };

const ADDR = '[^\\s@<>()\\[\\]\\\\,;:"]+@[^\\s@<>()\\[\\]\\\\,;:"]+\\.[a-z]{2,}';
const FROM_RE = new RegExp(`^(?:${ADDR}|[^<>"\\r\\n]{1,80}\\s<${ADDR}>)$`, 'i');

/** "shop@example.com" or "Example Shop <shop@example.com>". Nothing that could add headers or a second recipient. */
export const validMailFrom = (v: string) => v.length <= 200 && FROM_RE.test(v);

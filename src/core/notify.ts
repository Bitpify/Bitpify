// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { formatMoney } from "./catalog.ts";
import { MAIL } from "./liveMail.ts";
import { CMS_URL, ORDER_PREFIX, STORE_NAME } from "./store.ts";

/**
 * One owner notifier. Email through the shop's Resend key is the default channel:
 * it goes to every owner account, or to ALERT_EMAIL when that is set ("off" turns
 * email alerts off). ntfy (NTFY_TOPIC_URL) and Telegram are optional extras with
 * the same title and body. Callers pass no buyer names, emails,
 * phones or addresses. The order helper below only includes the order id,
 * item count, total and admin link.
 */

export type NotifyEnv = {
  NTFY_TOPIC_URL?: string;
  NTFY_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  /** Email alerts: the shop's Resend key and sender, and optionally who gets them. */
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  ALERT_EMAIL?: string;
  /** Read for the owner accounts' addresses when ALERT_EMAIL is empty. */
  DB?: D1Database;
};

const EMAIL_RE = /^[^\s@<>",;]{1,64}@[^\s@<>",;]{1,190}\.[A-Za-z]{2,24}$/;
const MAX_ALERT_RECIPIENTS = 5;

/** The ALERT_EMAIL value: "off", or up to five addresses separated by commas or spaces. Returns an error or null. */
export function checkAlertEmail(v: string): string | null {
  const value = v.trim();
  if (value.toLowerCase() === "off") return null;
  const list = value.split(/[\s,]+/).filter(Boolean);
  if (!list.length || list.length > MAX_ALERT_RECIPIENTS) return `Enter one to ${MAX_ALERT_RECIPIENTS} email addresses, or off.`;
  const bad = list.find((a) => !EMAIL_RE.test(a));
  return bad ? `${bad.slice(0, 60)} is not an email address.` : null;
}

/** Who gets email alerts: ALERT_EMAIL, else every owner account. Empty when turned off or nobody qualifies. */
export async function alertRecipients(env: NotifyEnv): Promise<string[]> {
  const set = typeof env.ALERT_EMAIL === "string" ? env.ALERT_EMAIL.trim() : "";
  if (set.toLowerCase() === "off") return [];
  if (set) return checkAlertEmail(set) ? [] : [...new Set(set.split(/[\s,]+/).filter(Boolean))];
  if (!env.DB || typeof env.DB.prepare !== "function") return [];
  try {
    const { results } = await env.DB.prepare(
      `SELECT email FROM cms_admins WHERE role = 'owner' ORDER BY created_at LIMIT ${MAX_ALERT_RECIPIENTS}`,
    ).all<{ email: string }>();
    return results.map((r) => r.email).filter((e) => EMAIL_RE.test(e));
  } catch {
    return [];
  }
}

export type WaitUntilCtx = { waitUntil(promise: Promise<unknown>): void };

export type OwnerNotice = {
  title: string;
  body: string;
};

const NOTIFY_TIMEOUT_MS = 2500;

/** Order id, optional item count, total, and the admin link. No buyer fields. */
export function orderReservedNotice(notice: {
  id: string;
  totalCents: number;
  itemCount?: number;
  backorder?: boolean;
}): OwnerNotice {
  const lines = [notice.id];
  if (notice.itemCount != null && Number.isFinite(notice.itemCount)) {
    lines.push(`${notice.itemCount} item${notice.itemCount === 1 ? "" : "s"}`);
  }
  if (notice.backorder) lines.push("Includes backordered items");
  lines.push(formatMoney(notice.totalCents), `${CMS_URL}/admin/orders/${notice.id}`);
  return { title: `${ORDER_PREFIX} order reserved`, body: lines.join("\n") };
}

function topicUrl(raw: string | undefined): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Header values must be ASCII. Workers fetch throws on a non-ByteString header. */
function asciiHeader(value: string, fallback: string): string {
  const clean = value.replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim();
  return clean || fallback;
}

function readWaitUntil(ctx: WaitUntilCtx | undefined): ((promise: Promise<unknown>) => void) | null {
  if (!ctx || typeof ctx !== "object") return null;
  const fn = ctx.waitUntil;
  if (typeof fn !== "function") return null;
  return (promise) => {
    Reflect.apply(fn, ctx, [promise]);
  };
}

function logFailure(channel: string, error: unknown): void {
  // Fetch messages often embed the request URL. Log the name only.
  const name = error instanceof Error && error.name ? error.name : "Error";
  console.warn(`${channel} notification failed: ${name}`);
}

async function postNtfy(
  env: NotifyEnv,
  notice: OwnerNotice,
  fetchImpl: typeof fetch,
): Promise<void> {
  const configured = typeof env.NTFY_TOPIC_URL === "string" ? env.NTFY_TOPIC_URL.trim() : "";
  if (!configured) return;
  const url = topicUrl(configured);
  if (!url) {
    console.warn("ntfy notification skipped");
    return;
  }
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    Title: asciiHeader(notice.title, "Bitpify"),
  });
  const token = typeof env.NTFY_TOKEN === "string" ? env.NTFY_TOKEN.trim() : "";
  if (token && /^[\x21-\x7E]+$/.test(token)) headers.set("Authorization", `Bearer ${token}`);
  try {
    const response = await fetchImpl(url, { method: "POST", headers, body: notice.body });
    if (!response.ok) console.warn(`ntfy notification failed: HTTP ${response.status}`);
  } catch (error) {
    logFailure("ntfy", error);
  }
}

async function postTelegram(
  env: NotifyEnv,
  notice: OwnerNotice,
  fetchImpl: typeof fetch,
): Promise<void> {
  const token = typeof env.TELEGRAM_BOT_TOKEN === "string" ? env.TELEGRAM_BOT_TOKEN.trim() : "";
  const chat = typeof env.TELEGRAM_CHAT_ID === "string" ? env.TELEGRAM_CHAT_ID.trim() : "";
  if (!token || !chat || !/^[\x21-\x7E]+$/.test(token)) return;
  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chat,
        text: `${notice.title}\n${notice.body}`,
        disable_web_page_preview: true,
      }),
    });
    if (!response.ok) console.warn(`telegram notification failed: HTTP ${response.status}`);
  } catch (error) {
    logFailure("telegram", error);
  }
}

const escHtml = (v: string) => v.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

async function postEmail(env: NotifyEnv, notice: OwnerNotice, fetchImpl: typeof fetch): Promise<void> {
  const key = typeof env.RESEND_API_KEY === "string" ? env.RESEND_API_KEY.trim() : "";
  const from = MAIL.from || (typeof env.MAIL_FROM === "string" ? env.MAIL_FROM.trim() : "");
  if (!key || !from || !/^[\x21-\x7E]+$/.test(key)) return;
  const to = await alertRecipients(env);
  if (!to.length) return;
  const footer = "Order alert from your shop. Change who gets these in Admin → Settings → Notifications.";
  const text = `${notice.body}\n\n${footer}`;
  const html = `<p style="white-space:pre-wrap;font-family:system-ui,sans-serif">${escHtml(notice.body)}</p>`
    + `<p style="color:#666;font-size:12px;font-family:system-ui,sans-serif">${escHtml(footer)}</p>`;
  try {
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject: `${STORE_NAME}: ${notice.title}`.slice(0, 200), text, html }),
    });
    if (!response.ok) console.warn(`email notification failed: HTTP ${response.status}`);
  } catch (error) {
    logFailure("email", error);
  }
}

async function deliver(env: NotifyEnv, notice: OwnerNotice, fetchImpl: typeof fetch): Promise<void> {
  await Promise.all([postEmail(env, notice, fetchImpl), postNtfy(env, notice, fetchImpl), postTelegram(env, notice, fetchImpl)]);
}

/**
 * Tell the owner by email, and by ntfy and Telegram where set. An unset channel is a no-op. Failures are logged
 * in one short line, without the topic URL or token, and are never thrown.
 * Uses `ctx.waitUntil` when the runtime provides it; otherwise awaits with a
 * short timeout so a hung topic cannot block the caller.
 */
export async function notifyOwner(
  env: NotifyEnv,
  notice: OwnerNotice,
  opts?: { ctx?: WaitUntilCtx; fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<void> {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const work = deliver(env, notice, fetchImpl);
  const waitUntil = readWaitUntil(opts?.ctx);
  if (waitUntil) {
    waitUntil(work);
    return;
  }
  const timeoutMs = opts?.timeoutMs ?? NOTIFY_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

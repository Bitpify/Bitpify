// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { formatMoney } from "./catalog.ts";
import { CMS_URL, ORDER_PREFIX } from "./store.ts";

/**
 * One owner notifier. ntfy is the topic in NTFY_TOPIC_URL; Telegram is optional
 * and uses the same title and body. Callers pass no buyer names, emails,
 * phones or addresses. The order helper below only includes the order id,
 * item count, total and admin link.
 */

export type NotifyEnv = {
  NTFY_TOPIC_URL?: string;
  NTFY_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
};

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

async function deliver(env: NotifyEnv, notice: OwnerNotice, fetchImpl: typeof fetch): Promise<void> {
  await Promise.all([postNtfy(env, notice, fetchImpl), postTelegram(env, notice, fetchImpl)]);
}

/**
 * Tell the owner. An unset ntfy topic is a no-op for ntfy. Failures are logged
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

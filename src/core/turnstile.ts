// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import { TURNSTILE_HOSTS } from "./store.ts";

/** The addresses of markets with a domain of their own (lib/markets.ts): the same for every request, set with the markets. */
let marketHosts: readonly string[] = [];
export const setMarketHosts = (hosts: readonly string[]): void => { marketHosts = hosts; };

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const TOKEN_RE = /^[A-Za-z0-9._-]{1,2048}$/;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^[0-9a-f:]{2,64}$/i;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/** Exact host, or one DNS label in front of a "*.suffix" entry (preview deploys). */
export function turnstileHostnameAllowed(hostname: string, allowed: readonly string[] = [...TURNSTILE_HOSTS, ...marketHosts]): boolean {
  const h = hostname.toLowerCase();
  return allowed.some((entry) => {
    const e = entry.toLowerCase();
    if (!e.startsWith("*.")) return h === e;
    const suffix = e.slice(1);
    return h.endsWith(suffix) && LABEL_RE.test(h.slice(0, -suffix.length));
  });
}

export function clientIp(request: Request): string | null {
  const value = request.headers.get("cf-connecting-ip")?.trim() ?? "";
  if (IPV4_RE.test(value) || IPV6_RE.test(value)) return value;
  return null;
}

export function isTurnstileToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_RE.test(value);
}

export type TurnstileResult = { ok: true } | { ok: false; reason: "missing-secret" | "failed" };

/**
 * Siteverify. Missing secret fails closed. The hostname must match
 * `store.turnstileHosts` in store.config.ts.
 */
export async function verifyTurnstile(input: {
  secret: string | undefined;
  token: string;
  remoteIp: string | null;
  fetchImpl?: typeof fetch;
}): Promise<TurnstileResult> {
  const secret = input.secret?.trim() ?? "";
  if (!secret) return { ok: false, reason: "missing-secret" };
  const body = new URLSearchParams({ secret, response: input.token });
  if (input.remoteIp) body.set("remoteip", input.remoteIp);
  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) return { ok: false, reason: "failed" };
    const payload = (await response.json()) as { success?: unknown; hostname?: unknown };
    if (payload.success !== true || typeof payload.hostname !== "string") {
      return { ok: false, reason: "failed" };
    }
    if (!turnstileHostnameAllowed(payload.hostname)) return { ok: false, reason: "failed" };
    return { ok: true };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

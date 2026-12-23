// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { alertRecipients, checkAlertEmail, notifyOwner, orderReservedNotice } from "../src/core/notify.ts";

const TOPIC = "https://ntfy.example.test/shop-topic";
const TOKEN = "ntfy-test-token";

test("order notice has the order id, item count, total, and admin link, and no buyer fields", () => {
  const notice = orderReservedNotice({ id: "EXM-20261113-abcdef01", totalCents: 4100, itemCount: 2 });
  assert.equal(notice.title, "EXM order reserved");
  assert.match(notice.body, /^EXM-20261113-abcdef01\n2 items\n/);
  assert.match(notice.body, /€41\.00/);
  assert.match(notice.body, /https:\/\/shop\.example\.com\/admin\/orders\/EXM-20261113-abcdef01/);
  assert.equal(notice.body.includes("ada@"), false);
  assert.equal(notice.body.includes("Lovelace"), false);
  assert.equal(notice.body.includes("Rua"), false);
});

test("notifyOwner POSTs plain text with an ASCII Title when the topic URL is set", async () => {
  const calls: Array<{ url: string; method: string; title: string; authorization: string; contentType: string; body: string }> = [];
  await notifyOwner(
    { NTFY_TOPIC_URL: TOPIC, NTFY_TOKEN: TOKEN },
    { title: "⚠️ EXM order reserved", body: "EXM-20261118-abcdef01\n1 item\n€41.00" },
    {
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          title: headers.get("Title") ?? "",
          authorization: headers.get("Authorization") ?? "",
          contentType: headers.get("Content-Type") ?? "",
          body: typeof init?.body === "string" ? init.body : "",
        });
        return new Response("ok", { status: 200 });
      },
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, TOPIC);
  assert.equal(calls[0]?.method, "POST");
  assert.equal(calls[0]?.title, "EXM order reserved");
  assert.equal(calls[0]?.authorization, `Bearer ${TOKEN}`);
  assert.match(calls[0]?.contentType ?? "", /text\/plain/);
  assert.match(calls[0]?.body ?? "", /EXM-20261118-abcdef01/);
  assert.equal(calls[0]?.body.includes(TOPIC), false);
  assert.equal(calls[0]?.body.includes(TOKEN), false);
});

test("unset ntfy config is a no-op", async () => {
  let calls = 0;
  await notifyOwner({ NTFY_TOPIC_URL: "   " }, { title: "Hi", body: "There" }, {
    fetchImpl: async () => {
      calls += 1;
      return new Response("no");
    },
  });
  await notifyOwner({}, { title: "Hi", body: "There" }, {
    fetchImpl: async () => {
      calls += 1;
      return new Response("no");
    },
  });
  assert.equal(calls, 0);
});

test("a failed ntfy send is logged without the topic URL and does not throw", async () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    await notifyOwner(
      { NTFY_TOPIC_URL: TOPIC, NTFY_TOKEN: TOKEN },
      { title: "Order", body: "EXM-1" },
      {
        fetchImpl: async () => {
          throw new Error(`connect ${TOPIC} token ${TOKEN}`);
        },
      },
    );
    await notifyOwner(
      { NTFY_TOPIC_URL: TOPIC },
      { title: "Order", body: "EXM-1" },
      { fetchImpl: async () => new Response("nope", { status: 503 }) },
    );
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.some((line) => line.includes(TOPIC) || line.includes(TOKEN)), false);
  assert.equal(warnings.includes("ntfy notification failed: Error"), true);
  assert.equal(warnings.includes("ntfy notification failed: HTTP 503"), true);
});

test("notifyOwner uses waitUntil when the runtime provides it", async () => {
  const pending: Array<Promise<unknown>> = [];
  let started = false;
  let release!: (response: Response) => void;
  const gate = new Promise<Response>((resolve) => {
    release = resolve;
  });
  await notifyOwner(
    { NTFY_TOPIC_URL: TOPIC },
    { title: "Order", body: "EXM-1" },
    {
      ctx: {
        waitUntil(promise) {
          pending.push(promise);
        },
      },
      fetchImpl: () => {
        started = true;
        return gate;
      },
    },
  );
  assert.equal(started, true);
  assert.equal(pending.length, 1);
  let settled = false;
  pending[0]?.then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  release(new Response("ok"));
  await Promise.all(pending);
  assert.equal(settled, true);
});

test("without waitUntil a hung topic does not block past the timeout", async () => {
  let fetched = false;
  const started = Date.now();
  await notifyOwner(
    { NTFY_TOPIC_URL: TOPIC },
    { title: "Order", body: "EXM-1" },
    {
      timeoutMs: 30,
      fetchImpl: () => new Promise((resolve) => {
        setTimeout(() => {
          fetched = true;
          resolve(new Response("ok"));
        }, 500);
      }),
    },
  );
  assert.ok(Date.now() - started < 400);
  assert.equal(fetched, false);
});

// ── Email alerts (Resend) ─────────────────────────────────────────────────
const ownersDb = (emails: string[]) => ({
  prepare: (sql: string) => {
    assert.match(sql, /FROM cms_admins WHERE role = 'owner'/);
    return { all: async () => ({ results: emails.map((email) => ({ email })) }) };
  },
}) as unknown as D1Database;

const captureMail = () => {
  const sent: Array<{ url: string; auth: string; body: { from: string; to: string[]; subject: string; text: string } }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), auth: new Headers(init?.headers).get("Authorization") ?? "", body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  return { sent, fetchImpl };
};

const MAIL_ENV = { RESEND_API_KEY: "re_test_key", MAIL_FROM: "Shop <shop@example.com>" };

test("order alerts are emailed through Resend to every owner account by default", async () => {
  const { sent, fetchImpl } = captureMail();
  await notifyOwner({ ...MAIL_ENV, DB: ownersDb(["owner@example.com", "partner@example.com"]) },
    { title: "EXM order reserved", body: "EXM-20261223-abcdef01\n1 item\n€41.00" }, { fetchImpl });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, "https://api.resend.com/emails");
  assert.equal(sent[0]?.auth, "Bearer re_test_key");
  assert.deepEqual(sent[0]?.body.to, ["owner@example.com", "partner@example.com"]);
  assert.equal(sent[0]?.body.from, "Shop <shop@example.com>");
  assert.match(sent[0]?.body.subject ?? "", /EXM order reserved$/);
  assert.match(sent[0]?.body.text ?? "", /EXM-20261223-abcdef01/);
});

test("ALERT_EMAIL replaces the owner list, and off turns email alerts off", async () => {
  const db = ownersDb(["owner@example.com"]);
  assert.deepEqual(await alertRecipients({ ALERT_EMAIL: "alerts@example.com, ops@example.com", DB: db }), ["alerts@example.com", "ops@example.com"]);
  assert.deepEqual(await alertRecipients({ ALERT_EMAIL: " OFF ", DB: db }), []);
  assert.deepEqual(await alertRecipients({ DB: db }), ["owner@example.com"]);
  const { sent, fetchImpl } = captureMail();
  await notifyOwner({ ...MAIL_ENV, ALERT_EMAIL: "off", DB: db }, { title: "Hi", body: "There" }, { fetchImpl });
  assert.equal(sent.length, 0);
});

test("without a Resend key or a sender, no email is attempted", async () => {
  const db = ownersDb(["owner@example.com"]);
  for (const env of [{ MAIL_FROM: "shop@example.com", DB: db }, { RESEND_API_KEY: "re_x", DB: db }]) {
    const { sent, fetchImpl } = captureMail();
    await notifyOwner(env, { title: "Hi", body: "There" }, { fetchImpl });
    assert.equal(sent.length, 0);
  }
});

test("checkAlertEmail accepts up to five addresses or off", () => {
  assert.equal(checkAlertEmail("off"), null);
  assert.equal(checkAlertEmail("a@example.com b@example.com"), null);
  assert.match(checkAlertEmail("not-an-email") ?? "", /not an email/);
  assert.match(checkAlertEmail(Array.from({ length: 6 }, (_, i) => `a${i}@example.com`).join(",")) ?? "", /one to 5/);
});

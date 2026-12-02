// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { notifyOwner, orderReservedNotice } from "../src/core/notify.ts";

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

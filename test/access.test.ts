// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { accessConfigured, accessEmail, hasAccess } from "../src/lib/access.ts";

const TEAM = "https://unit-team.cloudflareaccess.com";
const AUD = "aud-unit-test-0123456789";
const env = { CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD } as any;

const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (url === `${TEAM}/cdn-cgi/access/certs`) return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } });
  return realFetch(input, init);
}) as typeof fetch;

const sign = (claims: Record<string, unknown>, aud = AUD, iss = TEAM) =>
  new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime("5m").sign(privateKey);
const req = (token?: string) => new Request("https://shop.example.com/admin/setup", { headers: token ? { "cf-access-jwt-assertion": token } : {} });

test("the verified Access email is returned lower-cased", async () => {
  const t = await sign({ email: "Owner@Example.com" });
  assert.equal(await accessEmail(req(t), env), "owner@example.com");
  assert.equal(await hasAccess(req(t), env), true);
});

test("a token for another application, issuer or a tampered one gives nothing", async () => {
  assert.equal(await accessEmail(req(await sign({ email: "a@b.co" }, "other-aud")), env), null);
  assert.equal(await accessEmail(req(await sign({ email: "a@b.co" }, AUD, "https://evil.cloudflareaccess.com")), env), null);
  const t = await sign({ email: "a@b.co" });
  assert.equal(await accessEmail(req(t.slice(0, -4) + "AAAA"), env), null);
  assert.equal(await hasAccess(req(t.slice(0, -4) + "AAAA"), env), false);
});

test("no token, or an identity without an email, never yields an email", async () => {
  assert.equal(await accessEmail(req(), env), null);
  const svc = await sign({ common_name: "service-token-id" });
  assert.equal(await hasAccess(req(svc), env), true, "still allowed in");
  assert.equal(await accessEmail(req(svc), env), null, "but no owner can be derived from it");
  assert.equal(await accessEmail(req(await sign({ email: 42 })), env), null);
});

test("Access must be configured", () => {
  assert.equal(accessConfigured(env), true);
  assert.equal(accessConfigured({ CF_ACCESS_TEAM_DOMAIN: TEAM } as any), false);
});

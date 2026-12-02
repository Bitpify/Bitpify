// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { describe, it } from "node:test";
import { b64url, isSealed, loadIndexer, loadOpener, loadSealer, open, rowAad, seal } from "../src/core/seal.ts";

async function keys() {
  const pair = (await webcrypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as { publicKey: webcrypto.CryptoKey; privateKey: webcrypto.CryptoKey };
  const pub = b64url(new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey)));
  const jwk = await webcrypto.subtle.exportKey("jwk", pair.privateKey);
  return { pub, priv: JSON.stringify({ kty: "OKP", crv: "X25519", x: jwk.x, d: jwk.d }) };
}

describe("seal", () => {
  it("round-trips a record and hides it", async () => {
    const k = await keys();
    const s = (await loadSealer(k.pub))!;
    const o = (await loadOpener(k.priv))!;
    assert.equal(s.kid, o.kid);
    const data = { name: "Ivan Petrenko", email: "ivan@example.com", address: "Pickup point №12", phone: "+380501112233" };
    const blob = await seal(s, data, rowAad("orders", "EXM-20261121-0a0b0c0d"));
    assert.ok(isSealed(blob));
    assert.ok(!blob.includes("Ivan") && !blob.includes("example.com"));
    assert.deepEqual(await open(o, blob, rowAad("orders", "EXM-20261121-0a0b0c0d")), data);
  });

  it("pads to 256-byte blocks so a short and a longer address look the same", async () => {
    const s = (await loadSealer((await keys()).pub))!;
    const a = await seal(s, { a: "x" }, "t");
    const b = await seal(s, { a: "x".repeat(150) }, "t");
    assert.equal(a.length, b.length);
  });

  it("refuses a blob moved to another row", async () => {
    const k = await keys();
    const blob = await seal((await loadSealer(k.pub))!, { a: 1 }, rowAad("orders", "A"));
    await assert.rejects(open((await loadOpener(k.priv))!, blob, rowAad("orders", "B")));
  });

  it("refuses a blob sealed to another key", async () => {
    const blob = await seal((await loadSealer((await keys()).pub))!, { a: 1 }, "t");
    await assert.rejects(open((await loadOpener((await keys()).priv))!, blob, "t"), /uses key/);
  });

  it("seals the same value differently each time", async () => {
    const s = (await loadSealer((await keys()).pub))!;
    assert.notEqual(await seal(s, { a: 1 }, "t"), await seal(s, { a: 1 }, "t"));
  });

  it("indexes emails case- and space-insensitively, and per key", async () => {
    const ix = (await loadIndexer("k".repeat(43)))!;
    assert.equal(await ix(" Ivan@Example.com "), await ix("ivan@example.com"));
    assert.match(await ix("ivan@example.com"), /^[0-9a-f]{64}$/);
    const other = (await loadIndexer("j".repeat(43)))!;
    assert.notEqual(await other("ivan@example.com"), await ix("ivan@example.com"));
  });

  it("loads nothing when keys are absent", async () => {
    assert.equal(await loadSealer(undefined), null);
    assert.equal(await loadOpener(""), null);
    assert.equal(await loadIndexer(undefined), null);
  });
});

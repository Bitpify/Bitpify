// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { explorerUrl, parseExplorerTemplate, parseTxids, txidList } from "../src/lib/txid.ts";

const TX = "ab".repeat(32);
const TX2 = "cd".repeat(32);

test("only on-chain payments give transaction ids", () => {
  const body = [
    { paymentMethodId: "BTC-CHAIN", payments: [{ id: `${TX}-0`, status: "Settled" }, { id: `${TX2}-1`, status: "Processing" }] },
    { paymentMethodId: "BTC-LN", payments: [{ id: "f".repeat(64), status: "Settled" }] },
  ];
  assert.deepEqual(parseTxids(body), [TX, TX2]);
  assert.deepEqual(parseTxids([{ paymentMethodId: "BTC-OnChain", payments: [{ id: TX.toUpperCase(), status: "Settled" }] }]), [TX]);
});

test("invalid, malformed and repeated payments are dropped; odd shapes give nothing", () => {
  assert.deepEqual(parseTxids([{ paymentMethodId: "BTC-CHAIN", payments: [{ id: `${TX}-0`, status: "Invalid" }, { id: "nope" }, { id: `${TX2}-0` }, { id: `${TX2}-1` }] }]), [TX2]);
  for (const v of [null, undefined, {}, "x", [null], [{}], [{ paymentMethodId: "BTC-CHAIN" }], [{ paymentMethodId: "BTC-CHAIN", payments: "x" }]]) assert.deepEqual(parseTxids(v), []);
});

test("stored ids read back; junk is ignored", () => {
  assert.deepEqual(txidList(`${TX},${TX2}`), [TX, TX2]);
  assert.deepEqual(txidList(`x, ${TX}`), [TX]);
  assert.deepEqual(txidList(""), []);
  assert.deepEqual(txidList(null), []);
});

test("the explorer link must be https and hold {txid}", () => {
  assert.equal(parseExplorerTemplate("https://explorer.example.com/tx/{txid}"), "https://explorer.example.com/tx/{txid}");
  assert.equal(parseExplorerTemplate("  https://explorer.example.com/?q={txid} "), "https://explorer.example.com/?q={txid}");
  for (const bad of ["", "http://explorer.example.com/tx/{txid}", "https://explorer.example.com/tx/", "javascript:alert({txid})", "not a url {txid}", "https://x.example/" + "a".repeat(300) + "{txid}", 5, null]) assert.equal(parseExplorerTemplate(bad), "");
});

test("a link is built only from a valid template and id", () => {
  assert.equal(explorerUrl("https://explorer.example.com/tx/{txid}", TX), `https://explorer.example.com/tx/${TX}`);
  assert.equal(explorerUrl("", TX), "");
  assert.equal(explorerUrl("https://explorer.example.com/tx/{txid}", "short"), "");
  assert.equal(explorerUrl("http://explorer.example.com/{txid}", TX), "");
});

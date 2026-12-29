// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

// Runs the example on your computer: node examples/app/server.mjs, then add http://127.0.0.1:9922/bitpify-app.json in a local shop (npm run demo).
import http from 'node:http';
import { createApp } from './app.mjs';

export function serve(port = 9922, options = {}) {
  const base = `http://127.0.0.1:${port}`, handle = createApp({ base, ...options });
  return new Promise((ready) => {
    const server = http.createServer(async (req, res) => {
      const body = await new Promise((r) => { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => r(Buffer.concat(parts))); });
      const out = await handle(new Request(base + req.url, { method: req.method, headers: req.headers, body: body.length ? body : undefined })).catch(() => new Response('error', { status: 500 }));
      res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer()));
    }).listen(port, '127.0.0.1', () => ready(server));
  });
}
// A shop on this computer says that its address is its public one; talk to it where it runs instead.
if (process.argv[1] === new URL(import.meta.url).pathname) {
  await serve(9922, { fetchImpl: (url, init) => fetch(process.env.SHOP ? url.replace(/^https?:\/\/[^/]+/, process.env.SHOP) : url, init) });
  console.log('http://127.0.0.1:9922/bitpify-app.json');
}

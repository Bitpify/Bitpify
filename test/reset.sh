#!/usr/bin/env bash
# Fresh local D1, mock BTCPay + tracking API on :9911, wrangler dev on :8787.
# Run from the repo root (npm test does).
set -e
export NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1
[ -f .dev.vars ] || cp .dev.vars.example .dev.vars
# Older .dev.vars copies predate the DEV opt-in. Append the name only; never print the file.
grep -q '^DEV=' .dev.vars || echo 'DEV=1' >> .dev.vars
# Same for the owner claim link secret, added later than the first .dev.vars.example. A published test value, never a real secret.
grep -q '^ADMIN_CLAIM_SECRET=' .dev.vars || echo 'ADMIN_CLAIM_SECRET=claim_secret_0123456789abcdef0123456789abcdef' >> .dev.vars
pkill -f "wrangler dev -c wrangler.test.toml" || true; pkill -f test/mock-btcpay.mjs || true; sleep 1
rm -rf .wrangler/state
npx wrangler d1 migrations apply bitpify-test --local -c wrangler.test.toml >/dev/null 2>&1
# BIND_IP=0.0.0.0 lets wrangler answer on the docker gateway too, so the
# BTCPay container can deliver webhooks to host.docker.internal (REGTEST runs).
nohup node test/mock-btcpay.mjs > /tmp/mock.log 2>&1 &
nohup npx wrangler dev -c wrangler.test.toml --local --port 8787 --ip ${BIND_IP:-127.0.0.1} --test-scheduled > /tmp/wrangler.log 2>&1 &
for i in $(seq 1 90); do curl -s -o /dev/null http://127.0.0.1:8787/account/login && break; sleep 1; done
if ! curl -s -o /dev/null http://127.0.0.1:8787/account/login; then
  echo "wrangler dev did not start in 90 s:" >&2; tail -n 50 /tmp/wrangler.log >&2; exit 1
fi
echo ready

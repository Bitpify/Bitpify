# End-to-end against a real BTCPay Server (regtest)

`npm test` checks Bitpify against a **mock** BTCPay. This directory stands up the
real thing — Bitcoin Core, NBXplorer and BTCPay Server in regtest — and the same
suite runs against it with `REGTEST=1`: the checkout → invoice → webhook-settle →
confirmations path runs against the actual API, with BTCPay itself signing and
delivering every webhook. It is the roadmap item *"End-to-end run against a
real BTCPay Server (regtest), not only the mock"*.

## Run it locally

Docker with Linux containers (Docker Desktop, or any Linux host):

```bash
npm run regtest                     # docker compose up -d + headless onboarding
# … or by hand:
# docker compose -f test/regtest/docker-compose.yml up -d
# node test/regtest/setup.mjs       # first BTCPay boot takes a minute or two
```

`setup.mjs` registers the first user (a fresh server makes that user the
administrator — BTCPay's Greenfield API accepts the admin's email and password
over HTTP Basic auth for an account's first five minutes, which is exactly
long enough to bootstrap), creates a store priced in EUR, generates an on-chain
wallet, mines 101 blocks so the wallet is funded, creates an API key
(`cancreateinvoice`, `canviewinvoices`, `canmanageinvoicestatus`, plus
`canmodifywebhooks` for the suite's missed-delivery step) and registers a store
webhook at the Worker's `/api/cms/btcpay/webhook` with a shared secret. It
writes the values to `.dev.vars.regtest`.

Then point `.dev.vars` at the regtest server (drop the mock `BTCPAY_*` lines
first; dotenv keeps the first occurrence), keep `DEV=1`, and run the suite with
wrangler bound to every interface — the BTCPay container reaches it through the
`host.docker.internal` alias its image writes itself:

```bash
cp .dev.vars.example .dev.vars
sed -i '/^BTCPAY_URL=/d;/^BTCPAY_STORE_ID=/d;/^BTCPAY_API_KEY=/d;/^BTCPAY_WEBHOOK_SECRET=/d' .dev.vars
grep -E '^(BTCPAY_|WEBHOOK_ID)' .dev.vars.regtest >> .dev.vars
BIND_IP=0.0.0.0 ./test/reset.sh && REGTEST=1 node test/run.mjs
```

Or press **Run workflow** on the `Regtest e2e` workflow (`.github/workflows/
regtest-e2e.yml`): a GitHub ubuntu runner has Docker, and does all of the above,
including the `.dev.vars` dance, in one dispatch.

## What runs for real, what stays on the mock

With `REGTEST=1` the suite's settle steps stop poking the mock and drive the
chain instead: a buyer wallet (`bitcoin-cli` over the published RPC port :43782)
pays the invoice, and mining the speed policy's confirmations settles it.
Everything downstream is real — the webhook arrives signed by BTCPay, the
Worker re-checks the invoice through the Greenfield API, and the order moves
exactly as in production:

- invoice **creation** and the buyer flow (checkout link, redirect, metadata —
  the checkout options are echoed back and asserted),
- **Processing** at 0 confirmations and **Settled** at the policy's
  confirmations, driven by real mempool payments and mined blocks,
- an invoice on the same store that the shop did **not** issue, paid and
  settled for real — flagged, never counted,
- **missed webhooks**: the store webhook is paused, the invoice settles with
  no delivery, and the cron re-check still marks the order paid,
- **voiding and late payment**: the void is the staff "mark invalid" move in
  BTCPay, the late payment is paid on-chain on the voided invoice, and a staff
  member marks it settled by hand — the same merchant flow the mock's
  `PaidLate` poke stands in for.

Only the steps that simulate what a real server would never do stay on the
mock, and run in the default `npm test` (which CI runs on every push): a
**forged delivery** (bad signature; a status the invoice does not have), the
**six concurrent Settled webhooks** idempotency race, and rewriting an issued
invoice's **amount** after creation. Expiry is wall-clock on a real server
(Greenfield can only mark invoices Invalid or Settled), so the regtest run
uses the staff void for the unpayable-invoice paths; the Expired paths
themselves are covered by the mock run and the unit tests.

The stack is disposable — `docker compose -f test/regtest/docker-compose.yml
down -v` removes it. Re-running `setup.mjs` needs a fresh stack: BTCPay closes
unauthenticated registration after the first admin, and Basic auth only works
during an account's first five minutes.

# ModelScan Meter

**One Worker. Zero databases on the monitored account. Read-only access.**

Measure Cloudflare AI Gateway traffic, errors, latency and cost without
proxying a single request. Meter runs once a minute in your Cloudflare
account and sends signed summaries to a receiver you choose.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/modelscan/meter)

**Bring a receiver.** The button deploys the scheduled collector. Configure
its runtime secrets after deployment. No data leaves your account until you
finish setup. You can use [the standalone receiver](examples/README.md)
or an existing v2 endpoint.

[Quick start](#quick-start) · [Data inventory](#data-inventory) · [Protocol](#receiver-contract) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## How it works

```mermaid
flowchart LR
    subgraph CF["Your Cloudflare account"]
        G["AI Gateway"]
        B["Account billing"]
        M["Meter Worker"]
        T["Cron · every minute"] --> M
        G -->|Log metadata| M
        B -.->|Opt-in only| M
    end
    M -->|Signed HTTPS POST| R["Your v2 receiver"]
    R --> S["Storage and reports"]
```

Meter has no public HTTP handler or remote command channel. Your application
continues calling AI Gateway directly. Only the receiver stores reports.

## Quick start

1. Register your source ID and gateway IDs with a receiver. Generate a unique
   signing key per source, for example with `openssl rand -hex 32`. Keep it
   private and give both ends the exact same string.
2. Create a Cloudflare API token limited to **AI Gateway Metadata Read**
   for the monitored account. Treat it as account-wide. Meter applies the
   narrower gateway allowlist inside the Worker.
3. Use the button above. Keep the generated build and deploy commands.
   The [Cloudflare setup page](https://developers.cloudflare.com/workers/platform/deploy-buttons/#repositories-that-use-cf)
   skips binding prompts for projects using `cf`.
4. Open the deployed Worker's **Settings > Variables and Secrets**.
   Set the six required values below as runtime secrets. Add `SOURCE_ID`
   last and deploy your settings. The [binding checklist](examples/bindings.env.example)
   contains placeholders. Keep actual values out of Git and build logs.
5. Check that the receiver accepts POSTs with HTTP 204. After the first cron
   fires, expect four completed minutes per gateway, ending two minutes
   behind schedule. Historical windows may also arrive. See
   [scheduling](#scheduling-and-gaps) for the exact timing.

| Runtime binding | Example or source |
| --- | --- |
| ACCOUNT_ID | ID of the Cloudflare account that owns the gateways |
| METADATA_TOKEN | The read-only Cloudflare token. Only Meter needs it |
| SIGNING_KEY | Shared random key, raw UTF-8 with no trailing newline |
| GATEWAYS | `example-a,example-b` |
| ENDPOINT | `https://receiver.invalid/api/ingest/v2` with your own HTTPS host |
| SOURCE_ID | Stable ID such as `example-source` |
| BILLING_ENABLED | Optional. Omit to keep billing off. Set to `true` only with account-owner approval and a billing-capable receiver |

### Try it offline

Use Node.js 24. The tests and demo need no credentials or npm dependencies.

```sh
git clone https://github.com/modelscan/meter.git
cd meter
npm run check
```

The demo prints a synthetic v2 payload. To build the Worker locally, use
Node.js 24.22 or a later 24.x release with the pinned CLI dependencies.

```sh
npm ci
npx cf build
npx cf deploy --prebuilt --dry-run
```

For manual deployment, review [the template](cloudflare.config.ts), select
your intended account, and run `npx cf deploy --prebuilt`. Configure runtime
secrets as above. The template disables public routes and preview URLs.
With no source ID, the Worker stays idle.

## Data inventory

| Scope | Delivered to the configured receiver |
| --- | --- |
| Identity and timing | Source, gateway, provider, model, UTC minute, revision, log API call count |
| Traffic and costs | Request and failure counts, input and output tokens, known cost, unpriced count |
| Errors | Failed requests by HTTP status, unknown count, explicit insufficient-balance count |
| Latency | Successful duration count, sum in milliseconds and 23 histogram buckets |
| Billing, off by default | Account balance, recharge threshold and amount, failure flag, invoice IDs, timestamps, origins, paid amounts, status and completeness |

Log IDs stay in memory for pagination. Meter excludes prompts, responses,
custom metadata, raw error messages, credentials and invoice URLs.
Gateway names, model names and financial data can be sensitive.
Enabling billing shares data for the whole account, including gateways
outside your usage allowlist. Meter never modifies recharge settings.

## Troubleshooting and removal

- **Idle** means the Worker has no source ID. Check runtime secrets and the
  cron trigger. A metadata HTTP 403 usually warrants checking account scope.
- **HTTP 401** from the receiver warrants checking the shared key, timestamp
  and raw body. **HTTP 403** warrants checking the source and gateway allowlist.
  Redirects are rejected. Use the final HTTPS endpoint.
- **Missing minutes** indicate unknown coverage. An empty metrics array
  explicitly represents zero traffic. Alert on gaps at the receiver.
- To uninstall, disconnect automatic builds, remove the scheduled trigger
  and delete the Worker. Revoke its dedicated Cloudflare token and retire its
  receiver key. Apply the receiver's retention policy to stored reports.

## Scheduling and gaps

All times are UTC. The cutoff is the scheduled minute rounded down minus
two minutes. Every tick reads four complete minutes ending at that cutoff.
In each quarter hour of cutoff time, Meter also performs the following work.

| Minute within quarter | Extra read |
| --- | --- |
| 0 through 7 | One preceding 15-minute block per tick, newest first, spanning two hours. The first block omits minutes in the live read. |
| 8 | A 15-minute block starting six hours before the quarter |
| 9 | A 15-minute block starting 23 hours 45 minutes before the quarter |
| 10 through 14 | Live read only |

This spreads catch-up work across ticks. At low traffic this uses 25 log
GETs per gateway per quarter hour. More pages, retries or split intervals
increase the cost. Each read counts its own log GETs. Failed transfers cannot
report their cost. Monitor provider-side usage for an independent total.

Meter has no durable retry queue. Scheduled replays depend on upstream
retention, cron execution and receiver availability. For a remaining gap,
an operator can invoke the exported `replay(env, start, end)` locally with
UTC millisecond boundaries, in slices of up to 15 completed minutes within
seven days. Check upstream retention before replaying. No network endpoint
can request a replay.

## Receiver contract

Send JSON via POST with `X-Agent-Timestamp` (Unix seconds) and
`X-Agent-Signature` (lowercase hex HMAC-SHA256 over the timestamp, a literal
period and the exact JSON bytes). The receiver should check signature,
timestamp freshness, version, route, source and allowlist. Only HTTP 204
acknowledges a batch. Redirects are rejected.

### Usage

`/api/ingest/v2` takes version 2, source_id, gateway, revision (collection
time in milliseconds), api_calls and windows. A batch contains at most 15
whole minutes and 256 KiB. Split batches share a revision and report the
GET count once, in the first batch. Count reads by source, gateway and
revision. Replace the full minute only for a newer revision of the same
source, gateway and start. Never add overlapping snapshots.

Each window has a millisecond start and metrics grouped by provider and
model. See [the demo](examples/offline.mjs) for the exact JSON shape.

- requests, failures, input_tokens, output_tokens, cost_nano_usd and
  unpriced_requests are independent counters. A missing price contributes
  no known cost.
- error_status counts only failures according to the upstream success flag,
  grouped by three-digit HTTP status or unknown. insufficient_balance is
  the subset of 402 failures explicitly attributed to insufficient balance.
- duration_count and duration_sum_ms cover successful requests with a
  valid duration rounded to integer milliseconds. Merge by summing counts
  and sums before calculating the mean.
- duration_histogram has 23 non-cumulative buckets. The first 22 use the
  inclusive upper bounds in [summarize.mjs](src/core/summarize.mjs).
  The last holds durations over 900000 ms. Sum corresponding buckets before
  estimating percentiles. Display overflow as an open interval and zero
  samples as unavailable.

### Optional account billing

Enabling billing shares **account-wide** financial information regardless
of the gateway filter. Every even UTC minute a separate task reads balance,
top-up settings and invoice history. It sends version 2, source_id, checked
(Unix milliseconds), balance_nano_usd, threshold_cents, amount_cents,
failed, truncated and invoices to `/api/ingest/billing/v2` on the same
origin. The two settings can be null. The failed flag describes auto top-up.
Each USD invoice includes id, issued (Unix milliseconds), origin, paid_cents
and status. Deduplicate by source and invoice ID.

History reads stop on incomplete pagination or after ten pages. A partial
history or failed invoice read marks truncated and preserves the balance.
Each report holds at most 100 invoices. Retain prior invoices on partial
updates. Balance failures do not block usage. Monitor the two routes
separately. Meter never changes billing settings.

## Upgrading from Agent v1

Keep v1 pinned while deploying v2 to an isolated receiver dataset. Compare
at least 48 hours of settled minutes, missing minutes, costs, invoice IDs
and read volume. Merge only one source of truth into financial reports.
Keep v1 available for rollback until the migration is verified.

## License

[Apache License 2.0](LICENSE)

# ModelScan Meter

A stateless, scheduled Cloudflare Worker for Cloudflare AI Gateway. It sends
signed, per-minute usage summaries to your HTTPS receiver. One Worker, one
cron trigger, no local database, KV, queue, HTTP handler or remote control.
Billing is optional and disabled by default.

## Try it offline

Use Node.js 24. No credentials or package installation are needed.

```sh
git clone https://github.com/modelscan/meter.git
cd meter
npm run check
```

This runs the tests and prints a synthetic v2 usage payload. Run
`npm run demo` for just the payload.

## Deploy

1. Pair a unique source ID, gateway allowlist and random signing key with
   a receiver that supports the v2 contract below.
2. Use [src/worker.mjs](src/worker.mjs) as the Worker module entrypoint.
   Configure the following bindings privately. Set a single cron schedule
   of `* * * * *` and disable public routes and preview URLs.
3. Check receipt of completed minutes and monitor execution failures.
   An empty minute explicitly reports zero traffic. A missing minute has
   unknown traffic.

| Binding | Purpose |
| --- | --- |
| ACCOUNT_ID | Cloudflare account to read |
| METADATA_TOKEN | Secret. AI Gateway Metadata Read restricted to this account |
| SIGNING_KEY | Secret. Random shared string used as raw UTF-8 |
| SOURCE_ID | Stable ID registered with your receiver |
| GATEWAYS | Comma-separated gateway allowlist |
| ENDPOINT | Full usage URL such as https://receiver.invalid/api/ingest/v2 |
| BILLING_ENABLED | Optional. Only the boolean true or the string `true` enables billing |

The gateway allowlist is enforced locally. Treat the token as account-wide.
For stronger segregation, deploy in an account dedicated to these gateways.
A receiver can see source, gateway, provider and model names. Log IDs stay
in memory for pagination. Prompts, responses, raw rejection messages, custom
metadata and provider secrets are excluded.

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

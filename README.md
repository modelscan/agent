# ModelScan Agent

ModelScan Agent runs as a scheduled Cloudflare Worker. It reads Cloudflare AI
Gateway log metadata for selected gateways and sends signed, per-minute
aggregates to an operator-configured HTTPS receiver. The Worker has no HTTP
handler, remote configuration or billing integration.

## Run locally

Use Node.js 24. The example and tests have no external dependencies.

```sh
git clone https://github.com/modelscan/agent.git
cd agent
npm run check
```

The check runs the tests and prints a synthetic v1 payload. Run `npm run demo`
to preview the payload alone. Both commands run offline with no credentials.

## Configure the Worker

1. Set the module entrypoint to [src/worker.mjs](src/worker.mjs).
2. Apply [schema.sql](schema.sql) to a dedicated D1 database and bind it as `DB`.
3. Register a unique source and signing key with your receiver. Configure the
   following bindings in your own deployment. Keep secrets out of source control.
4. Set the cron trigger to `* * * * *` (once per minute).

Before upgrading an existing deployment, reapply [schema.sql](schema.sql)
to its D1 database to add `agent_recheck` and `agent_final_scan`. The schema preserves existing
checkpoints. The Worker never creates or alters tables at runtime.

| Binding | Type | Purpose |
| --- | --- | --- |
| `ACCOUNT_ID` | Variable | Account containing the gateways |
| `METADATA_TOKEN` | Secret | Account-scoped token with AI Gateway Metadata Read |
| `SIGNING_KEY` | Secret | Random shared string, used as raw UTF-8 without trimming or base64 decoding |
| `SOURCE_ID` | Variable | Stable receiver-issued source identifier, unique per account |
| `GATEWAYS` | Variable | Comma-separated gateway IDs, explicit allowlist |
| `ENDPOINT` | Variable | Full URL such as `https://receiver.invalid/api/ingest/v1` |

Keep the account, receiver and source ID paired. Use a fresh source ID when
switching accounts. The allowlist controls collection within the Agent. Treat the
Cloudflare credential as account-wide. The receiver sees source and gateway IDs,
provider and model names, minute timestamps and counters. Log IDs are used
locally for pagination. Request and response content, custom metadata and
credentials are excluded from the report.

## Ingest v1

Each POST uses `Content-Type: application/json` and carries one gateway.
The sample below includes one failed call with no price and a minute with
zero traffic.

```json
{
  "version": 1,
  "source_id": "sample",
  "gateway": "demo",
  "revision": 1767225840000,
  "windows": [
    {
      "start": 1767225600000,
      "metrics": [{
        "provider": "example",
        "model": "demo",
        "requests": 3,
        "failures": 1,
        "input_tokens": 30,
        "output_tokens": 10,
        "cost_nano_usd": 2000000,
        "unpriced_requests": 1
      }]
    },
    {"start": 1767225660000, "metrics": []}
  ]
}
```

`X-Agent-Timestamp` is the decimal Unix time in seconds at send time.
`X-Agent-Signature` is the lowercase hex HMAC-SHA256 of the timestamp,
a literal period, and the exact UTF-8 JSON request body, in that order.
Verify against the raw body before reserializing. Bind the key to the claimed
source and enforce a timestamp freshness policy. The receiver should only
return HTTP 204 after committing the batch. Redirects are disabled.

## Window semantics

- Each window covers `[start, start + 60000)` in UTC milliseconds.
  `revision` is the collection time in Unix milliseconds. Replace the entire
  window keyed by source, gateway and start only when the revision increases.
  Acknowledge previously committed duplicates with 204. Never sum revisions.
- The Agent leaves two minutes for log ingestion, initially scans five complete
  minutes, then overlaps three minutes. Each regular scan processes up to 15 minutes per
  gateway. Batches split at minute boundaries to stay within 256 KiB.
  A single oversized minute fails the run for that gateway.
- Costs are rounded to integer nanodollars per request before aggregation.
  Unpriced requests count toward traffic but contribute no cost. An empty
  metrics array represents a successful scan with no records. Treat missing
  windows as unknown.
- D1 stores the initial start and the end of the last confirmed batch per
  source and gateway. Failures retry on the next tick by reading the source
  again and signing a new request. Monitor Worker failures and stalled checkpoints.

## Late arrivals

An additional final scan covers [B - 70 minutes, B - 60 minutes) to catch
logs finalized around 50 minutes after creation. It uses its own persistent
checkpoint and starts with the most recent eligible interval on upgrade.

After regular sync succeeds, each gateway rechecks previously confirmed
minutes for late logs. Round the two-minute delayed cutoff down to the nearest
ten-minute boundary B. In steady state, the Agent revisits
`[B - 30 minutes, B - 20 minutes)` once per ten-minute interval. For example,
at 12:02 UTC it rescans 11:30 through 11:39 UTC.

The first recheck starts at `agent_progress.initial_start`. Backlogs advance
by at most one aligned ten-minute interval per tick, clipped to
`confirmed_until`. Empty ranges are skipped. Rechecks send full replacement
windows including zero-traffic minutes, with the current run's revision.
Only a 204 advances `agent_recheck.rechecked_until` for that source and gateway.
Older acknowledgements cannot rewind it. A failed recheck leaves regular
progress intact. Logs arriving after the recheck or outside upstream
retention can still be missed.

## Local diagnostics

A private scheduler wrapper can supply an optional function
`env.onFailure(gateway, code)` when calling `worker.scheduled(event, env)`.
The Worker awaits it once per failed gateway. Use the gateway only as a
local lookup key. Keep the callback fast and avoid logging identifiers.
Callback failures do not change the aggregate failure count. Without the
hook the scheduler still reports only the number of failed gateways.

| Code | Stage |
| --- | --- |
| `PROGRESS_READ`, `PROGRESS_INIT`, `PROGRESS_WRITE` | Checkpoint lookup, initialization or acknowledgement |
| `RECHECK_READ`, `RECHECK_WRITE` | Late-arrival checkpoint lookup or acknowledgement |
| `LOG_NETWORK`, `INGEST_NETWORK` | Fetch failed before a response, including timeouts and refused redirects |
| `LOG_HTTP_403`, `INGEST_HTTP_401` | Examples of unsuccessful responses. The suffix is the HTTP status, omitted if invalid |
| `LOG_VALIDATION`, `METRICS_VALIDATION`, `BATCH_VALIDATION` | Log decoding or pagination, aggregation, or payload construction |
| `SIGNING` | Request signing |

Preflight configuration failures happen before per-gateway processing.
Diagnostics never enter the signed payload.

## License

[Apache License 2.0](LICENSE)

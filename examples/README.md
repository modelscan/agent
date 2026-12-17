# Run a standalone usage receiver

[receiver.mjs](receiver.mjs) accepts usage v2 from one source, verifies
the signature and gateway allowlist, then stores the newest revision of
each minute in SQLite. It works without Pulse or Cloudflare credentials.
Billing is unsupported. Leave BILLING_ENABLED unset.

## Local smoke test

In the repository root with Node.js 24, use a disposable local key.
Run the following in a single shell. Start the server in the background
and stop it after the test.

```sh
export SOURCE_ID=example-source
export GATEWAYS=example-a
export SIGNING_KEY="$(openssl rand -hex 32)"
node examples/receiver.mjs &
receiver_pid=$!
```

After the server prints its listening address, submit a signed synthetic
minute from the same shell.

```sh
node examples/send-local.mjs
node --input-type=module -e 'import {DatabaseSync} from "node:sqlite"; console.table(new DatabaseSync("meter.sqlite",{readOnly:true}).prepare("SELECT source,gateway,start,revision FROM minutes LIMIT 5").all())'
kill "$receiver_pid"
unset SOURCE_ID GATEWAYS SIGNING_KEY
```

Expect HTTP 204 and a row for example-a. The database stays in the working
directory and is ignored by Git. Use a fresh directory for real traffic.

## Connect a Worker

1. Run the receiver under a dedicated OS account in a private directory.
   Supply SOURCE_ID, GATEWAYS and a new SIGNING_KEY through a secret manager.
   Never give this service the Cloudflare token.
2. Forward HTTPS POSTs for `/api/ingest/v2` to `127.0.0.1:8789`. Preserve
   the raw body and both X-Agent headers. Set a 256 KiB request limit, timeouts
   and rate limits at the proxy. Keep the local listener private.
3. Configure Meter with that public HTTPS URL and the matching three values.
   The local smoke test uses HTTP only on loopback.
4. Check for new minutes and track missing intervals. Protect backups, plan
   key rotation and define retention before accepting production data.

The example stores only usage windows. It has no dashboard, automatic
retention, user management, or billing endpoint. It ignores api_calls
after validation. Acknowledgements follow the SQLite commit.

# ModelScan Agent

ModelScan Agent is a self-hosted collector for AI gateway metrics. The first
planned integration uses a scheduled Cloudflare Worker to read metrics from
Cloudflare AI Gateway.

**Development status**

This repository currently contains an offline example. It counts requests and
failures from synthetic records. It makes no network requests, reads no
credentials, and sends no reports.

## Run locally

Use Node.js 24. The example and tests have no external dependencies.

```sh
git clone https://github.com/modelscan/agent.git
cd agent
npm run check
```

The check runs the tests and prints the following example summary.

```json
{"requests":3,"failures":1}
```

## Development

- [Source adapter](src/sources/cloudflare.mjs) extracts the success flag from each sample.
- [Aggregation](src/core/summarize.mjs) counts requests and failures independently of the hosting platform.
- [Offline example](examples/offline.mjs) connects the two. Run it with `npm run demo`.
- [Tests](test/offline.test.mjs) check the fields passed through the adapter and the handling of invalid inputs.

## Planned scope

The first live adapter will read metrics for explicitly selected gateways in
the operator's account. The design keeps provider credentials local and sends
aggregates by default. Request bodies, responses and credentials stay out of
reports. Per-request data and billing information require separate opt-in.

Scheduled collection, authenticated delivery and retries are still to come.
Keep examples and test fixtures synthetic.

## License

[Apache License 2.0](LICENSE)

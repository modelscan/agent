# Meter v0.1.0

First public Meter release under Apache-2.0. The release version is 0.1.0.
The signed ingestion protocol is v2.

- Deploy one scheduled Cloudflare Worker without a database or public route.
- Collect gateway and model usage, costs, status codes and latency histograms.
- Revisit historical minutes for late records and short outages.
- Optionally send account billing snapshots to a separate receiver route.
- Run an independent Node.js usage receiver and signed loopback demo.

## Upgrade notes

Agent v1 requires a different receiver contract. Deploy Meter alongside v1
and compare isolated datasets before moving reporting or billing traffic.
Keep one authoritative source for settlement. The standalone example
supports usage only. The Cloudflare button requires runtime setup after
deployment. See the [setup guide](https://github.com/modelscan/meter#quick-start).

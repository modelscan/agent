import { batches, send } from "../src/delivery.mjs";
import { minute, summarize } from "../src/core/summarize.mjs";
import { cloudflareEvent } from "../src/sources/cloudflare.mjs";

const { SOURCE_ID, GATEWAYS, SIGNING_KEY } = process.env;
if (!SOURCE_ID || !GATEWAYS || !SIGNING_KEY)
  throw Error("Set SOURCE_ID, GATEWAYS and SIGNING_KEY");
const revision = Date.now();
const start = Math.floor(revision / minute) * minute - 3 * minute;
const record = cloudflareEvent({
  created_at: new Date(start).toISOString(),
  provider: "example",
  model: "demo",
  success: true,
  duration: 625,
  cost: 0.001,
});
const windows = summarize([record], start, start + minute);
const [part] = batches(SOURCE_ID, GATEWAYS.split(",")[0].trim(), revision, windows);
await send({ SIGNING_KEY, ENDPOINT: "http://127.0.0.1:8789/api/ingest/v2" }, part.body);
console.log("HTTP 204. Synthetic minute accepted.");

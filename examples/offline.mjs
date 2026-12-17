import { minute, summarize } from "../src/core/summarize.mjs";
import { cloudflareEvent } from "../src/sources/cloudflare.mjs";
import { batches } from "../src/delivery.mjs";

const start = Date.UTC(2026, 0, 1);
const sample = [true, false, true].map((success) =>
  cloudflareEvent({
    created_at: new Date(start).toISOString(),
    provider: "example",
    model: "demo",
    success,
    status_code: success ? 200 : 429,
    duration: 625,
    tokens_in: 10,
    tokens_out: success ? 5 : 0,
    cost: success ? 0.001 : null,
  }),
);
const windows = summarize(sample, start, start + 2 * minute);
console.log(batches("sample", "demo", start + 4 * minute, windows)[0].body);

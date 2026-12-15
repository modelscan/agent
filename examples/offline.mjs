import { summarize } from "../src/core/summarize.mjs";
import { cloudflareEvent } from "../src/sources/cloudflare.mjs";

const sample = [{ success: true }, { success: false }, { success: true }];
console.log(JSON.stringify(summarize(sample.map(cloudflareEvent))));

import { collect } from "./sources/cloudflare.mjs";
import { minute, summarize } from "./core/summarize.mjs";
import { batches, send } from "./delivery.mjs";
import { reportFailure } from "./diagnostics.mjs";

import { syncBilling } from "./billing.mjs";

function gatewaysFor(env) {
  for (const field of [
    "ACCOUNT_ID",
    "METADATA_TOKEN",
    "SIGNING_KEY",
    "SOURCE_ID",
    "GATEWAYS",
    "ENDPOINT",
  ]) {
    if (typeof env[field] !== "string" || !env[field].trim())
      throw Error("Missing " + field);
  }
  if (!URL.canParse(env.ENDPOINT)) throw Error("Invalid ENDPOINT");
  const url = new URL(env.ENDPOINT);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/api/ingest/v2"
  )
    throw Error("Invalid ENDPOINT");
  const ids = env.GATEWAYS.split(",").map((g) => g.trim());
  if (ids.some((g) => !/^[-_a-zA-Z0-9]+$/.test(g)))
    throw Error("Invalid GATEWAYS");
  return [...new Set(ids)];
}

// Aligned UTC slices. Distribute the previous two hours over each quarter hour.
// The additional passes catch extended outages with no local checkpoint.
export function ranges(tick) {
  const until = Math.floor(tick / minute) - 2;
  const slot = until % 15;
  const block = until - slot;
  const result = [[until - 4, until]];
  const offset =
    slot < 8 ? (slot + 1) * 15 : slot === 8 ? 360 : slot === 9 ? 1425 : null;
  if (offset !== null) {
    const start = block - offset;
    // Avoid duplicate minutes with the live read.
    result.push([start, Math.min(start + 15, until - 4)]);
  }
  return result.map(([start, end]) => [start * minute, end * minute]);
}

async function publish(env, gateway, revision, start, end) {
  const stats = { calls: 0 };
  let stage = "LOG_VALIDATION";
  try {
    const events = await collect(env, gateway, start, end, stats);
    stage = "METRICS_VALIDATION";
    const windows = summarize(events, start, end);
    stage = "BATCH_VALIDATION";
    for (const part of batches(
      env.SOURCE_ID,
      gateway,
      revision,
      windows,
      stats.calls,
    )) {
      stage = "SIGNING";
      await send(env, part.body);
    }
  } catch (error) {
    await reportFailure(env, gateway, stage, error);
    throw Error("Usage sync failed");
  }
}

// Local operator entry point only. No HTTP handler or remote commands.
export async function replay(env, start, end) {
  const ids = gatewaysFor(env);
  const revision = Date.now();
  if (
    ![start, end].every((n) => Number.isSafeInteger(n) && n % minute === 0) ||
    start >= end ||
    end - start > 15 * minute ||
    start < revision - 7 * 86400000 ||
    end > revision - 2 * minute
  )
    throw Error("Invalid replay range");
  for (const gateway of ids) await publish(env, gateway, revision, start, end);
}

export default {
  async scheduled(event, env) {
    const ids = gatewaysFor(env);
    const revision = Date.now();
    const tick = event.scheduledTime;
    if (!Number.isSafeInteger(tick) || tick > revision + minute)
      throw Error("Invalid tick");
    const jobs = ids.flatMap((gateway) =>
      ranges(Math.min(tick, revision)).map(([start, end], index) =>
        publish(env, gateway, revision - index, start, end),
      ),
    );
    if (
      (env.BILLING_ENABLED === true || env.BILLING_ENABLED === "true") &&
      Math.floor(tick / minute) % 2 === 0
    ) {
      jobs.push(
        syncBilling(env).catch(async (error) => {
          await reportFailure(env, null, "BILLING_INVALID", error);
          throw Error("Billing sync failed");
        }),
      );
    }
    const results = await Promise.allSettled(jobs);
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed) throw Error("Failed tasks: " + failed + "/" + jobs.length);
  },
};

import { collect } from "./sources/cloudflare.mjs";
import { minute, summarize } from "./core/summarize.mjs";
import { batches, send } from "./delivery.mjs";
import { reportFailure } from "./diagnostics.mjs";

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
  if (!env.DB?.prepare) throw Error("Missing DB");
  if (!URL.canParse(env.ENDPOINT)) throw Error("Invalid ENDPOINT");
  const url = new URL(env.ENDPOINT);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/api/ingest/v1"
  )
    throw Error("Invalid ENDPOINT");
  const ids = env.GATEWAYS.split(",").map((g) => g.trim());
  if (ids.some((g) => !/^[-_a-zA-Z0-9]+$/.test(g)))
    throw Error("Invalid GATEWAYS");
  return [...new Set(ids)];
}

async function sync(env, gateway, revision) {
  let stage = "PROGRESS_READ";
  try {
    const limit = Math.floor(revision / minute) * minute - 2 * minute;
    const query = (sql) => env.DB.prepare(sql).bind(env.SOURCE_ID, gateway);
    const lookup = () =>
      query(
        "SELECT initial_start,confirmed_until FROM agent_progress WHERE source_id=? AND gateway=?",
      ).first();
    let mark = await lookup();
    if (!mark) {
      stage = "PROGRESS_INIT";
      // Pin the first window even when the first send fails for multiple ticks.
      await env.DB.prepare(
        "INSERT OR IGNORE INTO agent_progress(source_id,gateway,initial_start) VALUES(?,?,?)",
      )
        .bind(env.SOURCE_ID, gateway, limit - 5 * minute)
        .run();
      mark = await lookup();
    }
    if (mark.confirmed_until >= limit) return;
    const start =
      mark.confirmed_until == null
        ? mark.initial_start
        : Math.max(mark.initial_start, mark.confirmed_until - 3 * minute);
    const end = Math.min(limit, start + 15 * minute);
    stage = "LOG_VALIDATION";
    const events = await collect(env, gateway, start, end);
    stage = "METRICS_VALIDATION";
    const windows = summarize(events, start, end);
    stage = "BATCH_VALIDATION";
    for (const part of batches(env.SOURCE_ID, gateway, revision, windows)) {
      stage = "SIGNING";
      await send(env, part.body);
      stage = "PROGRESS_WRITE";
      const until = part.last + minute;
      await env.DB.prepare(
        `UPDATE agent_progress SET confirmed_until=?
      WHERE source_id=? AND gateway=? AND (confirmed_until IS NULL OR confirmed_until<?)`,
      )
        .bind(until, env.SOURCE_ID, gateway, until)
        .run();
    }
  } catch (error) {
    if (typeof env.onFailure === "function") {
      await reportFailure(env, gateway, stage, error);
    }
    throw error;
  }
}

export default {
  async scheduled(event, env) {
    const gateways = gatewaysFor(env);
    const revision = Date.now();
    const results = await Promise.allSettled(
      gateways.map((g) => sync(env, g, revision)),
    );
    const failed = results.filter((x) => x.status === "rejected").length;
    // Never surface upstream error bodies, request metadata or URLs in logs.
    if (failed)
      throw Error("Failed gateway syncs: " + failed + "/" + gateways.length);
  },
};

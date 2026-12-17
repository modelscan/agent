import { checkedFetch } from "../diagnostics.mjs";

const pageSize = 50;

function tokenCount(value) {
  const count = Number(value ?? 0);
  if (!Number.isSafeInteger(count) || count < 0)
    throw Error("Invalid token count");
  return count;
}

function dimension(value) {
  if (!value) return "unknown";
  if (typeof value !== "string") throw Error("Invalid metric dimension");
  return value;
}

// The log ID stays in the pagination map. Never retain a raw record.
export function cloudflareEvent(record) {
  if (typeof record?.success !== "boolean") {
    throw new TypeError("Expected a boolean success flag");
  }
  const ts = Date.parse(record.created_at);
  if (!Number.isFinite(ts)) throw Error("Invalid log timestamp");
  const cost = record.cost;
  const nano =
    cost == null || cost === "" || !Number.isFinite(Number(cost))
      ? null
      : Math.round(Number(cost) * 1e9);
  if (nano !== null && (!Number.isSafeInteger(nano) || nano < 0)) {
    throw Error("Invalid cost");
  }
  const status = String(record.status_code);
  const raw = record.duration;
  const ms =
    typeof raw === "number" || (typeof raw === "string" && raw.trim())
      ? Math.round(Number(raw))
      : NaN;
  return {
    ts,
    provider: dimension(record.provider),
    model: dimension(record.model),
    success: record.success,
    status: /^[1-5]\d\d$/.test(status) ? status : "unknown",
    insufficient:
      status === "402" && record.rejection_reason === "insufficient_balance",
    duration: Number.isSafeInteger(ms) && Number(raw) >= 0 ? ms : null,
    input: tokenCount(record.tokens_in),
    output: tokenCount(record.tokens_out),
    nano,
  };
}

async function list(env, gateway, start, end, page) {
  const query = new URLSearchParams({
    page: String(page),
    per_page: String(pageSize),
    order_by: "created_at",
    order_by_direction: "desc",
    start_date: new Date(start).toISOString(),
    end_date: new Date(end).toISOString(),
  });
  const url =
    "https://api.cloudflare.com/client/v4/accounts/" +
    encodeURIComponent(env.ACCOUNT_ID) +
    "/ai-gateway/gateways/" +
    encodeURIComponent(gateway) +
    "/logs?" +
    query;
  const response = await checkedFetch(
    "LOG",
    url,
    {
      headers: {
        Authorization: "Bearer " + env.METADATA_TOKEN,
        Accept: "application/json",
        "User-Agent": "ModelScan-Meter/2.0",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    },
    200,
  );
  const data = await response.json();
  if (data?.success === false || !Array.isArray(data?.result)) {
    throw Error("Invalid log page");
  }
  return data.result;
}

export async function collect(env, gateway, start, end, stats = { calls: 0 }) {
  const rows = new Map();
  for (let page = 1; ; page++) {
    stats.calls++;
    const batch = await list(env, gateway, start, end, page);
    let duplicate = false;
    for (const record of batch) {
      if (!record?.id) throw Error("Missing log ID");
      const event = cloudflareEvent(record);
      if (event.ts < start || event.ts >= end) continue;
      if (rows.has(record.id)) duplicate = true;
      rows.set(record.id, event);
    }
    if (duplicate || page >= 20) {
      if (end - start <= 1000) throw Error("Unstable pagination");
      const mid = Math.floor((start + end) / 2);
      const left = await collect(env, gateway, start, mid, stats);
      const right = await collect(env, gateway, mid, end, stats);
      return left.concat(right);
    }
    if (batch.length < pageSize) return Array.from(rows.values());
  }
}

import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const label = (s) => typeof s === "string" && s.length > 0 && s.length <= 256;
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const sum = (list) => list.reduce((a, b) => a + b, 0);
const exact = (o, names) =>
  o &&
  typeof o === "object" &&
  !Array.isArray(o) &&
  Object.keys(o).length === names.length &&
  names.every((k) => Object.hasOwn(o, k));

function validMetric(m) {
  const counters = [
    "requests",
    "failures",
    "input_tokens",
    "output_tokens",
    "cost_nano_usd",
    "unpriced_requests",
    "insufficient_balance",
    "duration_count",
    "duration_sum_ms",
  ];
  if (
    !exact(m, [
      "provider",
      "model",
      "duration_histogram",
      "error_status",
      ...counters,
    ]) ||
    !label(m.provider) ||
    !label(m.model) ||
    !counters.every((k) => count(m[k])) ||
    !m.requests ||
    m.failures > m.requests ||
    m.unpriced_requests > m.requests
  )
    return false;
  const h = m.duration_histogram,
    e = m.error_status;
  return (
    Array.isArray(h) &&
    h.length === 23 &&
    h.every(count) &&
    sum(h) === m.duration_count &&
    m.duration_count <= m.requests - m.failures &&
    (m.duration_count > 0 || m.duration_sum_ms === 0) &&
    e &&
    typeof e === "object" &&
    !Array.isArray(e) &&
    Object.entries(e).every(
      ([k, n]) => /^(?:[1-5][0-9]{2}|unknown)$/.test(k) && count(n) && n > 0,
    ) &&
    sum(Object.values(e)) === m.failures &&
    m.insufficient_balance <= (e["402"] ?? 0)
  );
}

function validReport(r, now) {
  return (
    exact(r, [
      "version",
      "source_id",
      "gateway",
      "revision",
      "api_calls",
      "windows",
    ]) &&
    r.version === 2 &&
    count(r.api_calls) &&
    count(r.revision) &&
    Math.abs(r.revision - now) <= 300000 &&
    Array.isArray(r.windows) &&
    r.windows.length > 0 &&
    r.windows.length <= 15 &&
    r.windows.every(
      (w) =>
        exact(w, ["start", "metrics"]) &&
        count(w.start) &&
        w.start % 60000 === 0 &&
        w.start >= now - 7 * 86400000 &&
        w.start + 60000 <= now &&
        Array.isArray(w.metrics) &&
        w.metrics.every(validMetric) &&
        new Set(w.metrics.map((m) => JSON.stringify([m.provider, m.model])))
          .size === w.metrics.length,
    ) &&
    new Set(r.windows.map((w) => w.start)).size === r.windows.length
  );
}

// A single source, one signing key, usage only. Terminate TLS at a reverse proxy.
export function receiver(db, { SOURCE_ID, SIGNING_KEY, GATEWAYS }) {
  const gateways = new Set(GATEWAYS?.split(",").map((s) => s.trim()));
  if (
    !label(SOURCE_ID) ||
    !SIGNING_KEY ||
    SIGNING_KEY.length < 32 ||
    !gateways.size ||
    gateways.has("")
  )
    throw Error(
      "Configure SOURCE_ID, SIGNING_KEY (32+ characters) and GATEWAYS",
    );
  db.exec(`CREATE TABLE IF NOT EXISTS minutes (
    source TEXT, gateway TEXT, start INTEGER, revision INTEGER, metrics TEXT NOT NULL,
    PRIMARY KEY(source,gateway,start))`);
  const write = db.prepare(`INSERT INTO minutes VALUES(?,?,?,?,?)
    ON CONFLICT(source,gateway,start) DO UPDATE SET
      revision=excluded.revision,metrics=excluded.metrics
    WHERE excluded.revision>minutes.revision`);
  return async function handle(req, res) {
    const reply = (status) =>
      res.writeHead(status, { "Cache-Control": "no-store" }).end();
    if (req.url !== "/api/ingest/v2") return reply(404);
    if (req.method !== "POST") return reply(405);
    if (req.headers["content-type"]?.split(";")[0] !== "application/json")
      return reply(415);
    const ts = req.headers["x-agent-timestamp"],
      sig = req.headers["x-agent-signature"];
    if (!/^[0-9]{10}$/.test(ts) || !/^[a-f0-9]{64}$/.test(sig))
      return reply(401);
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) return reply(413);
        chunks.push(chunk);
      }
    } catch {
      return reply(400);
    }
    const now = Date.now(),
      raw = Buffer.concat(chunks);
    const mac = createHmac("sha256", SIGNING_KEY)
      .update(ts + ".")
      .update(raw)
      .digest();
    if (
      Math.abs(now - Number(ts) * 1000) > 300000 ||
      !timingSafeEqual(mac, Buffer.from(sig, "hex"))
    )
      return reply(401);
    let r;
    try {
      r = JSON.parse(raw);
    } catch {
      return reply(400);
    }
    if (r?.source_id !== SOURCE_ID || !gateways.has(r.gateway))
      return reply(403);
    if (!validReport(r, now)) return reply(400);
    try {
      db.exec("BEGIN IMMEDIATE");
      for (const w of r.windows)
        write.run(
          SOURCE_ID,
          r.gateway,
          w.start,
          r.revision,
          JSON.stringify(w.metrics),
        );
      db.exec("COMMIT");
    } catch {
      if (db.isTransaction) db.exec("ROLLBACK");
      return reply(500);
    }
    return reply(204);
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.umask(0o077);
  const handler = receiver(new DatabaseSync("meter.sqlite"), process.env);
  createServer(handler).listen(8789, "127.0.0.1", () =>
    console.log("Listening on 127.0.0.1:8789"),
  );
}

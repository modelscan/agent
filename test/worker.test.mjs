import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.mjs";
import { minute } from "../src/core/summarize.mjs";
import { collect } from "../src/sources/cloudflare.mjs";

const now = Date.UTC(2026, 0, 1, 1);
const start = now - 7 * minute;
const event = (id, ts) => ({
  id,
  created_at: new Date(ts).toISOString(),
  provider: "example",
  model: "demo",
  success: true,
  cost: 0.123456789,
  tokens_in: 5,
  tokens_out: 2,
});
function setup(t) {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  t.after(() => db.close());
  const env = {
    ACCOUNT_ID: "sample",
    METADATA_TOKEN: "local-only",
    SIGNING_KEY: " raw-\u00e9 ",
    SOURCE_ID: "sample",
    GATEWAYS: "demo",
    ENDPOINT: "https://receiver.invalid/api/ingest/v1",
    DB: {
      prepare(sql) {
        const stmt = db.prepare(sql);
        return {
          bind(...args) {
            return {
              run: () => stmt.run(...args),
              first: () => stmt.get(...args),
            };
          },
        };
      },
    },
  };
  const log = [],
    posts = [];
  let clock = now;
  t.mock.method(Date, "now", () => clock);
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (opts.method === "POST") {
      posts.push(opts);
      assert.equal(url, env.ENDPOINT);
      return new Response(null, { status: 204 });
    }
    log.push([new URL(url), opts]);
    return Response.json({ result: [] });
  });
  const run = async (offset = 0) => {
    clock = now + offset * minute;
    await worker.scheduled({}, env);
  };
  const cursor = (id = "demo") =>
    db
      .prepare("SELECT confirmed_until FROM agent_progress WHERE gateway=?")
      .get(id)?.confirmed_until;
  return { env, log, posts, run, cursor };
}

test("signed v1 payload, closed minutes, late overlap and empty windows", async (t) => {
  const { env, run, posts, cursor } = setup(t);
  const rows = [
    event("before", start - 1),
    event("inside", start),
    {
      ...event("failed", start + 1),
      success: false,
      cost: null,
      metadata: "private",
    },
    event("after", start + 5 * minute),
  ];
  globalThis.fetch.mock.mockImplementationOnce(async (url, opts) => {
    assert.equal(opts.redirect, "manual");
    assert.equal(opts.headers.Authorization, "Bearer " + env.METADATA_TOKEN);
    assert.equal(
      new URL(url).pathname,
      "/client/v4/accounts/sample/ai-gateway/gateways/demo/logs",
    );
    return Response.json({ result: rows });
  });
  await run();
  assert.equal(posts.length, 1);
  const { headers, body, redirect } = posts[0];
  const ts = String(now / 1000);
  assert.equal(redirect, "manual");
  assert.deepEqual(headers, {
    "Content-Type": "application/json",
    "X-Agent-Timestamp": ts,
    "X-Agent-Signature": createHmac("sha256", env.SIGNING_KEY)
      .update(ts + "." + body)
      .digest("hex"),
  });
  const windows = Array.from({ length: 5 }, (_, i) => ({
    start: start + i * minute,
    metrics: [],
  }));
  windows[0].metrics.push({
    provider: "example",
    model: "demo",
    requests: 2,
    failures: 1,
    input_tokens: 10,
    output_tokens: 4,
    cost_nano_usd: 123456789,
    unpriced_requests: 1,
  });
  assert.deepEqual(JSON.parse(body), {
    version: 1,
    source_id: "sample",
    gateway: "demo",
    revision: now,
    windows,
  });
  assert.equal(cursor(), now - 2 * minute);
  await run(1);
  const next = JSON.parse(posts[1].body);
  assert.equal(next.windows.length, 4);
  assert.equal(next.windows[0].start, now - 5 * minute);
});

test("a non-204 response preserves the first start, retries sign again and backfill is bounded", async (t) => {
  const { run, cursor, posts } = setup(t);
  globalThis.fetch.mock.mockImplementationOnce(
    async () => new Response(null, { status: 200 }),
    1,
  );
  await assert.rejects(run(), /Failed gateway/);
  assert.equal(cursor(), null);
  await run(20);
  assert.equal(
    posts[0].headers["X-Agent-Timestamp"],
    String((now + 20 * minute) / 1000),
  );
  const { windows } = JSON.parse(posts[0].body);
  assert.equal(windows[0].start, start);
  assert.equal(windows.length, 15);
  assert.equal(cursor(), start + 15 * minute);
});

test("a failed read never becomes zero traffic or blocks another gateway", async (t) => {
  const { env, run, posts, cursor } = setup(t);
  env.GATEWAYS = "demo, other,other";
  globalThis.fetch.mock.mockImplementationOnce(async () =>
    Response.json({ success: false, result: [] }),
  );
  await assert.rejects(run(), /1\/2/);
  assert.equal(posts.length, 1);
  assert.equal(cursor(), null);
  assert.equal(cursor("other"), now - 2 * minute);
});

test("duplicate pages are discarded and retried as disjoint intervals", async (t) => {
  const { env } = setup(t);
  const sample = event("one", start);
  globalThis.fetch.mock.mockImplementationOnce(async () =>
    Response.json({ result: [sample, sample] }),
  );
  globalThis.fetch.mock.mockImplementationOnce(
    async () => Response.json({ result: [sample] }),
    1,
  );
  const rows = await collect(env, "demo", start, start + minute);
  assert.equal(rows.length, 1);
  assert.equal(globalThis.fetch.mock.callCount(), 3);
});

test("a full page fetches another page before submitting separate model groups", async (t) => {
  const { run, posts } = setup(t);
  const rows = Array.from({ length: 50 }, (_, i) => event("id" + i, start + i));
  globalThis.fetch.mock.mockImplementationOnce(async () =>
    Response.json({ result: rows }),
  );
  globalThis.fetch.mock.mockImplementationOnce(async (url) => {
    assert.equal(new URL(url).searchParams.get("page"), "2");
    return Response.json({
      result: [{ ...event("extra", start), model: "second" }],
    });
  }, 1);
  await run();
  const metrics = JSON.parse(posts[0].body).windows[0].metrics;
  assert.deepEqual(
    metrics.map((r) => [r.model, r.requests]),
    [
      ["demo", 50],
      ["second", 1],
    ],
  );
});

test("invalid destination fails before any request", async (t) => {
  const { env, run } = setup(t);
  env.ENDPOINT = "http://receiver.invalid/api/ingest/v1";
  await assert.rejects(run(), /Invalid ENDPOINT/);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  assert.equal(worker.fetch, undefined);
});

for (const [code, index, response] of [
  ["LOG_HTTP_302", 0, () => Response.redirect("https://other.invalid/", 302)],
  ["INGEST_HTTP_307", 1, () => Response.redirect("https://other.invalid/", 307)],
  ["LOG_HTTP_403", 0, () => new Response("private", { status: 403 })],
  ["INGEST_HTTP_401", 1, () => new Response("private", { status: 401 })],
  [
    "LOG_NETWORK",
    0,
    () => {
      throw Error("private URL");
    },
  ],
  [
    "INGEST_NETWORK",
    1,
    () => {
      throw Error("private credentials");
    },
  ],
  ["LOG_VALIDATION", 0, () => new Response("private invalid JSON")],
  ["LOG_HTTP", 0, () => ({ status: "403 private" })],
]) {
  test("private diagnostics return only " + code, async (t) => {
    const { env, run, cursor } = setup(t);
    const failures = [];
    env.onFailure = async (...args) => {
      await new Promise((resolve) => setImmediate(resolve));
      failures.push(args);
      throw Error("private callback data");
    };
    globalThis.fetch.mock.mockImplementationOnce(async () => response(), index);
    await assert.rejects(run(), { message: "Failed gateway syncs: 1/1" });
    assert.deepEqual(failures, [["demo", code]]);
    assert.equal(cursor(), null);
    await run(1);
    assert.equal(failures.length, 1);
  });
}

test("a progress write failure is attributed only to the affected gateway", async (t) => {
  const { env, run, cursor } = setup(t);
  env.GATEWAYS = "demo,other";
  const failures = [];
  env.onFailure = (...args) => failures.push(args);
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => ({
    bind(...args) {
      if (sql.startsWith("UPDATE") && args[2] === "demo")
        throw Error("private SQL");
      return prepare(sql).bind(...args);
    },
  });
  await assert.rejects(run(), { message: "Failed gateway syncs: 1/2" });
  assert.deepEqual(failures, [["demo", "PROGRESS_WRITE"]]);
  assert.equal(cursor(), null);
  assert.equal(cursor("other"), now - 2 * minute);
});

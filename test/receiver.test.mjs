import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { receiver } from "../examples/receiver.mjs";
import template from "../src/template.mjs";
import { send, batches } from "../src/delivery.mjs";
import { summarize } from "../src/core/summarize.mjs";
import { cloudflareEvent } from "../src/sources/cloudflare.mjs";

test("empty deployment makes no network calls", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected fetch");
  });
  t.mock.method(console, "warn", () => {});
  await template.scheduled({}, {});
  assert.equal(fetch.mock.callCount(), 0);
});

test("signed sender to SQLite receiver, retries and rejection cases", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const env = {
    SOURCE_ID: "demo",
    SIGNING_KEY: "x".repeat(48),
    GATEWAYS: "example",
    ENDPOINT: "https://example.invalid/api/ingest/v2",
  };
  const handle = receiver(db, env);
  let status;
  t.mock.method(globalThis, "fetch", async (url, o) => {
    const req = Object.assign(Readable.from([Buffer.from(o.body)]), {
      method: o.method,
      url: new URL(url).pathname,
      headers: Object.fromEntries(new Headers(o.headers)),
    });
    await handle(req, {
      writeHead(code) {
        status = code;
        return this;
      },
      end() {},
    });
    return new Response(null, { status });
  });
  const rev = Date.now(),
    start = Math.floor(rev / 60000) * 60000 - 180000;
  const windows = summarize(
    [
      cloudflareEvent({
        created_at: new Date(start).toISOString(),
        success: false,
        status_code: 429,
      }),
    ],
    start,
    start + 60000,
  );
  const report = JSON.parse(
    batches("demo", "example", rev, windows, 1)[0].body,
  );
  const post = (delta, settings = {}) =>
    send({ ...env, ...settings }, JSON.stringify({ ...report, ...delta }));
  await post();
  await post();
  await post({ revision: rev - 1, windows: [{ start, metrics: [] }] });
  const read = () =>
    db
      .prepare("SELECT metrics FROM minutes")
      .all()
      .map((r) => JSON.parse(r.metrics));
  assert.deepEqual(read(), [windows[0].metrics]);
  for (const [fields, config, code] of [
    [{}, { SIGNING_KEY: "incorrect" }, 401],
    [{ gateway: "other" }, {}, 403],
    [{ source_id: "other" }, {}, 403],
    [{ extra: true }, {}, 400],
    [{ version: 1 }, {}, 400],
    [{ windows: [...windows, ...windows] }, {}, 400],
    [{}, { ENDPOINT: "https://example.invalid/api/ingest/billing/v2" }, 404],
    [{ extra: "x".repeat(262144) }, {}, 413],
  ]) {
    await assert.rejects(post(fields, config));
    assert.equal(status, code);
  }
  assert.deepEqual(read(), [windows[0].metrics]);
  await post({ revision: rev + 1, windows: [{ start, metrics: [] }] });
  assert.deepEqual(read(), [[]]);
});

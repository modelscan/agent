import assert from "node:assert/strict";
import test from "node:test";
import { minute, summarize } from "../src/core/summarize.mjs";
import { batches } from "../src/delivery.mjs";
import { cloudflareEvent } from "../src/sources/cloudflare.mjs";

test("aggregate fields exclude raw payloads, identifiers and metadata", () => {
  const event = cloudflareEvent({
    created_at: new Date(0).toISOString(),
    success: true,
    id: "example",
    request: { prompt: "sample input" },
    response: { text: "sample output" },
    metadata: { customer: "sample customer" },
  });
  assert.deepEqual(event, {
    ts: 0,
    provider: "unknown",
    model: "unknown",
    input: 0,
    output: 0,
    nano: null,
    status: "unknown",
    insufficient: false,
    duration: null,
    success: true,
  });
  const windows = summarize(
    [event, { ...event, success: false, nano: 0 }],
    0,
    2 * minute,
  );
  assert.equal(windows[0].metrics[0].unpriced_requests, 1);
  assert.deepEqual(windows[1], { start: minute, metrics: [] });
});

test("invalid records fail without echoing the input", () => {
  assert.throws(() => cloudflareEvent({ success: "false" }), {
    name: "TypeError",
    message: "Expected a boolean success flag",
  });
});

test("split batches by encoded bytes, never split a single minute", () => {
  const windows = Array.from({ length: 15 }, (_, i) => ({
    start: i * minute,
    metrics: [{ model: "\u4e00".repeat(6200) }],
  }));
  const parts = batches("sample", "demo", 1, windows, 9);
  assert.equal(parts.length, 2);
  assert.deepEqual(
    parts.map((p) => JSON.parse(p.body).api_calls),
    [9, 0],
  );
  assert.ok(parts.every((p) => Buffer.byteLength(p.body) <= 256 * 1024));
  assert.deepEqual(
    parts.flatMap((p) => JSON.parse(p.body).windows),
    windows,
  );
  assert.throws(
    () =>
      batches("sample", "demo", 1, [
        { start: 0, metrics: [{ model: "x".repeat(262144) }] },
      ]),
    /limit/,
  );
});

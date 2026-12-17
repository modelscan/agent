import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker, { ranges, replay } from "../src/worker.mjs";
import { minute, bounds, summarize } from "../src/core/summarize.mjs";
import { cloudflareEvent } from "../src/sources/cloudflare.mjs";

const tick = Date.UTC(2026, 0, 1, 12, 14);
const event = { scheduledTime: tick };
const row = {
  id: "local-id",
  success: true,
  duration: 1500,
  created_at: new Date(tick - 4 * minute).toISOString(),
};
const invoice = {
  id: "i",
  currency: "usd",
  created: 1700000000,
  status: "paid",
  amount_paid: 10500,
  invoice_origin: "manual",
  url: "private",
};
function setup(
  t,
  {
    logs = () => [row],
    ack = 204,
    balance = { balance: -0.25 },
    pages = [{ invoices: [invoice] }],
  } = {},
) {
  t.mock.method(Date, "now", () => tick);
  const errors = [],
    posts = [],
    reads = [];
  const env = {
    ACCOUNT_ID: "acct",
    SOURCE_ID: "sample",
    METADATA_TOKEN: "read-key",
    SIGNING_KEY: "test key",
    GATEWAYS: "demo",
    ENDPOINT: "https://receiver.invalid/api/ingest/v2",
    onFailure(g, code) {
      errors.push([g, code]);
    },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = new URL(url);
    if (options.method === "POST") {
      posts.push({ u, options, body: JSON.parse(options.body) });
      return new Response(null, { status: ack });
    }
    reads.push({ u, options });
    const value = u.pathname.endsWith("credit-balance")
      ? balance
      : u.pathname.endsWith("invoice-history")
        ? pages.shift()
        : logs(u);
    if (typeof value === "number")
      return new Response("private", { status: value });
    return Response.json({ success: true, result: value });
  });
  return {
    reads,
    posts,
    errors,
    env,
    run: (e = event) => worker.scheduled(e, env),
  };
}

test("one closed-minute range, explicit empty windows and authenticated transfer", async (t) => {
  const s = setup(t);
  await s.run();
  assert.equal(s.reads.length, 1);
  assert.equal(s.posts.length, 1);
  const { body, options: o, u } = s.posts[0];
  assert.equal(body.version, 2);
  assert.equal(body.api_calls, 1);
  assert.deepEqual(
    body.windows.map((w) => w.metrics.length),
    [0, 0, 1, 0],
  );
  assert.equal(body.windows.at(-1).start, tick - 3 * minute);
  assert.equal(u.pathname, "/api/ingest/v2");
  assert.ok(!o.body.includes("local-id"));
  assert.equal(o.headers.Authorization, undefined);
  assert.equal(
    o.headers["X-Agent-Signature"],
    createHmac("sha256", s.env.SIGNING_KEY)
      .update(o.headers["X-Agent-Timestamp"] + "." + o.body)
      .digest("hex"),
  );
  assert.equal(o.redirect, "manual");
  assert.equal(s.reads[0].options.redirect, "manual");
});

test("failure map, explicit 402 subset, successful durations only, inclusive bounds and overflow", () => {
  const records = [...bounds, 900001, 0, null, undefined, -1, ""].map(
    (duration) => ({ ...row, duration }),
  );
  for (const status_code of [402, "402", 429, 200, undefined, 999])
    records.push({
      ...row,
      success: false,
      status_code,
      rejection_reason: status_code === 402 ? "insufficient_balance" : null,
    });
  const m = summarize(
    records.map(cloudflareEvent),
    tick - 4 * minute,
    tick - 3 * minute,
  )[0].metrics[0];
  assert.deepEqual(m.error_status, { 402: 2, 429: 1, 200: 1, unknown: 2 });
  assert.equal(m.insufficient_balance, 1);
  assert.equal(m.failures, 6);
  assert.equal(m.duration_count, 24);
  assert.deepEqual(m.duration_histogram, [2, ...Array(22).fill(1)]);
  assert.equal(m.duration_sum_ms, bounds.reduce((a, b) => a + b) + 900001);
});

test("backfill covers a six-hour interruption even with no local progress", () => {
  const missing = new Set(
    Array.from({ length: 360 }, (_, i) => tick - i * minute),
  );
  for (let j = 1; j <= 1440; j++) {
    const at = tick + j * minute;
    for (const [a, b] of ranges(at)) {
      assert.ok(a < b && b - a <= 15 * minute && b <= at - 2 * minute);
      for (let ts = a; ts < b; ts += minute) missing.delete(ts);
    }
  }
  assert.equal(missing.size, 0);
});

test("distinct read counters and revisions for live and historical slices", async (t) => {
  const s = setup(t);
  await s.run({ scheduledTime: tick - 10 * minute });
  assert.equal(new Set(s.posts.map((p) => p.body.revision)).size, 2);
  assert.equal(
    s.posts.reduce((n, p) => n + p.body.api_calls, 0),
    2,
  );
});
test("failed and redirected reads never send false zeros or block siblings", async (t) => {
  const s = setup(t, {
    logs: (u) => (u.pathname.includes("/bad/") ? 307 : []),
  });
  s.env.GATEWAYS = "bad,demo,demo";
  await assert.rejects(s.run());
  assert.deepEqual(s.errors, [["bad", "LOG_HTTP_307"]]);
  assert.deepEqual(
    s.posts.map((p) => p.body.gateway),
    ["demo"],
  );
});
test("a duplicate across pages causes recursive splitting, reads are counted", async (t) => {
  let n = 0;
  const s = setup(t, {
    logs: () =>
      ++n === 1
        ? Array.from({ length: 50 }, (_, i) => ({ ...row, id: String(i) }))
        : n === 2
          ? [{ ...row, id: "0" }]
          : [row],
  });
  await s.run();
  assert.equal(s.posts[0].body.api_calls, 4);
  assert.equal(s.posts[0].body.windows[2].metrics[0].requests, 1);
});
test("only 204 is an ACK", async (t) => {
  const s = setup(t, { ack: 302 });
  await assert.rejects(s.run());
  assert.deepEqual(s.errors, [["demo", "INGEST_HTTP_302"]]);
});
test("local replay is bounded and billing stays off", async (t) => {
  const s = setup(t);
  s.env.BILLING_ENABLED = true;
  await replay(s.env, tick - 10 * minute, tick - 2 * minute);
  assert.equal(s.posts.length, 1);
  await assert.rejects(replay(s.env, tick - 20 * minute, tick - 2 * minute));
  await assert.rejects(replay(s.env, tick - 2 * minute, tick));
});
test("invalid and v1 destinations fail before any reads", async (t) => {
  const s = setup(t);
  for (const v of [
    "http://example.invalid/api/ingest/v2",
    "https://example.invalid/api/ingest/v1",
    "https://example.invalid/api/ingest/v2?x=1",
  ]) {
    s.env.ENDPOINT = v;
    await assert.rejects(s.run());
  }
  assert.equal(s.reads.length, 0);
});
test("billing requires explicit opt-in and uses even minutes only", async (t) => {
  const s = setup(t);
  s.env.BILLING_ENABLED = "false";
  await s.run();
  s.env.BILLING_ENABLED = "true";
  await s.run({ scheduledTime: tick - minute });
  assert.ok(s.posts.every((p) => !p.body.invoices));
});
test("opt-in sends USD only, strips URLs, maps negative balances and isolates logs", async (t) => {
  const s = setup(t, {
    logs: () => 403,
    pages: [{ invoices: [invoice, { ...invoice, id: "i2", currency: "eur" }] }],
  });
  s.env.BILLING_ENABLED = true;
  await assert.rejects(s.run());
  const { u, body } = s.posts[0];
  assert.equal(u.pathname, "/api/ingest/billing/v2");
  assert.equal(body.version, 2);
  assert.equal(body.balance_nano_usd, -2500000);
  assert.deepEqual(body.invoices, [
    {
      id: "i",
      paid_cents: 10500,
      issued: 1700000000000,
      status: "paid",
      origin: "manual",
    },
  ]);
  assert.equal(body.truncated, true);
  assert.equal(body.failed, false);
});
test("invoice outage retains the balance and marks it partial", async (t) => {
  const s = setup(t, { pages: [403] });
  s.env.BILLING_ENABLED = true;
  await s.run();
  const p = s.posts.find((p) => p.body.invoices);
  assert.equal(p.body.truncated, true);
  assert.equal(p.body.failed, false);
  assert.equal(p.body.threshold_cents, null);
});
test("balance outage does not block usage", async (t) => {
  const s = setup(t, { balance: 403 });
  s.env.BILLING_ENABLED = true;
  await assert.rejects(s.run());
  assert.equal(s.posts[0].body.gateway, "demo");
  assert.deepEqual(s.errors, [[null, "BALANCE_HTTP_403"]]);
});
test("multiple invoice pages are deduplicated and capped at 100 per report", async (t) => {
  const s = setup(t, {
    pages: [
      {
        invoices: Array.from({ length: 100 }, (_, i) => ({
          ...invoice,
          id: "i" + i,
        })),
        pagination: { has_more: true },
      },
      { invoices: [invoice, invoice] },
    ],
  });
  s.env.BILLING_ENABLED = "true";
  await s.run();
  assert.deepEqual(
    s.posts
      .filter((p) => p.body.invoices)
      .map((p) => [p.body.invoices.length, p.body.truncated]),
    [
      [100, true],
      [1, false],
    ],
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import { summarize } from "../src/core/summarize.mjs";
import { cloudflareEvent } from "../src/sources/cloudflare.mjs";

test("only the success flag crosses the source boundary", () => {
  const event = cloudflareEvent({
    success: true,
    id: "example",
    request: { prompt: "sample input" },
    response: { text: "sample output" },
    metadata: { customer: "sample customer" },
  });
  assert.deepEqual(event, { success: true });
  assert.deepEqual(summarize([event, cloudflareEvent({ success: false })]), {
    requests: 2,
    failures: 1,
  });
});

test("invalid records fail without echoing the input", () => {
  assert.throws(() => cloudflareEvent({ success: "false" }), {
    name: "TypeError",
    message: "Expected a boolean success flag",
  });
});

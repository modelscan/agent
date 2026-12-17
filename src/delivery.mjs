import { checkedFetch } from "./diagnostics.mjs";

const encoder = new TextEncoder();

export function batches(source_id, gateway, revision, windows, calls = 0) {
  const parts = [];
  for (let i = 0; i < windows.length;) {
    let count = Math.min(15, windows.length - i);
    while (count) {
      const group = windows.slice(i, i + count);
      const body = JSON.stringify({
        version: 2,
        api_calls: i === 0 ? calls : 0,
        source_id,
        gateway,
        revision,
        windows: group,
      });
      if (encoder.encode(body).length <= 256 * 1024) {
        parts.push({ body, last: group.at(-1).start });
        break;
      }
      count--;
    }
    if (!count) throw Error("Single minute exceeds ingest limit");
    i += count;
  }
  return parts;
}

export async function send(env, body) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.SIGNING_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(timestamp + "." + body),
  );
  const signature = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  await checkedFetch(
    "INGEST",
    env.ENDPOINT,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Timestamp": timestamp,
        "X-Agent-Signature": signature,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
      body,
    },
    204,
  );
}

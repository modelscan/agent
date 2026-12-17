import { send } from "./delivery.mjs";
import { checkedFetch, reportFailure } from "./diagnostics.mjs";

const label = (s) =>
  typeof s === "string" &&
  s.length > 0 &&
  s.length <= 256 &&
  !/[\x00-\x1f]/.test(s);
const cents = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 9999999999;

async function read(env, stage, path) {
  const response = await checkedFetch(
    stage,
    "https://api.cloudflare.com/client/v4/accounts/" +
      encodeURIComponent(env.ACCOUNT_ID) +
      "/ai-gateway/billing/" +
      path,
    {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: "Bearer " + env.METADATA_TOKEN,
        Accept: "application/json",
      },
    },
    200,
  );
  const data = await response.json();
  if (data?.success === false || !data?.result) throw Error("Invalid result");
  return data.result;
}

function balance(b) {
  const c = b.topup_config;
  const nano = Math.round(b.balance * 1e7);
  if (
    !Number.isFinite(b.balance) ||
    !Number.isSafeInteger(nano) ||
    (b.currency != null && b.currency !== "usd" && b.currency !== "USD") ||
    ![c?.threshold, c?.amount].every((n) => n == null || cents(n))
  )
    throw Error("Invalid balance");
  return {
    version: 2,
    checked: Date.now(),
    balance_nano_usd: nano,
    threshold_cents: c?.threshold ?? null,
    amount_cents: c?.amount ?? null,
    failed: !!(
      c?.disabledReason ||
      c?.error ||
      (c?.lastFailedAt && !c?.amount)
    ),
  };
}

async function codeOf(error, fallback) {
  let code = fallback;
  await reportFailure(
    {
      onFailure: (_, value) => {
        code = value;
      },
    },
    "",
    fallback,
    error,
  );
  return code;
}

async function history(env) {
  const invoices = new Map();
  let state = "OK";
  let query = "";
  try {
    for (let page = 0; ; page++) {
      const h = await read(env, "INVOICE", "invoice-history" + query);
      if (!Array.isArray(h.invoices)) throw Error("Invalid history");
      const previousSize = invoices.size;
      for (const r of h.invoices) {
        const origin = r?.invoice_origin || "unknown";
        const status = r?.status || "unknown";
        if (
          !label(r?.id) ||
          r.currency !== "usd" ||
          !label(origin) ||
          !label(status) ||
          !cents(r.amount_paid) ||
          !Number.isSafeInteger(r.created) ||
          r.created <= 0 ||
          r.created * 1000 > Date.now() + 300000
        ) {
          state = "INVOICE_PARTIAL";
          continue;
        }
        if (!invoices.has(r.id))
          invoices.set(r.id, {
            id: r.id,
            issued: r.created * 1000,
            origin,
            paid_cents: r.amount_paid,
            status,
          });
      }
      if (!h.pagination?.has_more) break;
      const last = h.invoices.at(-1)?.id;
      if (!label(last) || invoices.size === previousSize || page >= 9) {
        state = "INVOICE_PARTIAL";
        break;
      }
      query = "?starting_after=" + encodeURIComponent(last);
    }
  } catch (error) {
    state = await codeOf(error, "INVOICE_INVALID");
  }
  return { invoices: [...invoices.values()], state };
}

export async function syncBilling(env) {
  const snapshot = balance(await read(env, "BALANCE", "credit-balance"));
  const { invoices, state } = await history(env);
  const target = new URL("/api/ingest/billing/v2", env.ENDPOINT).href;
  for (let i = 0; i < Math.max(1, invoices.length); i += 100) {
    const body = JSON.stringify({
      ...snapshot,
      source_id: env.SOURCE_ID,
      checked: snapshot.checked + i / 100,
      truncated: state !== "OK" || i + 100 < invoices.length,
      invoices: invoices.slice(i, i + 100),
    });
    await send({ ENDPOINT: target, SIGNING_KEY: env.SIGNING_KEY }, body);
  }
  if (state !== "OK") console.warn(state);
}

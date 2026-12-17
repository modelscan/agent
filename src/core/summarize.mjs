export const minute = 60000;
export const bounds = [
  100, 250, 500, 750, 1000, 1500, 2000, 3000, 5000, 7500, 10000, 15000, 20000,
  30000, 45000, 60000, 90000, 120000, 180000, 300000, 600000, 900000,
];

export function summarize(events, start, end) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start % minute ||
    end % minute ||
    end <= start ||
    end - start > 15 * minute
  ) {
    throw Error("Invalid minute range");
  }
  const buckets = Array.from(
    { length: (end - start) / minute },
    () => new Map(),
  );
  for (const event of events) {
    if (event.ts < start || event.ts >= end) continue;
    const bucket = buckets[Math.floor((event.ts - start) / minute)];
    const { provider, model } = event;
    const key = JSON.stringify([provider, model]);
    if (!bucket.has(key))
      bucket.set(key, {
        provider,
        model,
        requests: 0,
        failures: 0,
        error_status: {},
        insufficient_balance: 0,
        duration_count: 0,
        duration_sum_ms: 0,
        duration_histogram: Array(bounds.length + 1).fill(0),
        input_tokens: 0,
        output_tokens: 0,
        cost_nano_usd: 0,
        unpriced_requests: 0,
      });
    const row = bucket.get(key);
    row.requests++;
    if (!event.success) {
      row.failures++;
      const status = event.status ?? "unknown";
      row.error_status[status] = (row.error_status[status] ?? 0) + 1;
      if (event.insufficient) row.insufficient_balance++;
    } else if (event.duration != null) {
      row.duration_count++;
      row.duration_sum_ms += event.duration;
      const i = bounds.findIndex((upper) => event.duration <= upper);
      row.duration_histogram[i < 0 ? bounds.length : i]++;
    }
    row.input_tokens += event.input;
    row.output_tokens += event.output;
    row.cost_nano_usd += event.nano ?? 0;
    if (event.nano === null) row.unpriced_requests++;
    if (
      ![
        row.input_tokens,
        row.output_tokens,
        row.cost_nano_usd,
        row.duration_sum_ms,
      ].every(Number.isSafeInteger)
    )
      throw Error("Metric overflow");
  }
  return buckets.map((bucket, i) => ({
    start: start + i * minute,
    metrics: Array.from(bucket.values()),
  }));
}

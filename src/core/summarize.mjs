export const minute = 60000;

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
        input_tokens: 0,
        output_tokens: 0,
        cost_nano_usd: 0,
        unpriced_requests: 0,
      });
    const row = bucket.get(key);
    row.requests++;
    if (!event.success) row.failures++;
    row.input_tokens += event.input;
    row.output_tokens += event.output;
    row.cost_nano_usd += event.nano ?? 0;
    if (event.nano === null) row.unpriced_requests++;
    if (
      ![row.input_tokens, row.output_tokens, row.cost_nano_usd].every(
        Number.isSafeInteger,
      )
    )
      throw Error("Metric overflow");
  }
  return buckets.map((bucket, i) => ({
    start: start + i * minute,
    metrics: Array.from(bucket.values()),
  }));
}

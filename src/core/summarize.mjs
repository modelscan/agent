export function summarize(events) {
  let requests = 0;
  let failures = 0;
  for (const event of events) {
    requests++;
    if (!event.success) failures++;
  }
  return { requests, failures };
}

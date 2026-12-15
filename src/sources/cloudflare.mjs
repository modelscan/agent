// Only project fields used by the aggregate. Never pass through the log object.
export function cloudflareEvent(record) {
  if (typeof record?.success !== "boolean") {
    throw new TypeError("Expected a boolean success flag");
  }
  return { success: record.success };
}

import meter from "./worker.mjs";

export default {
  async scheduled(event, env) {
    // A fresh button deployment has no receiver or credentials yet.
    if (!env.SOURCE_ID) {
      console.warn(
        "Meter idle: set SOURCE_ID after configuring the other bindings",
      );
      return;
    }
    return meter.scheduled(event, env);
  },
};

import { defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "modelscan-meter",
    entrypoint: "./src/template.mjs",
    compatibilityDate: "2026-09-20",
    workersDev: false,
    previewUrls: false,
    triggers: [triggers.scheduled({ schedule: "* * * * *" })],
  },
});

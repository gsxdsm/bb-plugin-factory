import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname),
    },
  },
  test: {
    environment: "jsdom",
    include: ["SettingsPage.test.tsx", "NewTaskDialog.test.tsx", "MetricDialog.test.tsx"],
  },
});

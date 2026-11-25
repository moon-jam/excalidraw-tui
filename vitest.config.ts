import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // The editor tests start Excalidraw in jsdom, and the export test runs the CLI twice.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // The editor tests start a real headless Chrome.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

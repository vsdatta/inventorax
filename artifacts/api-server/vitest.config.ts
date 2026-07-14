import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    setupFiles: ["./tests/setup.ts"],
    // These tests hit the real dev Postgres DB and real object storage
    // bucket (there is no separate ephemeral test infra in this workspace).
    // Run serially to avoid cross-test races on shared rows.
    fileParallelism: false,
  },
});

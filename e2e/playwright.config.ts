import { defineConfig } from "@playwright/test";

// The API server needs its own port here, separate from the
// `artifacts/api-server` dev workflow — that workflow always runs with
// NODE_ENV=development (real Clerk auth) and must keep serving the app
// normally in the preview pane while this suite runs against an isolated
// NODE_ENV=test instance that has the seeded-identity bypass enabled (see
// `../artifacts/api-server/src/middlewares/testAuth.ts`).
const port = Number(process.env.E2E_API_PORT ?? 8099);
export const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests",
  globalSetup: "./global-setup.ts",
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL,
    extraHTTPHeaders: {
      "Content-Type": "application/json",
    },
  },
  webServer: {
    command: "pnpm --filter @workspace/api-server run dev:test",
    url: `${baseURL}/api/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      PORT: String(port),
      NODE_ENV: "test",
    },
  },
});

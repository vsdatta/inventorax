import { execSync } from "node:child_process";

// Ensures the seeded synthetic identities (test_founder, etc.) exist before
// any spec runs, using the exact same seeding function the vitest suite
// relies on (see artifacts/api-server/src/middlewares/testAuth.ts). This
// only touches the database — it doesn't need the webServer to be up yet.
export default function globalSetup(): void {
  execSync("pnpm --filter @workspace/api-server run seed:test-users", {
    stdio: "inherit",
    cwd: new URL("..", import.meta.url).pathname,
  });
}

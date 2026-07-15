// Standalone entry point so external test runners (e.g. the Playwright
// package in `e2e/`) can seed the same synthetic identities the vitest
// suite uses, without importing internal src files across a package
// boundary. Refuses to run outside NODE_ENV=test (enforced inside
// seedTestUsers() itself).
import { seedTestUsers } from "../src/middlewares/testAuth";

await seedTestUsers();
console.log("Seeded test users.");
process.exit(0);

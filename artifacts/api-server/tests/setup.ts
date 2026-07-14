process.env.NODE_ENV = "test";

import { beforeAll } from "vitest";
import { seedTestUsers } from "../src/middlewares/testAuth";

beforeAll(async () => {
  await seedTestUsers();
});

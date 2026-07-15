import type { APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Mirrors TestUserId in artifacts/api-server/src/middlewares/testAuth.ts —
// duplicated as a literal union (rather than imported) so this package
// doesn't need a project reference into api-server's src just for a type.
export type TestUserId =
  | "test_founder"
  | "test_admin"
  | "test_research_reviewer"
  | "test_patent_reviewer"
  | "test_academic_reviewer"
  | "test_contributor"
  | "test_viewer";

export const newId = (prefix: string) => `${prefix}_${randomUUID()}`;

/** Authenticated API call as a seeded test identity (see testAuth.ts). */
export async function apiAs(
  request: APIRequestContext,
  userId: TestUserId,
  method: "get" | "post",
  url: string,
  body?: unknown,
) {
  return request[method](url, {
    headers: { "x-test-auth": "1", "x-test-user-id": userId },
    ...(body !== undefined ? { data: body } : {}),
  });
}

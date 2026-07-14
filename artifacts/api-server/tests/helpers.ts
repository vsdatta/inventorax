import request from "supertest";
import type { Express } from "express";
import { ObjectStorageService } from "../src/lib/objectStorage";
import type { TestUserId } from "../src/middlewares/testAuth";

/** Authenticated supertest agent for a seeded test user (see testAuth.ts). */
export function as(app: Express, userId: TestUserId) {
  const agent = request(app);
  const withAuth = <M extends "get" | "post" | "put" | "patch" | "delete">(
    method: M,
  ) => (url: string) =>
    (agent[method](url) as ReturnType<typeof agent.get>)
      .set("x-test-auth", "1")
      .set("x-test-user-id", userId);

  return {
    get: withAuth("get"),
    post: withAuth("post"),
    put: withAuth("put"),
    patch: withAuth("patch"),
    delete: withAuth("delete"),
  };
}

const objectStorageService = new ObjectStorageService();

/**
 * Uploads a real buffer to the private object bucket and returns the
 * `/objects/...` path the app uses to reference it, without going through
 * the presign+PUT HTTP round trip (faster, and isolates storage tests from
 * the upload-URL endpoint under test elsewhere).
 */
export async function uploadTestObject(
  buffer: Buffer,
  contentType: string,
): Promise<string> {
  const uploadUrl = await objectStorageService.getObjectEntityUploadURL();
  const res = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: buffer,
  });
  if (!res.ok) {
    throw new Error(`Test fixture upload failed: ${res.status}`);
  }
  return objectStorageService.normalizeObjectEntityPath(uploadUrl.split("?")[0]);
}

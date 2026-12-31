import { afterEach, describe, expect, it, vi } from "vitest";
import { removeCredential } from "./auth-api";

const answer = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(body, { status })));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("removeCredential", () => {
  it("is done when the passkey is already gone: an earlier try may have lost its answer", async () => {
    answer(404, { error: { type: "not_found" } });
    await expect(removeCredential("some-id")).resolves.toBeUndefined();
  });

  it.each([
    [400, "last_credential"],
    [401, "session_expired"],
    [500, "internal"],
  ])("fails on a %i %s", async (status, type) => {
    answer(status, { error: { type } });
    await expect(removeCredential("some-id")).rejects.toMatchObject({ status, type });
  });
});

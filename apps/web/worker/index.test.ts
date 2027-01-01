import { describe, expect, it, vi } from "vitest";
import { app } from "./index";
import { TEST_ORIGIN, testEnv } from "./test-support";

describe("GET /health", () => {
  it("returns 200 with {status: 'ok'}", async () => {
    const res = await app.request("/health", {}, testEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});

describe("a path of no route", () => {
  it("goes to Assets as it came, but for the body", async () => {
    const fetch = vi.fn<Fetcher["fetch"]>(() => Promise.resolve(new Response(null, { status: 405 })));
    const url = `${TEST_ORIGIN}/xmlrpc.php?a=1`;
    const headers = { "If-None-Match": '"x"' };
    const res = await app.request(
      url,
      { method: "POST", headers, redirect: "manual", body: "<x/>" },
      testEnv({ ASSETS: { fetch } as unknown as Fetcher }),
    );
    expect(res.status).toBe(405);

    const asked = new Request(...(fetch.mock.calls[0] ?? [""]));
    expect([asked.method, asked.url, asked.redirect]).toEqual(["POST", url, "manual"]);
    expect(asked.headers.get("If-None-Match")).toBe('"x"');
    expect(asked.body).toBeNull();
  });
});

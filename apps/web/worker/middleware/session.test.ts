import { Hono } from "hono";
import { sign } from "hono/jwt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { TEST_ORIGIN, TEST_SECRET, testEnv } from "../test-support";
import type { Env } from "../types";
import { revokeSession } from "./session";

// Logout, over a D1 that holds one session. In the browser, one that works is
// e2e/golden-path.spec.ts's, and one that fails e2e/logout.spec.ts's.

const DAY = 86_400;
const FAILURE = new Error("D1_ERROR: the write failed");
const CLEARED = [expect.stringMatching(/^session=;.*Max-Age=0/)];

const tokenOf = (over: { aud?: string; exp?: number } = {}) =>
  sign(
    { sid: "sid", aud: "kokemusu:session", exp: Math.floor(Date.now() / 1000) + 30 * DAY, ...over },
    TEST_SECRET,
  );

/** A D1 that holds the session "sid". Its deletes fail while `state.failing`. */
function world() {
  const state = { failing: false, rows: [["sid", Date.now() + 30 * DAY * 1000, "garden", "苔", null]] };
  const DB = {
    prepare: () => ({
      bind: (sid: string) => ({
        raw: () => Promise.resolve(state.rows),
        run: () => {
          if (state.failing) return Promise.reject(FAILURE);
          state.rows = state.rows.filter(([id]) => id !== sid);
          return Promise.resolve({});
        },
      }),
    }),
  } as unknown as D1Database;
  return { state, env: testEnv({ DB }) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("logout", () => {
  it("is no success while the row stays: it is logged, and the cookie stays to try again", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { state, env } = world();
    const headers = { Origin: TEST_ORIGIN, Cookie: `session=${await tokenOf()}` };
    const logout = () => app.request("/api/auth/logout", { method: "POST", headers }, env);

    state.failing = true;
    const failed = await logout();
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: { type: "internal" } });
    expect(logged).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause: FAILURE }));
    expect(failed.headers.getSetCookie()).toEqual([]);

    state.failing = false;
    const again = await logout();
    expect(again.status).toBe(200);
    expect(state.rows).toEqual([]);
    expect(again.headers.getSetCookie()).toEqual(CLEARED);
  });

  // Called by itself: on the route the session gate answers such a token first.
  it.each([
    ["garbage", () => "not-a-jwt"],
    ["an expired token", () => tokenOf({ exp: 1 })],
    ["a token for something else", () => tokenOf({ aud: "kokemusu:challenge" })],
  ])("clears the cookie and succeeds on %s, which names no row", async (_, token) => {
    const bare = new Hono<Env>().post("/", async (c) => {
      await revokeSession(c);
      return c.json({});
    });
    const headers = { Cookie: `session=${await token()}` };
    const res = await bare.request("/", { method: "POST", headers }, testEnv());
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toEqual(CLEARED);
  });
});

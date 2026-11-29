import { sign } from "hono/jwt";
import { describe, expect, it } from "vitest";
import { app } from "../index";
import { TEST_ORIGIN, TEST_SECRET, testEnv } from "../test-support";

// None of these tests touch D1 (testEnv has no DB) — every asserted branch
// answers before the first query. DB-backed flows (register/verify happy path,
// login/verify, sliding expiry) are e2e/production territory (PR6).

const json = (path: string, body: unknown, env = testEnv(), cookie?: string) =>
  app.request(
    path,
    {
      method: "POST",
      headers: {
        Origin: TEST_ORIGIN,
        "Content-Type": "application/json",
        ...(cookie === undefined ? {} : { Cookie: cookie }),
      },
      body: JSON.stringify(body),
    },
    env,
  );

const errType = async (res: Response) =>
  ((await res.json()) as { error: { type: string } }).error.type;

const futureExp = () => Math.floor(Date.now() / 1000) + 60;

describe("register/begin — the closed door", () => {
  const body = { displayName: "苔", initialRegistrationToken: "tok" };

  it("403 registration_closed when INITIAL_REGISTRATION_TOKEN is unset (any body)", async () => {
    const res = await json("/api/auth/register/begin", body);
    expect(res.status).toBe(403);
    expect(await errType(res)).toBe("registration_closed");
  });

  it("403 registration_closed on a token mismatch", async () => {
    const env = testEnv({ INITIAL_REGISTRATION_TOKEN: "other" });
    const res = await json("/api/auth/register/begin", body, env);
    expect(res.status).toBe(403);
  });

  it("400 validation_error on a malformed body once the door exists", async () => {
    const env = testEnv({ INITIAL_REGISTRATION_TOKEN: "tok" });
    const res = await json("/api/auth/register/begin", { displayName: "" }, env);
    expect(res.status).toBe(400);
    expect(await errType(res)).toBe("validation_error");
  });

  it("503 auth_not_configured when the token matches but SESSION_SECRET is unset", async () => {
    const env = testEnv({ INITIAL_REGISTRATION_TOKEN: "tok", SESSION_SECRET: undefined });
    const res = await json("/api/auth/register/begin", body, env);
    expect(res.status).toBe(503);
    expect(await errType(res)).toBe("auth_not_configured");
  });

  it("a too-short SESSION_SECRET counts as unset (fail closed)", async () => {
    const env = testEnv({ INITIAL_REGISTRATION_TOKEN: "tok", SESSION_SECRET: "weak" });
    const res = await json("/api/auth/register/begin", body, env);
    expect(res.status).toBe(503);
  });
});

// ADR-0011: a body carrying `inviteToken` knocks on the 招待 door, which the
// registration token neither opens nor closes. A well-shaped token reaches D1
// (the invite lookup), so these stop at the answers before it; the live 招待 →
// new 庭 round-trip is e2e/invite.spec.ts.
describe("register/begin — the 招待 door", () => {
  const body = { displayName: "招かれた苔", inviteToken: "not-an-invite" };

  it("is not judged by the registration token: unset, a junk 招待 is invite_invalid", async () => {
    const res = await json("/api/auth/register/begin", body);
    expect(res.status).toBe(403);
    expect(await errType(res)).toBe("invite_invalid");
  });

  it("refuses a malformed token on its shape, before any D1 read", async () => {
    for (const inviteToken of ["a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`]) {
      const res = await json("/api/auth/register/begin", { ...body, inviteToken });
      expect(res.status, inviteToken).toBe(403);
      expect(await errType(res)).toBe("invite_invalid");
    }
  });

  it("400 validation_error on a blank display name", async () => {
    const res = await json("/api/auth/register/begin", { ...body, displayName: " " });
    expect(res.status).toBe(400);
    expect(await errType(res)).toBe("validation_error");
  });

  it("503 auth_not_configured without SESSION_SECRET", async () => {
    const res = await json("/api/auth/register/begin", body, testEnv({ SESSION_SECRET: undefined }));
    expect(res.status).toBe(503);
    expect(await errType(res)).toBe("auth_not_configured");
  });
});

describe("login/begin", () => {
  it("503 auth_not_configured without SESSION_SECRET", async () => {
    const res = await json("/api/auth/login/begin", undefined, testEnv({ SESSION_SECRET: undefined }));
    expect(res.status).toBe(503);
  });

  it("returns WebAuthn options and sets the challenge cookie (http shape)", async () => {
    const res = await json("/api/auth/login/begin", undefined);
    expect(res.status).toBe(200);
    const { options } = (await res.json()) as { options: { challenge: string; rpId: string } };
    expect(typeof options.challenge).toBe("string");
    expect(options.rpId).toBe("localhost");

    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    const cookie = cookies[0] ?? "";
    // http origin -> bare name, no Secure; always HttpOnly, Lax, 5 min.
    expect(cookie).toMatch(/^challenge=/);
    expect(cookie).toContain("Max-Age=300");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toContain("Secure");
    expect(cookie).not.toContain("Domain");
  });

  it("uses __Host- and Secure over an https ORIGIN", async () => {
    const env = testEnv({
      RP_ID: "kokemusu.shiraoka.workers.dev",
      ORIGIN: "https://kokemusu.shiraoka.workers.dev",
    });
    const res = await app.request(
      "/api/auth/login/begin",
      { method: "POST", headers: { Origin: "https://kokemusu.shiraoka.workers.dev" } },
      env,
    );
    expect(res.status).toBe(200);
    const cookie = res.headers.getSetCookie()[0] ?? "";
    expect(cookie).toMatch(/^__Host-challenge=/);
    expect(cookie).toContain("Secure");
    expect(cookie).not.toContain("Domain");
  });
});

describe("challenge cookie validation on verify", () => {
  const response = { response: { id: "some-credential-id" } };

  it("login/verify without a challenge cookie -> 400 challenge_mismatch", async () => {
    const res = await json("/api/auth/login/verify", response);
    expect(res.status).toBe(400);
    expect(await errType(res)).toBe("challenge_mismatch");
  });

  it("a session-audience JWT cannot be replayed as a challenge", async () => {
    const forged = await sign(
      { challenge: "x", state: { kind: "authentication" }, aud: "kokemusu:session", exp: futureExp() },
      TEST_SECRET,
    );
    const res = await json("/api/auth/login/verify", response, testEnv(), `challenge=${forged}`);
    expect(res.status).toBe(400);
    expect(await errType(res)).toBe("challenge_mismatch");
  });

  it("an expired challenge cookie is rejected (hono/jwt verify checks exp)", async () => {
    const expired = await sign(
      {
        challenge: "x",
        state: { kind: "authentication" },
        aud: "kokemusu:challenge",
        exp: Math.floor(Date.now() / 1000) - 10,
      },
      TEST_SECRET,
    );
    const res = await json("/api/auth/login/verify", response, testEnv(), `challenge=${expired}`);
    expect(res.status).toBe(400);
  });

  it("a challenge signed with a different secret is rejected", async () => {
    const foreign = await sign(
      { challenge: "x", state: { kind: "authentication" }, aud: "kokemusu:challenge", exp: futureExp() },
      "another-secret-another-secret-another-secret",
    );
    const res = await json("/api/auth/login/verify", response, testEnv(), `challenge=${foreign}`);
    expect(res.status).toBe(400);
  });

  it("register/verify refuses a challenge of the wrong kind", async () => {
    const wrongKind = await sign(
      { challenge: "x", state: { kind: "authentication" }, aud: "kokemusu:challenge", exp: futureExp() },
      TEST_SECRET,
    );
    const res = await json(
      "/api/auth/register/verify",
      response,
      testEnv(),
      `challenge=${wrongKind}`,
    );
    expect(res.status).toBe(400);
    expect(await errType(res)).toBe("challenge_mismatch");
  });
});

// Regression for the production-only 500 (2026-08-24): over an https ORIGIN the
// challenge cookie is named `__Host-challenge`, and hono's cookie serializer
// THROWS when a `__Host-` cookie is written without `secure` — which is exactly
// what a deleteCookie({ path: "/" }) without `secure: true` does. Every unit
// test and local dev run used http (bare `challenge` name), so only production
// hit it: consumeChallenge crashed on its delete-before-validate step and every
// verify endpoint answered 500. These tests pin the https shape.
describe("challenge consumption over an https ORIGIN (production shape)", () => {
  const HTTPS_ENV = () =>
    testEnv({
      RP_ID: "kokemusu.shiraoka.workers.dev",
      ORIGIN: "https://kokemusu.shiraoka.workers.dev",
    });
  const httpsJson = (path: string, cookie?: string) =>
    app.request(
      path,
      {
        method: "POST",
        headers: {
          Origin: "https://kokemusu.shiraoka.workers.dev",
          "Content-Type": "application/json",
          ...(cookie === undefined ? {} : { Cookie: cookie }),
        },
        body: JSON.stringify({ response: { id: "some-credential-id" } }),
      },
      HTTPS_ENV(),
    );

  it("login/verify without a cookie is 400, not 500", async () => {
    const res = await httpsJson("/api/auth/login/verify");
    expect(res.status).toBe(400);
    expect(await errType(res)).toBe("challenge_mismatch");
  });

  it("register/verify with a wrong-kind __Host-challenge cookie is 400, not 500", async () => {
    const wrongKind = await sign(
      { challenge: "x", state: { kind: "authentication" }, aud: "kokemusu:challenge", exp: futureExp() },
      TEST_SECRET,
    );
    const res = await httpsJson("/api/auth/register/verify", `__Host-challenge=${wrongKind}`);
    expect(res.status).toBe(400);
    expect(await errType(res)).toBe("challenge_mismatch");
  });

  it("the consumed cookie is cleared with Secure + Path=/ (the __Host- contract)", async () => {
    const wrongKind = await sign(
      { challenge: "x", state: { kind: "authentication" }, aud: "kokemusu:challenge", exp: futureExp() },
      TEST_SECRET,
    );
    const res = await httpsJson("/api/auth/register/verify", `__Host-challenge=${wrongKind}`);
    const cleared = res.headers.getSetCookie().find((c) => c.startsWith("__Host-challenge="));
    expect(cleared).toBeDefined();
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("Secure");
    expect(cleared).toContain("Path=/");
  });
});

describe("session-guarded routes fail closed", () => {
  it.each([
    ["GET", "/api/auth/me"],
    ["GET", "/api/auth/credentials"],
    ["POST", "/api/auth/logout"],
    ["POST", "/api/auth/credentials/add/begin"],
    ["DELETE", "/api/auth/credentials/some-id"],
    // The protected catch-all guards every future /api route too.
    ["POST", "/api/posts"],
    ["GET", "/api/anything"],
  ])("%s %s -> 401 without a session cookie", async (method, path) => {
    const res = await app.request(
      path,
      { method, headers: { Origin: TEST_ORIGIN } },
      testEnv(),
    );
    expect(res.status).toBe(401);
    expect(await errType(res)).toBe("unauthorized");
  });

  it("a garbage session cookie is 401, not 500", async () => {
    const res = await app.request(
      "/api/auth/me",
      { headers: { Cookie: "session=not-a-jwt" } },
      testEnv(),
    );
    expect(res.status).toBe(401);
  });

  it("an unset SESSION_SECRET rejects every session before touching D1", async () => {
    const forged = await sign(
      { sid: "some-sid", aud: "kokemusu:session", exp: futureExp() },
      TEST_SECRET,
    );
    const res = await app.request(
      "/api/auth/me",
      { headers: { Cookie: `session=${forged}` } },
      testEnv({ SESSION_SECRET: undefined }),
    );
    expect(res.status).toBe(401);
  });

  it("a challenge-audience JWT cannot be used as a session", async () => {
    const forged = await sign(
      { sid: "some-sid", aud: "kokemusu:challenge", exp: futureExp() },
      TEST_SECRET,
    );
    const res = await app.request(
      "/api/auth/me",
      { headers: { Cookie: `session=${forged}` } },
      testEnv(),
    );
    expect(res.status).toBe(401);
  });
});

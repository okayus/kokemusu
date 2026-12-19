import { sign } from "hono/jwt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../index";
import { TEST_ORIGIN, testEnv } from "../test-support";
import { checkWorkerToken } from "./oidc";

// Only Cloudflare can sign for a real Worker, so e2e cannot walk the accepted
// path. Here the signer is a key pair of our own, served where Cloudflare's
// keys would be.

const ISSUER = `https://oidc.cloudflare.com/accounts/${"a".repeat(32)}`;
const SUBJECT = `worker:${"1".repeat(32)}`;
const WORKER = { issuer: ISSUER, subject: SUBJECT };

async function newSigner(kid: string) {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = async (key: CryptoKey) => ({
    ...((await crypto.subtle.exportKey("jwk", key)) as JsonWebKey),
    kid,
    alg: "ES256",
  });
  return { secret: await jwk(pair.privateKey), published: await jwk(pair.publicKey) };
}

const cloudflare = await newSigner("k1");

/** The claims of a token signed now, as a deployed Worker gets them; `over` is what a case changes. */
function claims(over: Record<string, unknown> = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: ISSUER,
    sub: SUBJECT,
    aud: TEST_ORIGIN,
    execution: "deployed",
    iat,
    nbf: iat,
    exp: iat + 300,
    ...over,
  };
}

function serveKeys(status = 200) {
  const fetched = vi.fn(() =>
    Promise.resolve(Response.json({ keys: [cloudflare.published] }, { status })),
  );
  vi.stubGlobal("fetch", fetched);
  return fetched;
}

const check = (token: string) => checkWorkerToken(token, WORKER, TEST_ORIGIN, Date.now());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("checkWorkerToken", () => {
  it("accepts a token signed for this Worker and this origin", async () => {
    const fetched = serveKeys();
    expect(await check(await sign(claims(), cloudflare.secret))).toBeNull();
    expect(fetched).toHaveBeenCalledExactlyOnceWith(
      `${ISSUER}/.well-known/jwks.json`,
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  // The signature holds in every one of these: the keys are shared by all accounts.
  it.each([
    [
      "the same Worker id in another account",
      { iss: ISSUER.replace(/a{32}/, "b".repeat(32)) },
      "JwtTokenIssuer",
    ],
    ["another Worker of the account", { sub: `worker:${"2".repeat(32)}` }, "another_subject"],
    ["a Preview of the Worker", { sub: `${SUBJECT}:preview:0a1b` }, "another_subject"],
    ["a token meant for another service", { aud: "https://other.example" }, "JwtTokenAudience"],
    ["an audience with a trailing slash", { aud: `${TEST_ORIGIN}/` }, "JwtTokenAudience"],
    ["a token that names no audience", { aud: undefined }, "JwtPayloadRequiresAud"],
    ["an execution other than deployed", { execution: "preview" }, "not_deployed"],
    ["a token past its five minutes", { nbf: 1, exp: 301 }, "expired"],
  ])("refuses %s", async (_, over, reason) => {
    serveKeys();
    expect(await check(await sign(claims(over), cloudflare.secret))).toBe(reason);
  });

  it("refuses a signature by another key, published or not", async () => {
    serveKeys();
    const impostor = await newSigner("k1");
    expect(await check(await sign(claims(), impostor.secret))).toBe("JwtTokenSignatureMismatched");
    const unknown = await newSigner("k2");
    expect(await check(await sign(claims(), unknown.secret))).toBe("JwtTokenInvalid");
  });

  it.each([
    ["RS256", "JwtAlgorithmNotAllowed"],
    ["HS256", "JwtSymmetricAlgorithmNotAllowed"],
  ])("refuses %s, whatever the signature", async (alg, reason) => {
    serveKeys();
    const [, payload, signature] = (await sign(claims(), cloudflare.secret)).split(".");
    const header = btoa(JSON.stringify({ alg, kid: "k1", typ: "JWT" })).replace(/=+$/, "");
    expect(await check(`${header}.${payload}.${signature}`)).toBe(reason);
  });

  it("throws when the keys cannot be had, rather than blame the token", async () => {
    serveKeys(503);
    const token = await sign(claims(), cloudflare.secret);
    await expect(check(token)).rejects.toThrow("503");
  });
});

describe("a Worker's token on /api", () => {
  /** A D1 holding one registered Worker, in the column order resolveWorkerToken selects. */
  function d1(scopes: string): D1Database {
    const row = ["sender-id", scopes, null, "garden-id", "管理人", null];
    const answer = (params: unknown[]) =>
      params[0] === ISSUER && params[1] === SUBJECT ? [row] : [];
    return {
      prepare: () => ({
        bind: (...params: unknown[]) => ({
          raw: () => Promise.resolve(answer(params)),
          run: () => Promise.resolve({ success: true }),
        }),
      }),
    } as unknown as D1Database;
  }

  const ask = async (method: string, path: string, token: string, DB?: D1Database) => {
    const headers = { Authorization: `Bearer ${token}` };
    const res = await app.request(path, { method, headers }, testEnv({ DB }));
    const json = (await res.json()) as { error?: { type: string } };
    return { status: res.status, json, type: json.error?.type };
  };

  it("acts as the 庭 the Worker is registered in, and only to post", async () => {
    serveKeys();
    const token = await sign(claims(), cloudflare.secret);
    const DB = d1('["post:write"]');

    const me = await ask("GET", "/api/auth/me", token, DB);
    expect(me.status).toBe(200);
    expect(me.json).toEqual({ id: "garden-id", displayName: "管理人", operator: true });
    // Past the gates: what stops it is the harness's missing BODY_KEY.
    expect((await ask("POST", "/api/posts", token, DB)).type).toBe("encryption_not_configured");
    for (const [method, path] of [
      ["GET", "/api/posts"],
      ["GET", "/api/stats/heatmap"],
      ["POST", "/api/tokens"],
      ["POST", "/api/senders"],
    ] as const) {
      expect((await ask(method, path, token, DB)).type, `${method} ${path}`).toBe("session_required");
    }
  });

  it("needs the grant like a PAT does", async () => {
    serveKeys();
    const token = await sign(claims(), cloudflare.secret);
    expect((await ask("POST", "/api/posts", token, d1("[]"))).type).toBe("insufficient_scope");
  });

  it("is a plain 401 when refused, with the reason but not the token in the log", async () => {
    const fetched = serveKeys();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const DB = d1('["post:write"]');

    const misaddressed = await sign(claims({ aud: "https://other.example" }), cloudflare.secret);
    expect(await ask("GET", "/api/auth/me", misaddressed, DB)).toMatchObject({
      status: 401,
      type: "unauthorized",
    });
    expect(fetched).toHaveBeenCalledOnce();

    // Nobody registered this one, so its keys are not even fetched.
    const stranger = await sign(claims({ sub: `worker:${"2".repeat(32)}` }), cloudflare.secret);
    expect((await ask("GET", "/api/auth/me", stranger, DB)).status).toBe(401);
    expect(fetched).toHaveBeenCalledOnce();

    expect(warned.mock.calls).toEqual([
      ["worker token refused: JwtTokenAudience"],
      ["worker token refused: not_registered"],
    ]);
  });

  it("is a 500 when Cloudflare's keys cannot be had", async () => {
    serveKeys(503);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const token = await sign(claims(), cloudflare.secret);
    expect((await ask("GET", "/api/auth/me", token, d1("[]"))).type).toBe("internal");
  });

  // testEnv has no D1 unless given one, so reaching it would be a 500.
  it.each([
    ["not a JWT", () => Promise.resolve("junk")],
    ["three parts of nothing", () => Promise.resolve("a.b.c")],
    ["a payload that is no object", () => Promise.resolve(`e30.${btoa("null")}.x`)],
    [
      "an issuer that is not Cloudflare",
      () => sign(claims({ iss: "https://evil.example" }), cloudflare.secret),
    ],
    ["a Preview", () => sign(claims({ sub: `${SUBJECT}:preview:0a1b` }), cloudflare.secret)],
  ])("dies before D1 when it is %s", async (_, token) => {
    expect((await ask("GET", "/api/auth/me", await token())).status).toBe(401);
  });
});

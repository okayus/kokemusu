import { sign } from "hono/jwt";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GRANT_IDLE_SECONDS } from "../core/grant";
import { app } from "../index";
import {
  authorizeQuery,
  memoryKv,
  TEST_CALLBACK,
  TEST_ORIGIN,
  TEST_SECRET,
  TEST_VERIFIER,
  testCtx,
  testEnv,
} from "../test-support";
import type { Bindings } from "../types";
import { createAgentSchema } from "./agents";
import { grantSchema } from "./grants";

// The consent, over a KV in memory. e2e walks it in a browser with a Client ID
// issued here (e2e/mcp.spec.ts); an エージェント that publishes its own needs https
// and the network, so the document behind it is stubbed here.

const GARDEN = "garden-id";
const CLIENT_ID = "https://agent.example/oauth/client.json";

/** The 管理人, signed in: a cookie, and a D1 that answers with its session alone. */
async function signedIn() {
  const exp = Math.floor(Date.now() / 1000) + 30 * 86_400;
  const token = await sign({ sid: "sid", aud: "kokemusu:session", exp }, TEST_SECRET);
  const row = ["sid", exp * 1000, GARDEN, "管理人", null];
  const DB = {
    prepare: () => ({ bind: () => ({ raw: () => Promise.resolve([row]) }) }),
  } as unknown as D1Database;
  const { kv } = memoryKv();
  return { cookie: `session=${token}`, env: testEnv({ DB, OAUTH_KV: kv }) };
}

type Operator = Awaited<ReturnType<typeof signedIn>>;

async function ask<T>({ cookie, env }: Operator, method: string, path: string, body?: unknown) {
  const res = await app.request(
    `${TEST_ORIGIN}${path}`,
    {
      method,
      headers: { Cookie: cookie, Origin: TEST_ORIGIN, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
  return { status: res.status, json: (await res.json()) as T };
}

/** Serve the document an エージェント publishes as its Client ID. */
function publish(status = 200) {
  const document = {
    client_id: CLIENT_ID,
    client_name: "Agent",
    redirect_uris: [TEST_CALLBACK],
    token_endpoint_auth_method: "none",
  };
  const fetched = vi.fn(() => Promise.resolve(Response.json(document, { status })));
  vi.stubGlobal("fetch", fetched);
  return fetched;
}

const exchange = (env: Bindings, code: string) =>
  app.request(
    `${TEST_ORIGIN}/oauth/token`,
    {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        code,
        code_verifier: TEST_VERIFIER,
        redirect_uri: TEST_CALLBACK,
      }),
    },
    env,
    testCtx,
  );

type Refused = { error: { type: string; message?: string } };
type Listed = { id: string; agent: object; scopes: string[]; expiresAt: number | null }[];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("許可 and Client IDs sit behind the session gate", () => {
  it.each([
    ["GET", "/api/grants"],
    ["POST", "/api/grants"],
    ["POST", "/api/grants/request"],
    ["DELETE", "/api/grants/some-id"],
    ["GET", "/api/agents"],
    ["POST", "/api/agents"],
    ["DELETE", "/api/agents/some-id"],
  ])("%s %s without a session is 401", async (method, path) => {
    const res = await app.request(path, { method, headers: { Origin: TEST_ORIGIN } }, testEnv());
    expect(res.status).toBe(401);
  });

  it("fetches no Client ID for a visitor without one", async () => {
    const fetched = publish();
    const body = JSON.stringify({ query: await authorizeQuery(CLIENT_ID) });
    const headers = { Origin: TEST_ORIGIN, "Content-Type": "application/json" };
    const res = await app.request("/api/grants/request", { method: "POST", headers, body }, testEnv());
    expect(res.status).toBe(401);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("a 許可", () => {
  it("goes from being asked for to being taken back", async () => {
    publish();
    const operator = await signedIn();
    const query = await authorizeQuery(CLIENT_ID, { scope: "post:edit post:read openid" });

    const asked = await ask<{ refuseTo: string }>(operator, "POST", "/api/grants/request", { query });
    const agent = {
      name: "Agent",
      domain: "agent.example",
      redirectHost: "localhost",
      local: true,
    };
    expect(asked.json).toMatchObject({ agent, requested: ["post:read", "post:edit"] });
    const refusal = new URL(asked.json.refuseTo);
    expect(refusal.origin + refusal.pathname).toBe(TEST_CALLBACK);
    expect(refusal.searchParams.get("error")).toBe("access_denied");
    expect(refusal.searchParams.get("state")).toBe("state-1");

    // What the 管理人 chose, not what was asked for.
    const given = await ask<{ redirectTo: string }>(operator, "POST", "/api/grants", {
      query,
      scopes: ["post:write"],
    });
    expect(given.status).toBe(201);
    const redirect = new URL(given.json.redirectTo).searchParams;
    expect(redirect.get("state")).toBe("state-1");
    const list = async () => (await ask<Listed>(operator, "GET", "/api/grants")).json;
    expect(await list()).toMatchObject([
      { clientId: CLIENT_ID, agent, scopes: ["post:write"], expiresAt: null },
    ]);

    const bought = await exchange(operator.env, redirect.get("code") ?? "");
    expect(await bought.json()).toMatchObject({ scope: "post:write" });
    const [grant] = await list();
    const idle = GRANT_IDLE_SECONDS * 1000;
    expect(Math.abs((grant?.expiresAt ?? 0) - Date.now() - idle)).toBeLessThan(60_000);

    expect((await ask(operator, "DELETE", `/api/grants/${grant?.id}`)).status).toBe(200);
    expect(await list()).toEqual([]);
  });

  it("is not given to a visit nobody asked for", async () => {
    const operator = await signedIn();
    const visit = await ask<Refused>(operator, "POST", "/api/grants/request", { query: "" });
    expect([visit.status, visit.json.error.type]).toEqual([400, "agent_request_invalid"]);
  });

  it.each<[string, Record<string, string>]>([
    ["no Client ID", { client_id: "" }],
    ["a Client ID never issued", { client_id: "unknown" }],
    ["a place to go back to that is not the エージェント's", { redirect_uri: "https://evil.example/" }],
    ["no PKCE", { code_challenge: "", code_challenge_method: "" }],
    ["PKCE in the clear", { code_challenge_method: "plain" }],
    ["another resource", { resource: `${TEST_ORIGIN}/api` }],
  ])("is not given to a request with %s", async (_, over) => {
    publish();
    const operator = await signedIn();
    const query = await authorizeQuery(CLIENT_ID, over);
    for (const [path, body] of [
      ["/api/grants/request", { query }],
      ["/api/grants", { query, scopes: ["post:read"] }],
    ] as const) {
      const { status, json } = await ask<Refused>(operator, "POST", path, body);
      expect([status, json.error.type], path).toEqual([400, "agent_request_invalid"]);
    }
  });

  it("is not given while the エージェント's document cannot be had", async () => {
    publish(404);
    const query = await authorizeQuery(CLIENT_ID);
    const { status, json } = await ask<Refused>(await signedIn(), "POST", "/api/grants/request", {
      query,
    });
    expect([status, json.error.type]).toEqual([502, "agent_unreachable"]);
    expect(json.error.message).toContain("404");
  });

  it("covers something, and nothing 苔むす does not know", () => {
    const query = "?client_id=x";
    expect(grantSchema.safeParse({ query, scopes: ["post:read"] }).success).toBe(true);
    expect(grantSchema.safeParse({ query, scopes: [] }).success).toBe(false);
    expect(grantSchema.safeParse({ query, scopes: ["post:delete"] }).success).toBe(false);
  });
});

describe("a Client ID issued here", () => {
  it("names an エージェント until it is deleted, its 許可 with it", async () => {
    const operator = await signedIn();
    const issued = await ask<{ id: string }>(operator, "POST", "/api/agents", {
      name: " Agent ",
      redirectUri: TEST_CALLBACK,
    });
    expect(issued.status).toBe(201);
    expect(issued.json).toMatchObject({ name: "Agent", redirectUri: TEST_CALLBACK });
    const agents = async () => (await ask(operator, "GET", "/api/agents")).json;
    expect(await agents()).toEqual([issued.json]);

    // A program on the 管理人's machine picks its port as it starts.
    const redirect_uri = TEST_CALLBACK.replace("localhost", "localhost:7777");
    const query = await authorizeQuery(issued.json.id, { redirect_uri });
    const asked = await ask(operator, "POST", "/api/grants/request", { query });
    expect(asked.json).toMatchObject({ agent: { name: "Agent", domain: null, local: true } });
    await ask(operator, "POST", "/api/grants", { query, scopes: ["post:read"] });
    const grants = async () => (await ask<Listed>(operator, "GET", "/api/grants")).json;
    expect(await grants()).toHaveLength(1);

    expect((await ask(operator, "DELETE", `/api/agents/${issued.json.id}`)).status).toBe(200);
    expect(await agents()).toEqual([]);
    expect(await grants()).toEqual([]);
  });

  it("cannot be deleted for an エージェント that publishes its own", async () => {
    const path = `/api/agents/${encodeURIComponent(CLIENT_ID)}`;
    expect((await ask(await signedIn(), "DELETE", path)).status).toBe(400);
  });

  it.each([
    ["a blank name", { name: "  " }],
    ["an oversized name", { name: "x".repeat(101) }],
    ["a place to go back to that is not https", { redirectUri: "http://agent.example/callback" }],
  ])("is not issued for %s", (_, over) => {
    const agent = { name: "Agent", redirectUri: TEST_CALLBACK, ...over };
    expect(createAgentSchema.safeParse(agent).success).toBe(false);
  });
});

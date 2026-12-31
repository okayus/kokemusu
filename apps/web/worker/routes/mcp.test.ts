import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GRANT_SCOPES, type GrantScope } from "../core/grant";
import { app } from "../index";
import { oauthApi } from "../lib/oauth";
import {
  authorizeQuery,
  memoryKv,
  TEST_CALLBACK,
  TEST_ORIGIN,
  TEST_VERIFIER,
  testCtx,
  testEnv,
} from "../test-support";
import type { Bindings } from "../types";

// From a code to a tool, over a KV in memory. The consent that leads to a code
// is grants.test.ts's; what the tools do to real rows, e2e/mcp.spec.ts's.

const GARDEN = "garden-id";
const REVISION = "2026-07-28";

/** A D1 that knows the 管理人's 庭, or no longer does, and fails on anything else. */
const d1 = (known = true) =>
  ({
    prepare: (sql: string) => ({
      bind: () => ({
        raw: () =>
          sql.includes('"user"."invited_at" is null')
            ? Promise.resolve(known ? [[GARDEN]] : [])
            : Promise.reject(new Error(sql)),
      }),
    }),
  }) as unknown as D1Database;

function world() {
  const { kv, entries } = memoryKv();
  return { env: testEnv({ OAUTH_KV: kv, DB: d1(), BODY_KEY: btoa("k".repeat(32)) }), entries };
}

const get = (path: string) => app.request(`${TEST_ORIGIN}${path}`, {}, testEnv(), testCtx);

/** A Client ID, and a code for a new 許可 of it. */
async function newGrant(env: Bindings, scope: readonly GrantScope[] = GRANT_SCOPES) {
  const oauth = oauthApi(env);
  const { clientId } = await oauth.createClient({
    clientName: "agent",
    redirectUris: [TEST_CALLBACK],
    tokenEndpointAuthMethod: "none",
  });
  const request = await oauth.parseAuthRequest(
    new Request(`${TEST_ORIGIN}/authorize${await authorizeQuery(clientId)}`),
  );
  const { redirectTo } = await oauth.completeAuthorization({
    request,
    userId: GARDEN,
    scope: [...scope],
    metadata: {},
    props: {},
  });
  return { clientId, code: new URL(redirectTo).searchParams.get("code") ?? "" };
}

const askToken = (env: Bindings, form: Record<string, string>) =>
  app.request(
    `${TEST_ORIGIN}/oauth/token`,
    { method: "POST", body: new URLSearchParams(form) },
    env,
    testCtx,
  );

const codeForm = ({ clientId, code }: { clientId: string; code: string }) => ({
  grant_type: "authorization_code",
  client_id: clientId,
  code,
  code_verifier: TEST_VERIFIER,
  redirect_uri: TEST_CALLBACK,
});

type Tokens = { access_token: string; refresh_token: string; scope: string };

async function tokensOf(res: Response): Promise<Tokens> {
  expect(res.status).toBe(200);
  return (await res.json()) as Tokens;
}

const newTokens = async (env: Bindings, scope?: readonly GrantScope[]) =>
  tokensOf(await askToken(env, codeForm(await newGrant(env, scope))));

type Tool = { name: string; inputSchema: { properties?: Record<string, { description?: string }> } };
type Answer = {
  result?: { tools?: Tool[]; isError?: boolean; content?: { text: string }[] };
  error?: { message: string };
};

/** One request of the current revision, or without its envelope, as a client of 2025 sends it. */
async function rpc(
  env: Bindings,
  token: string,
  method: string,
  params: { name?: string; arguments?: object } = {},
  revision: string | null = REVISION,
) {
  const res = await app.request(
    `${TEST_ORIGIN}/mcp`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(revision === null ? {} : { "MCP-Protocol-Version": revision, "Mcp-Method": method }),
        ...(params.name === undefined ? {} : { "Mcp-Name": params.name }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params:
          revision === null
            ? params
            : {
                ...params,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": revision,
                  "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              },
      }),
    },
    env,
    testCtx,
  );
  const text = await res.text();
  // Whole, or as the one event of a stream.
  const json = /^data: (\{.*)$/m.exec(text)?.[1] ?? text;
  return { status: res.status, answer: (json === "" ? {} : JSON.parse(json)) as Answer };
}

const toolsOf = async (env: Bindings, token: string) =>
  (await rpc(env, token, "tools/list")).answer.result?.tools ?? [];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the documents that lead to /mcp", () => {
  it("name 苔むす as the authorization server of its own /mcp, with no open registration", async () => {
    const resource = await get("/.well-known/oauth-protected-resource/mcp");
    expect(await resource.json()).toMatchObject({
      resource: `${TEST_ORIGIN}/mcp`,
      authorization_servers: [TEST_ORIGIN],
    });
    const metadata = await (await get("/.well-known/oauth-authorization-server")).json();
    expect(metadata).toMatchObject({
      issuer: TEST_ORIGIN,
      authorization_endpoint: `${TEST_ORIGIN}/authorize`,
      token_endpoint: `${TEST_ORIGIN}/oauth/token`,
      scopes_supported: GRANT_SCOPES,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
    });
    expect(metadata).not.toHaveProperty("registration_endpoint");
  });

  it.each([
    "/.well-known/openid-configuration",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/api/posts",
  ])("%s is a 404, not the SPA", async (path) => {
    expect((await get(path)).status).toBe(404);
  });
});

describe("/oauth/token", () => {
  it("neither fetches nor writes for one who holds nothing 苔むす issued", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const { env, entries } = world();
    const { code } = await newGrant(env);
    const before = new Map(entries);
    const client_id = "https://evil.example/client.json";
    const guess = `${code.slice(0, code.lastIndexOf(":"))}:${"x".repeat(32)}`;

    const refused = async (form: Record<string, string>) => {
      const res = await askToken(env, { client_id, ...form });
      return [res.status, await res.text()];
    };
    const invalid = (error: string) => [400, JSON.stringify({ error })];
    expect(await refused({ grant_type: "authorization_code" })).toEqual(invalid("invalid_request"));
    expect(await refused({ grant_type: "authorization_code", code: "junk" })).toEqual(
      invalid("invalid_grant"),
    );
    expect(await refused({ grant_type: "authorization_code", code: guess })).toEqual(
      invalid("invalid_grant"),
    );
    expect(await refused({ grant_type: "refresh_token", refresh_token: guess })).toEqual(
      invalid("invalid_grant"),
    );
    expect(await refused({ token: guess })).toEqual([200, ""]);

    expect(fetched).not.toHaveBeenCalled();
    expect(entries).toEqual(before);
  });

  it("refuses a code under another Client ID, and still honours it under its own", async () => {
    const { env } = world();
    const grant = await newGrant(env);
    const { clientId } = await newGrant(env);
    const stolen = await askToken(env, { ...codeForm(grant), client_id: clientId });
    expect(stolen.status).toBe(400);
    expect((await askToken(env, codeForm(grant))).status).toBe(200);
  });

  it("refuses a code without the PKCE verifier", async () => {
    const { env } = world();
    const form = codeForm(await newGrant(env));
    expect((await askToken(env, { ...form, code_verifier: "w".repeat(43) })).status).toBe(400);
  });

  it("gives another token for a refresh token, with no Client ID named", async () => {
    const { env } = world();
    const { access_token, refresh_token } = await newTokens(env, ["post:read"]);
    const next = await tokensOf(await askToken(env, { grant_type: "refresh_token", refresh_token }));
    expect(next.access_token).not.toBe(access_token);
    expect(next.scope).toBe("post:read");
    expect((await rpc(env, next.access_token, "tools/list")).status).toBe(200);
  });

  it("takes the 許可 back when its code is used twice", async () => {
    const { env } = world();
    const form = codeForm(await newGrant(env));
    const { access_token } = await tokensOf(await askToken(env, form));
    expect((await askToken(env, form)).status).toBe(400);
    expect((await rpc(env, access_token, "tools/list")).status).toBe(401);
  });

  // bodyLimit reads the first itself, and leaves the second to be read.
  it.each([{}, { "Content-Length": "500" }])(
    "refuses a body that breaks off, and logs no error: %j",
    async (headers) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const body = new ReadableStream({ pull: (stream) => stream.error(new Error("lost")) });
      const init = { method: "POST", headers, body, duplex: "half" };
      const res = await app.request(`${TEST_ORIGIN}/oauth/token`, init, testEnv(), testCtx);
      expect(res.status).toBe(400);
      expect(logged).not.toHaveBeenCalled();
    },
  );

  it("refuses a body over the limit", async () => {
    expect((await askToken(testEnv(), { code: "x".repeat(16 * 1024) })).status).toBe(413);
  });

  it("lets an エージェント give its token up", async () => {
    const { env } = world();
    const { access_token } = await newTokens(env);
    expect((await askToken(env, { token: access_token })).status).toBe(200);
    expect((await rpc(env, access_token, "tools/list")).status).toBe(401);
  });
});

describe("/mcp", () => {
  it("answers a request without a token with where to get one", async () => {
    const res = await app.request(`${TEST_ORIGIN}/mcp`, { method: "POST" }, testEnv(), testCtx);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain(
      `resource_metadata="${TEST_ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  // testEnv has neither KV nor D1: reaching one would be a 503.
  it.each(["kokemusu_pat_wellformed", "junk"])("refuses %s unread", async (token) => {
    expect((await rpc(testEnv(), token, "tools/list")).status).toBe(401);
  });

  it("refuses another site's page", async () => {
    const headers = { Origin: "https://evil.example" };
    const res = await app.request(`${TEST_ORIGIN}/mcp`, { method: "POST", headers }, testEnv(), testCtx);
    expect(res.status).toBe(403);
  });

  it.each<[GrantScope[], string[]]>([
    [["post:read"], ["list_posts", "get_post", "list_tags"]],
    [["post:write"], ["create_post"]],
    [["post:edit"], ["edit_post"]],
    [["post:read", "post:edit"], ["list_posts", "get_post", "list_tags", "edit_post"]],
  ])("offers with %j the tools %j and no other", async (scope, names) => {
    const { env } = world();
    const { access_token } = await newTokens(env, scope);
    expect((await toolsOf(env, access_token)).map((t) => t.name)).toEqual(names);
  });

  it("refuses to call a tool the 許可 does not cover", async () => {
    const { env } = world();
    const { access_token } = await newTokens(env, ["post:write"]);
    const { answer } = await rpc(env, access_token, "tools/call", { name: "list_tags", arguments: {} });
    expect(answer.error?.message).toBe("Tool list_tags not found");
  });

  it("says what every field of every tool means", async () => {
    const { env } = world();
    const { access_token } = await newTokens(env);
    const fields = (await toolsOf(env, access_token)).flatMap(({ name, inputSchema }) =>
      Object.entries(inputSchema.properties ?? {}).map(([field, { description }]) => ({
        field: `${name}.${field}`,
        description,
      })),
    );
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.filter((f) => !f.description)).toEqual([]);
  });

  it("refuses an edit that names nothing to change", async () => {
    const { env } = world();
    const { access_token } = await newTokens(env);
    const { answer } = await rpc(env, access_token, "tools/call", {
      name: "edit_post",
      arguments: { id: "p1", updatedAt: 1 },
    });
    expect(answer.result?.isError).toBe(true);
    expect(answer.result?.content?.[0]?.text).toContain("変える項目が無い");
  });

  it("keeps what failed inside to its own log", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { env } = world();
    const { access_token } = await newTokens(env);
    const { answer } = await rpc(env, access_token, "tools/call", { name: "list_tags", arguments: {} });
    expect(answer.result?.isError).toBe(true);
    expect(answer.result?.content?.[0]?.text).not.toMatch(/select/i);
    expect(logged).toHaveBeenCalledOnce();
  });

  it("serves a client of the 2025 revisions, which sends no envelope", async () => {
    const { env } = world();
    const { access_token } = await newTokens(env, ["post:write"]);
    const { answer } = await rpc(env, access_token, "tools/list", {}, null);
    expect(answer.result?.tools?.map((t) => t.name)).toEqual(["create_post"]);
  });

  it("closes once the 許可 is taken back, to a token KV did not list yet as well", async () => {
    const { env, entries } = world();
    const { access_token } = await newTokens(env);
    const [grant] = (await oauthApi(env).listUserGrants(GARDEN)).items;
    const list = () => Promise.resolve({ keys: [], list_complete: true });
    const OAUTH_KV = { ...env.OAUTH_KV, list } as unknown as KVNamespace;
    await oauthApi({ ...env, OAUTH_KV }).revokeGrant(grant?.id ?? "", GARDEN);
    expect([...entries.keys()].filter((key) => key.startsWith("token:"))).toHaveLength(1);
    expect((await rpc(env, access_token, "tools/list")).status).toBe(401);
  });

  it("closes once the 庭 is no longer there as the 管理人's", async () => {
    const { env } = world();
    const { access_token } = await newTokens(env);
    expect((await rpc({ ...env, DB: d1(false) }, access_token, "tools/list")).status).toBe(401);
  });

  it("opens nothing under /api", async () => {
    const { env } = world();
    const { access_token } = await newTokens(env);
    for (const path of ["/api/auth/me", "/api/posts"]) {
      const res = await app.request(
        `${TEST_ORIGIN}${path}`,
        { headers: { Authorization: `Bearer ${access_token}` } },
        env,
      );
      expect(res.status, path).toBe(401);
    }
  });
});

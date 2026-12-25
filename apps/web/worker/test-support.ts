import { toBase64Url } from "./lib/base64url";
import type { Bindings } from "./types";

// ≥ 32 chars so getSessionSecret accepts it.
export const TEST_SECRET = "unit-test-session-secret-0123456789abcdef";

export const TEST_ORIGIN = "http://localhost:5273";

// `Bindings[K] | undefined` (not Partial) so a test can explicitly UNSET an
// optional binding: `testEnv({ SESSION_SECRET: undefined })`.
type EnvOverrides = { [K in keyof Bindings]?: Bindings[K] | undefined };

/**
 * Bindings for Node unit tests. DB and OAUTH_KV are absent on purpose — a test
 * that reaches D1 or KV must fail loudly here; DB-backed flows belong to e2e
 * (PR6) and the production verification, and a test that means to reach KV
 * brings its own (memoryKv). ASSETS is a stub SPA response for fallback tests.
 */
export function testEnv(overrides: EnvOverrides = {}): Bindings {
  const base: Bindings = {
    DB: undefined as unknown as D1Database,
    OAUTH_KV: undefined as unknown as KVNamespace,
    ASSETS: {
      fetch: () =>
        Promise.resolve(
          new Response("<!doctype html><html><body>spa</body></html>", {
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        ),
    } as unknown as Fetcher,
    RP_ID: "localhost",
    ORIGIN: TEST_ORIGIN,
    SESSION_SECRET: TEST_SECRET,
  };
  return { ...base, ...overrides } as Bindings;
}

/** What the OAuth library asks of KV, in memory. `entries` is what it holds; no TTL runs out. */
export function memoryKv() {
  const entries = new Map<string, { value: string; metadata: unknown }>();
  const kv = {
    get: (key: string, options?: { type: "json" }) => {
      const value = entries.get(key)?.value ?? null;
      return Promise.resolve(value !== null && options?.type === "json" ? JSON.parse(value) : value);
    },
    put: (key: string, value: string, options?: { metadata?: unknown }) => {
      entries.set(key, { value, metadata: options?.metadata ?? null });
      return Promise.resolve();
    },
    delete: (key: string) => {
      entries.delete(key);
      return Promise.resolve();
    },
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve({
        keys: [...entries]
          .filter(([name]) => name.startsWith(prefix))
          .map(([name, { metadata }]) => ({ name, metadata })),
        list_complete: true,
      }),
  };
  return { kv: kv as unknown as KVNamespace, entries };
}

/** What a request to the OAuth routes runs in: app.request gives none of its own. */
export const testCtx = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

export const TEST_CALLBACK = "http://localhost/oauth/callback";
export const TEST_VERIFIER = "v".repeat(43);

/** The query an エージェント opens /authorize with; TEST_VERIFIER answers its PKCE challenge. */
export async function authorizeQuery(clientId: string, over: Record<string, string> = {}) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(TEST_VERIFIER));
  return `?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: TEST_CALLBACK,
    code_challenge: toBase64Url(new Uint8Array(digest)),
    code_challenge_method: "S256",
    state: "state-1",
    ...over,
  })}`;
}

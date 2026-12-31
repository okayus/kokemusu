// An エージェント's way in (ADR-0013), all of it outside /api: /mcp, the token
// endpoint, and the two documents that lead to them. No cookie is read here, and
// no token issued here opens anything but /mcp. Where the 管理人 grants is the
// SPA's /authorize (routes/grants.ts).

import { OAuthResourceServer } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler, originValidationResponse } from "@modelcontextprotocol/server";
import { and, eq, isNull } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { grantRefOf, grantScopes } from "../core/grant";
import { createDb } from "../db";
import { user } from "../db/schema";
import { fail } from "../lib/errors";
import { authorizationServer, grantRecord, mcpUrl } from "../lib/oauth";
import { toolServer, type Grantee } from "../mcp/tools";
import { noStore } from "../middleware/no-store";
import { apiRateLimit } from "../middleware/rate-limit";
import { tokenGate } from "../middleware/token-gate";
import type { Bindings, Env } from "../types";

/** The longest 本文 with every character escaped, its 石, and room to spare. */
const MAX_CALL_BYTES = 256 * 1024;
const MAX_TOKEN_REQUEST_BYTES = 16 * 1024;

type Held = Pick<Grantee, "userId" | "scopes">;

/**
 * The 許可 an access token stands for, or null. The library goes by the token's
 * own record, and that can outlive the 許可: taking one back finds its tokens by
 * a KV list, which misses what was issued in the last minute or so. So the 許可
 * must be there as well. That its 庭 is there and is the 管理人's is read on every
 * call, as for a PAT, not assumed from when it was granted.
 */
async function heldBy(env: Bindings, token: string) {
  // Junk costs no read of KV.
  const ref = grantRefOf(token);
  if (ref === null) return null;
  const valid = await authorizationServer(env).validateToken(mcpUrl(env.ORIGIN), token, env);
  if (valid === null || (await grantRecord(env.OAUTH_KV, ref)) === null) return null;
  const { userId, scope, audience, expiresAt } = valid;
  const [garden] = await createDb(env.DB)
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.id, userId), isNull(user.invitedAt)))
    .limit(1);
  if (garden === undefined) return null;
  return { audience, expiresAt, props: { userId, scopes: grantScopes(scope) } };
}

const resourceServer = ({ ORIGIN }: Bindings) =>
  new OAuthResourceServer<Bindings, Held>({
    resourceMetadata: {
      resource: mcpUrl(ORIGIN),
      authorization_servers: [ORIGIN],
      resource_name: "苔むす",
    },
    validateToken: (env) => (_resource, token) =>
      heldBy(env, token).catch((e: unknown) => {
        // The library makes a bare 503 of it.
        console.error(e);
        throw e;
      }),
    handler: {
      fetch: (request, env, { props }) =>
        createMcpHandler(() => toolServer({ env, ...props }), {
          maxRequestBodySize: MAX_CALL_BYTES,
          // A SyntaxError quotes the body it could not read.
          onerror: (e) => console.warn(`mcp refused: ${e.name === "SyntaxError" ? e.name : e.message}`),
        }).fetch(request),
    },
  });

/**
 * Reads the body while nothing of ours can fail: one that breaks off is its
 * sender's doing, and app.onError would log it as an error of 苔むす.
 */
const readTokenRequest = createMiddleware<Env>(async (c, next) => {
  const refuse = (status: 400 | 413) => c.json({ error: "invalid_request" }, status);
  const limit = bodyLimit({ maxSize: MAX_TOKEN_REQUEST_BYTES, onError: () => refuse(413) });
  const refused = await limit(c, async () => void (await c.req.text())).catch(() => refuse(400));
  return refused ?? next();
});

/** Hand a request to either half of the library as it came. */
const serve =
  (server: (env: Bindings) => Pick<OAuthResourceServer<Bindings>, "fetch">) => (c: Context<Env>) =>
    server(c.env).fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext);

export const mcpRoutes = new Hono<Env>()
  .all("/.well-known/oauth-authorization-server", serve(authorizationServer))
  .all("/.well-known/oauth-protected-resource/*", serve(resourceServer))
  // What is not there is a 404: an エージェント looking around for a document
  // would take the SPA's index.html for one.
  .all("/.well-known/*", (c) => fail(c, "not_found"))
  .all(
    "/oauth/token",
    noStore,
    apiRateLimit,
    readTokenRequest,
    tokenGate,
    serve(authorizationServer),
  )
  .all("/mcp", noStore, apiRateLimit, (c) => {
    // Another site's page may not speak MCP here, whatever it holds. An エージェント
    // is no page and sends no Origin.
    const { hostname } = new URL(c.env.ORIGIN);
    return originValidationResponse(c.req.raw, [hostname]) ?? serve(resourceServer)(c);
  });

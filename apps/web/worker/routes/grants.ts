import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type GrantSummary,
} from "@cloudflare/workers-oauth-provider";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { GRANT_SCOPES, grantScopes } from "../core/grant";
import { fail } from "../lib/errors";
import { oauthApi } from "../lib/oauth";
import { requireOperator, requireSession } from "../middleware/auth";
import type { Env } from "../types";

/**
 * The query string an エージェント sent the 管理人 to /authorize with, as the SPA
 * found it. Every step reads it anew, so nothing is kept between them and
 * nothing it says has to be trusted.
 */
const requestSchema = z.object({ query: z.string().max(8_192) });

export const grantSchema = requestSchema.extend({
  scopes: z.array(z.enum(GRANT_SCOPES)).min(1),
});

const grantIdSchema = z.string().regex(/^[\w-]{1,64}$/);

/** An エージェント as the 管理人 is shown it, when it asks and in the list afterwards. */
type Agent = {
  name: string;
  /** Whose Client ID it is, proven by the document behind it. Null for one issued here (agents.ts). */
  domain: string | null;
  /** Where its token goes. */
  redirectHost: string;
  /** That is the 管理人's own machine: any program there can claim to be this エージェント. */
  local: boolean;
};

const MAX_NAME_CHARS = 100;

/** Who asks, and for what. Throws what `refusal` answers. */
async function readRequest(c: Context<Env>, query: string) {
  const url = new URL("/authorize", c.env.ORIGIN);
  url.search = query;
  const oauth = oauthApi(c.env);
  const request = await oauth.parseAuthRequest(new Request(url));
  const { clientName, clientDomain, redirectHost, redirectIsLoopback } =
    await oauth.describeConsent(request);
  const agent: Agent = {
    name: clientName.slice(0, MAX_NAME_CHARS),
    domain: clientDomain ?? null,
    redirectHost,
    local: redirectIsLoopback,
  };
  return { oauth, request, agent };
}

function refusal(c: Context<Env>, e: unknown) {
  if (e instanceof CimdFetchError) return fail(c, "agent_unreachable", e.detail);
  if (e instanceof AuthorizationError) return fail(c, "agent_request_invalid", e.description);
  throw e;
}

const toSummary = (grant: GrantSummary) => ({
  id: grant.id,
  clientId: grant.clientId,
  agent: grant.metadata as Agent,
  scopes: grantScopes(grant.scope),
  createdAt: grant.createdAt * 1000,
  /** When it ends unless used before; null while the エージェント has yet to pick it up. */
  expiresAt: grant.expiresAt === undefined ? null : grant.expiresAt * 1000,
});

// 許可 (features.md §9, ADR-0013): asking for one, giving it, the list, taking it
// back. The 管理人's 庭 only, like the PATs next door, and by session: no
// credential may widen what another can do.
export const grantRoutes = new Hono<Env>()
  .use("*", requireSession, requireOperator)
  .get("/", async (c) => {
    const { items } = await oauthApi(c.env).listUserGrants(c.get("userId"));
    return c.json(items.map(toSummary).sort((a, b) => b.createdAt - a.createdAt));
  })
  // ------------------------------------------------------- what the consent screen shows
  .post("/request", async (c) => {
    const parsed = requestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, "validation_error");
    try {
      const { request, agent } = await readRequest(c, parsed.data.query);
      return c.json({
        agent,
        requested: grantScopes(request.scope),
        refuseTo: authorizationErrorRedirect(request, "access_denied"),
      });
    } catch (e) {
      return refusal(c, e);
    }
  })
  // ------------------------------------------------------------------------------- give
  .post("/", async (c) => {
    const parsed = grantSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, "validation_error");
    try {
      const { oauth, request, agent } = await readRequest(c, parsed.data.query);
      const { redirectTo } = await oauth.completeAuthorization({
        request,
        userId: c.get("userId"),
        scope: grantScopes(parsed.data.scopes),
        metadata: agent,
        props: {},
        // One Client ID serves every machine its エージェント runs on, and each has
        // a 許可 of its own.
        revokeExistingGrants: false,
      });
      return c.json({ redirectTo }, 201);
    } catch (e) {
      return refusal(c, e);
    }
  })
  // -------------------------------------------------------------------------- take back
  .delete("/:id", async (c) => {
    const id = grantIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return fail(c, "validation_error");
    // One already gone is a success, not a 404: KV may list it for a minute yet.
    await oauthApi(c.env).revokeGrant(id.data, c.get("userId"));
    return c.json({});
  });

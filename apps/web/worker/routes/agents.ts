import type { ClientInfo } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { z } from "zod";
import { isRedirectUri } from "../core/grant";
import { fail } from "../lib/errors";
import { oauthApi } from "../lib/oauth";
import { requireOperator, requireSession } from "../middleware/auth";
import type { Env } from "../types";

export const createAgentSchema = z.object({
  name: z.string().trim().min(1).max(100),
  redirectUri: z.string().trim().max(2_048).refine(isRedirectUri),
});

// As the library makes them. A URL must not pass: it is the Client ID of an
// エージェント that publishes its own, and deleting it takes back every 許可 of it.
const agentIdSchema = z.string().regex(/^[\w-]{1,64}$/);

const toSummary = ({ clientId, clientName, redirectUris, registrationDate }: ClientInfo) => ({
  id: clientId,
  name: clientName ?? clientId,
  redirectUri: redirectUris[0] ?? "",
  createdAt: (registrationDate ?? 0) * 1000,
});

// Client IDs the 管理人 issues to エージェント that publish none (features.md §9,
// ADR-0013). They carry no secret: an ID only names who asks, and what it may do
// is the 許可's. The gates are the 許可's too (grants.ts).
export const agentRoutes = new Hono<Env>()
  .use("*", requireSession, requireOperator)
  .get("/", async (c) => {
    const { items } = await oauthApi(c.env).listClients();
    return c.json(items.map(toSummary).sort((a, b) => b.createdAt - a.createdAt));
  })
  .post("/", async (c) => {
    const parsed = createAgentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, "validation_error");
    const client = await oauthApi(c.env).createClient({
      clientName: parsed.data.name,
      redirectUris: [parsed.data.redirectUri],
      tokenEndpointAuthMethod: "none",
    });
    return c.json(toSummary(client), 201);
  })
  // Takes every 許可 given to it along. One already gone is a success (grants.ts).
  .delete("/:id", async (c) => {
    const id = agentIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return fail(c, "validation_error");
    await oauthApi(c.env).deleteClient(id.data);
    return c.json({});
  });

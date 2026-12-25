// In front of the token endpoint (ADR-0013). The library resolves the client_id
// before it looks at the code or the token, and one that is a URL makes it fetch
// that URL and write to KV — on anybody's word. So the credential is looked up
// first: only what 苔むす issued goes through, under the client_id it was issued
// to. That it is live, and proven by PKCE, stays the library's to check.

import type { Grant, Token } from "@cloudflare/workers-oauth-provider";
import { createMiddleware } from "hono/factory";
import { grantRefOf } from "../core/grant";
import { sha256Hex } from "../core/pat";
import type { Env } from "../types";

/** The client_id a code or a token was issued to; null when it is none of ours. */
async function issuedTo(kv: KVNamespace, credential: string): Promise<string | null> {
  const ref = grantRefOf(credential);
  if (ref === null) return null;
  // Keys and records as the library 1.5 writes them.
  const under = `${ref.userId}:${ref.grantId}`;
  const grant = await kv.get<Grant>(`grant:${under}`, { type: "json" });
  if (grant === null) return null;
  const hash = await sha256Hex(credential);
  if ([grant.authCodeId, grant.refreshTokenId, grant.previousRefreshTokenId].includes(hash)) {
    return grant.clientId;
  }
  // An access token, which comes here only to be revoked.
  const token = await kv.get<Token>(`token:${under}:${hash}`, { type: "json" });
  return token?.grant.clientId ?? null;
}

export const tokenGate = createMiddleware<Env>(async (c, next) => {
  // Anything else the library answers without a look at KV.
  if (c.req.method !== "POST") return next();

  const form = new URLSearchParams(await c.req.text());
  const credential = form.get("code") || form.get("refresh_token") || form.get("token");
  const clientId = credential ? await issuedTo(c.env.OAUTH_KV, credential) : null;
  if (clientId === null || (form.get("client_id") || clientId) !== clientId) {
    console.warn("oauth refused: not a credential 苔むす issued to this client");
    // Revoking what is not there succeeds (RFC 7009 §2.2).
    if (form.has("token") && !form.has("grant_type")) return c.body(null, 200);
    return c.json({ error: credential ? "invalid_grant" : "invalid_request" }, 400);
  }

  form.set("client_id", clientId);
  // The form alone: an Authorization header would name a client of its own.
  c.req.raw = new Request(c.req.url, { method: "POST", body: form });
  return next();
});

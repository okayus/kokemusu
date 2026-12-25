// The OAuth 2.1 half of ADR-0013. 苔むす is both the authorization server that
// issues the tokens of a 許可 and the one resource they open, /mcp. Codes,
// tokens, PKCE and their records in KV are @cloudflare/workers-oauth-provider's.

import {
  type Grant,
  OAuthAuthorizationServer,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import {
  ACCESS_TOKEN_SECONDS,
  GRANT_IDLE_SECONDS,
  GRANT_SCOPES,
  type GrantRef,
} from "../core/grant";
import type { Bindings } from "../types";

/** What a token of a 許可 is for, as OAuth names it (RFC 8707) and as the 管理人 pastes it. */
export const mcpUrl = (origin: string) => `${origin}/mcp`;

// No clientRegistrationEndpoint: it would let anyone write to KV.
export const authorizationServer = ({ ORIGIN }: Bindings) =>
  new OAuthAuthorizationServer<Bindings>({
    issuer: ORIGIN,
    resources: [mcpUrl(ORIGIN)],
    scopesSupported: [...GRANT_SCOPES],
    accessTokenTTL: ACCESS_TOKEN_SECONDS,
    // What a new 許可 has left to live, and what each refresh sets it back to.
    refreshTokenTTL: GRANT_IDLE_SECONDS,
    refreshTokenIdleTTL: GRANT_IDLE_SECONDS,
    clientIdMetadataDocumentEnabled: true,
    onError: ({ status, code, internal }) =>
      console.warn(`oauth refused: ${status} ${code} (${internal.category}: ${internal.reason})`),
  });

/** The library's side that is not a URL: reading a request, granting it, listing, revoking. */
export const oauthApi = (env: Bindings): OAuthHelpers => authorizationServer(env).getOAuthApi(env);

/** The record of a 許可, under the key the library 1.5 gives it. Null once taken back or run out. */
export const grantRecord = (kv: KVNamespace, { userId, grantId }: GrantRef) =>
  kv.get<Grant>(`grant:${userId}:${grantId}`, { type: "json" });

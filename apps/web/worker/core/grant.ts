// 許可 (CONTEXT.md, ADR-0013): what the 管理人 lets one エージェント do in the
// 庭. Pure; the KV, the library and the clock are lib/oauth.ts's.

/**
 * 読む・積む・編集する. A vocabulary of its own rather than core/pat.ts's
 * SCOPES: a PAT is minted with everything listed there, and none may ever read
 * or edit.
 */
export const GRANT_SCOPES = ["post:read", "post:write", "post:edit"] as const;
export type GrantScope = (typeof GRANT_SCOPES)[number];

/** Those of `names` that are a 許可 this app has, each once, in the order above. */
export function grantScopes(names: readonly string[]): GrantScope[] {
  return GRANT_SCOPES.filter((scope) => names.includes(scope));
}

/** A 許可 unused this long is gone — the session's own 30 days. */
export const GRANT_IDLE_SECONDS = 30 * 86_400;
export const ACCESS_TOKEN_SECONDS = 3600;

/** Which 許可 an authorization code or a token says it belongs to. */
export type GrantRef = { userId: string; grantId: string };

// `<userId>:<grantId>:<secret>`, the shape @cloudflare/workers-oauth-provider
// 1.5 gives codes, access tokens and refresh tokens alike. The character set
// and the lengths keep a guess inside KV's 512-byte key.
const CREDENTIAL = /^([\w-]{1,64}):([\w-]{1,64}):[\w-]{1,128}$/;

/** Null for what this app cannot have issued, told without a KV read. */
export function grantRefOf(credential: string): GrantRef | null {
  const [, userId, grantId] = CREDENTIAL.exec(credential) ?? [];
  return userId === undefined || grantId === undefined ? null : { userId, grantId };
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Where an エージェント may be sent back to with its code: https, or http on
 * the machine it runs on (OAuth 2.1 §8.4.2). On loopback the library matches
 * any port, so one address covers an エージェント that picks a port per run.
 */
export function isRedirectUri(raw: string): boolean {
  if (!URL.canParse(raw) || raw.includes("#")) return false;
  const { protocol, hostname, username, password } = new URL(raw);
  if (username !== "" || password !== "") return false;
  return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.includes(hostname));
}

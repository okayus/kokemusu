import { pathKey } from "./view";

// 招待 (CONTEXT.md, ADR-0011) in the browser: the link the 管理人 hands over is
// `/招待#token=<トークン>`. The token rides in the fragment, so the GET that
// serves the page never carries it — not to the Worker, not to Workers Logs —
// the same reason a 送り側's link hands a 苔片 over in one (ADR-0009). The SPA
// reads it here and sends it once, in register/begin's body.

export const INVITE_PATH = "/招待";

/** Where an 招かれた人 is pointed for a 苔むす of their own (docs/self-host.md). */
export const SELF_HOST_URL = "https://github.com/okayus/kokemusu/blob/main/docs/self-host.md";

/** Whether a pathname, as the browser hands it, is the 招待 entry. */
export const isInvitePath = (pathname: string): boolean => pathKey(pathname) === INVITE_PATH;

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The token a fragment carries, or null when it carries none that we could
 * have made — the server's own shape check (worker/core/invite.ts), so a
 * mangled link is told so before any request.
 */
export function readInviteToken(hash: string): string | null {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const tokens = params.getAll("token");
  if (tokens.length !== 1) return null;
  const [token] = tokens;
  return token !== undefined && TOKEN_SHAPE.test(token) ? token : null;
}

/** The link to hand over: the 招待 entry on this 苔むす's own origin. */
export const inviteLink = (origin: string, token: string): string =>
  new URL(`${INVITE_PATH}#token=${token}`, origin).href;

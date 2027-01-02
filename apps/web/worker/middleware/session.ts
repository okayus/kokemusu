import { eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { sign, verify } from "hono/jwt";
import { createDb } from "../db";
import { credential, session, user } from "../db/schema";
import { clearCookie, cookieBase, sessionCookieName } from "../lib/cookies";
import { fail } from "../lib/errors";
import { getSessionSecret } from "../lib/secret";
import type { Env } from "../types";

// Sessions are an HS256 JWT carrying `sid`, backed by a `session` row — the
// row is the source of truth, so deleting it revokes the JWT immediately
// (docs/security.md). Expiry slides while the session is in use.
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const AUD = "kokemusu:session";

type SessionPayload = { sid: string; aud: typeof AUD; exp: number };

async function writeSessionCookie(
  c: Context<Env>,
  secret: string,
  sid: string,
  expiresAtMs: number,
): Promise<void> {
  const payload: SessionPayload = { sid, aud: AUD, exp: Math.floor(expiresAtMs / 1000) };
  const token = await sign(payload, secret);
  setCookie(c, sessionCookieName(c), token, {
    ...cookieBase(c),
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

// Called by register/verify and login/verify after the ceremony succeeded.
// Callers must have checked getSessionSecret() already. False, and nobody is
// signed in, when the passkey is gone: its removal (DELETE /credentials/:id)
// cut the sessions there were, and a login still under way must not add one.
export async function issueSession(c: Context<Env>, credentialId: string): Promise<boolean> {
  const secret = getSessionSecret(c.env);
  if (!secret) throw new Error("issueSession called without SESSION_SECRET");
  const sid = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const issued = await createDb(c.env.DB)
    .insert(session)
    .select(
      // Every column of `session`, in its order.
      sql`select ${sid}, ${credential.userId}, ${expiresAt}, ${now} from ${credential}
          where ${eq(credential.id, credentialId)}`,
    )
    .returning({ id: session.id });
  if (issued.length === 0) return false;
  await writeSessionCookie(c, secret, sid, expiresAt);
  return true;
}

// Logout. Deleting the row is what kills the JWT; clearing the cookie is
// cosmetic. A missing/garbage token still clears the cookie and succeeds. A
// failed delete throws with the cookie in place: only it names the row, so
// trying again needs it.
export async function revokeSession(c: Context<Env>): Promise<void> {
  const name = sessionCookieName(c);
  const token = getCookie(c, name);
  const secret = getSessionSecret(c.env);
  if (token && secret) {
    let payload: SessionPayload | undefined;
    try {
      payload = (await verify(token, secret, "HS256")) as SessionPayload;
    } catch {
      // invalid token: nothing to revoke
    }
    if (payload?.aud === AUD) {
      await createDb(c.env.DB).delete(session).where(eq(session.id, payload.sid));
    }
  }
  clearCookie(c, name);
}

/**
 * Cookie-lookup outcome, split so callers can keep the historical error shapes:
 * "none" (no usable cookie) stays 401 unauthorized, "expired" (a cookie whose
 * row is gone or stale — cleared here as a side effect) stays 401
 * session_expired.
 */
export type SessionResolution =
  | { kind: "session"; sid: string; userId: string; displayName: string; operator: boolean }
  | { kind: "expired" }
  | { kind: "none" };

/**
 * The cookie-session half of authentication, extracted so the PAT middleware
 * (middleware/auth.ts) can fall back to it without duplicating the JWT → row
 * dance. Writes no error response; it does keep the two cookie side effects
 * (clearing a dead cookie, sliding refresh) because they belong to every
 * successful/failed presentation, whichever middleware drove it.
 */
export async function resolveSession(c: Context<Env>): Promise<SessionResolution> {
  // No secret = no session can be valid. Fail closed before touching D1.
  const secret = getSessionSecret(c.env);
  if (!secret) return { kind: "none" };

  const name = sessionCookieName(c);
  const token = getCookie(c, name);
  if (!token) return { kind: "none" };

  let payload: SessionPayload;
  try {
    payload = (await verify(token, secret, "HS256")) as SessionPayload;
  } catch {
    return { kind: "none" };
  }
  if (payload.aud !== AUD) return { kind: "none" };

  const db = createDb(c.env.DB);
  const rows = await db
    .select({
      sid: session.id,
      expiresAt: session.expiresAt,
      userId: session.userId,
      displayName: user.displayName,
      invitedAt: user.invitedAt,
    })
    .from(session)
    .innerJoin(user, eq(session.userId, user.id))
    .where(eq(session.id, payload.sid));
  const row = rows[0];
  if (!row) {
    // Revoked elsewhere, or rows were cleared after a secret rotation.
    clearCookie(c, name);
    return { kind: "expired" };
  }
  if (row.expiresAt < Date.now()) {
    // Lazy cleanup of the expired row on presentation.
    await db.delete(session).where(eq(session.id, row.sid));
    clearCookie(c, name);
    return { kind: "expired" };
  }

  // Sliding expiry: refresh when less than half the TTL remains — one D1
  // write per ~15 days per active session, not one per request.
  if (row.expiresAt - Date.now() < SESSION_TTL_MS / 2) {
    const newExpiresAt = Date.now() + SESSION_TTL_MS;
    await db.update(session).set({ expiresAt: newExpiresAt }).where(eq(session.id, row.sid));
    await writeSessionCookie(c, secret, row.sid, newExpiresAt);
  }

  return {
    kind: "session",
    sid: row.sid,
    userId: row.userId,
    displayName: row.displayName,
    operator: row.invitedAt === null,
  };
}

/** Cookie-session-only gate — auth routes that manage the session itself (logout, credentials). */
export function sessionMiddleware() {
  return createMiddleware<Env>(async (c, next) => {
    const resolved = await resolveSession(c);
    if (resolved.kind === "none") return fail(c, "unauthorized");
    if (resolved.kind === "expired") return fail(c, "session_expired");

    c.set("sessionId", resolved.sid);
    c.set("userId", resolved.userId);
    c.set("displayName", resolved.displayName);
    c.set("authMethod", "session");
    c.set("scopes", []);
    c.set("operator", resolved.operator);

    await next();
  });
}

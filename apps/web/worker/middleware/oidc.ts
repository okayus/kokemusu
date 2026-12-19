// The Worker half of Bearer authentication (features.md §7, ADR-0012): a 送り側
// running on Cloudflare shows a five-minute token Cloudflare signed for it, so
// it holds no secret of ours. Neither the token nor an error message that may
// quote it is ever logged (see middleware/auth.ts).

import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { decode, verifyWithJwks } from "hono/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";
import { claimedIdentity, refusalOf, type WorkerIdentity } from "../core/oidc";
import { extractBearerToken, parseScopes, shouldTouchLastUsed } from "../core/pat";
import { createDb } from "../db";
import { sender, user } from "../db/schema";
import type { BearerPrincipal, Env } from "../types";

const JWKS_TIMEOUT_MS = 5_000;

function readIdentity(token: string): WorkerIdentity | null {
  try {
    return claimedIdentity(decode(token).payload);
  } catch {
    return null;
  }
}

/**
 * Why a token is refused, or null when Cloudflare signed it for this Worker and
 * this audience. Every account publishes the same keys (measured 2026-12-17),
 * so the signature alone says only "some Worker": `iss` and `sub` say which.
 *
 * Throws when the keys cannot be had. That is not the sender's doing, and a 401
 * would send its owner to check a registration that is fine.
 */
export async function checkWorkerToken(
  token: string,
  identity: WorkerIdentity,
  audience: string,
  now: number,
): Promise<string | null> {
  const res = await fetch(`${identity.issuer}/.well-known/jwks.json`, {
    redirect: "manual",
    signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Cloudflare's JWKS answered ${res.status}`);
  const { keys } = (await res.json()) as { keys: HonoJsonWebKey[] };
  try {
    const claims = await verifyWithJwks(token, {
      keys,
      allowedAlgorithms: ["ES256"],
      // The times are refusalOf's to judge: Hono 4.13 allows no clock skew.
      verification: { iss: identity.issuer, aud: audience, nbf: false, iat: false, exp: false },
    });
    return claims.sub === identity.subject ? refusalOf(claims, now) : "another_subject";
  } catch (e) {
    // The name only: Hono 4.13 puts the whole token in the message.
    return e instanceof Error ? e.name : "unverifiable";
  }
}

/**
 * A Worker's Bearer token → the 庭 it is registered in, or null. The lookup
 * comes before the keys, so a token naming no registered Worker costs one
 * indexed read and never a fetch.
 */
export async function resolveWorkerToken(c: Context<Env>): Promise<BearerPrincipal | null> {
  const token = extractBearerToken(c.req.header("Authorization"));
  const identity = token === null ? null : readIdentity(token);
  if (token === null || identity === null) return null;

  const db = createDb(c.env.DB);
  const rows = await db
    .select({
      id: sender.id,
      scopes: sender.scopes,
      lastUsedAt: sender.lastUsedAt,
      userId: user.id,
      displayName: user.displayName,
      invitedAt: user.invitedAt,
    })
    .from(sender)
    .innerJoin(user, eq(sender.userId, user.id))
    .where(and(eq(sender.issuer, identity.issuer), eq(sender.subject, identity.subject)))
    .limit(1);
  const row = rows[0];
  const now = Date.now();
  const refusal = row
    ? await checkWorkerToken(token, identity, c.env.ORIGIN, now)
    : "not_registered";
  if (!row || refusal !== null) {
    // The wire says only 401; the reason is for the 管理人, in Workers Logs.
    console.warn(`worker token refused: ${refusal}`);
    return null;
  }

  if (shouldTouchLastUsed(row.lastUsedAt, now)) {
    await db.update(sender).set({ lastUsedAt: now }).where(eq(sender.id, row.id));
  }
  return {
    userId: row.userId,
    displayName: row.displayName,
    scopes: parseScopes(row.scopes),
    operator: row.invitedAt === null,
  };
}

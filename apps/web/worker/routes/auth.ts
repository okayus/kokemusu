import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransportFuture,
  RegistrationResponseJSON,
  WebAuthnCredential,
} from "@simplewebauthn/server";
import { and, eq, exists, gt, isNull, ne } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { isInviteTokenShape } from "../core/invite";
import { sha256Hex } from "../core/pat";
import { createDb, type Db } from "../db";
import { credential, invite, session, user } from "../db/schema";
import { fromBase64Url, toBase64Url, utf8Bytes } from "../lib/base64url";
import { fail } from "../lib/errors";
import { getSessionSecret } from "../lib/secret";
import { requireAuth } from "../middleware/auth";
import { consumeChallenge, issueChallenge } from "../middleware/challenge-cookie";
import { apiRateLimit, authRateLimit } from "../middleware/rate-limit";
import { issueSession, revokeSession, sessionMiddleware } from "../middleware/session";
import type { Env } from "../types";

// Shown by the authenticator UI when saving the passkey. Not configuration —
// it is the app's name.
const RP_NAME = "苔むす";

const displayNameSchema = z.string().trim().min(1).max(64);
const deviceNameSchema = z.string().trim().min(1).max(64);
const registerBeginSchema = z.object({
  displayName: displayNameSchema,
  initialRegistrationToken: z.string().min(1).max(256),
});
const inviteBeginSchema = z.object({
  displayName: displayNameSchema,
  inviteToken: z.string().min(1).max(256),
});

/**
 * Which door a register/begin body knocks on (ADR-0011): one carrying
 * `inviteToken` is an 招待; every other body — malformed ones included — is
 * the 管理人's door, judged by INITIAL_REGISTRATION_TOKEN as before.
 */
const knocksWithInvite = (body: unknown): boolean =>
  typeof body === "object" && body !== null && "inviteToken" in body;

/**
 * The 管理人's 庭: the one row whose `invited_at` is NULL (user_operator_unq
 * keeps it to one). The registration token's door adds passkeys to it and
 * never reaches a 招かれた庭. Exported for the SQL-shape unit test.
 */
export const operatorGarden = (db: Db) =>
  db.select().from(user).where(isNull(user.invitedAt)).limit(1);
// Only `id` is read server-side (the credential lookup); the rest passes
// through to @simplewebauthn, which fully validates the ceremony itself.
const webauthnResponseSchema = z.looseObject({ id: z.string().min(1).max(1024) });
const registrationVerifySchema = z.object({
  response: webauthnResponseSchema,
  deviceName: deviceNameSchema.optional(),
});
const loginVerifySchema = z.object({ response: webauthnResponseSchema });
const credentialIdSchema = z.string().min(1).max(1024);

// The registration token is compared in constant time. The length short-cut
// leaks only the length, and the token is high-entropy (openssl rand -hex 32).
function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

function parseTransports(json: string | null): AuthenticatorTransportFuture[] | undefined {
  return json ? (JSON.parse(json) as AuthenticatorTransportFuture[]) : undefined;
}

function toDescriptor(row: { id: string; transports: string | null }) {
  const transports = parseTransports(row.transports);
  return { id: row.id, ...(transports ? { transports } : {}) };
}

function toWebAuthnCredential(row: typeof credential.$inferSelect): WebAuthnCredential {
  const transports = parseTransports(row.transports);
  return {
    id: row.id,
    publicKey: fromBase64Url(row.publicKey),
    counter: row.counter,
    ...(transports ? { transports } : {}),
  };
}

const registrationOptionsFor = (
  env: Env["Bindings"],
  userId: string,
  displayName: string,
  exclude: { id: string; transports: string | null }[],
) =>
  generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: env.RP_ID,
    userID: utf8Bytes(userId),
    userName: displayName,
    userDisplayName: displayName,
    attestationType: "none",
    // Authenticators that already hold one of these refuse with
    // InvalidStateError instead of silently creating a duplicate passkey.
    excludeCredentials: exclude.map(toDescriptor),
    // residentKey: "required" = discoverable credential = username-less login.
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
  });

// Shared by register/verify and credentials/add/verify. Returns the
// registrationInfo on success, null on any ceremony failure.
async function verifyRegistrationCeremony(
  c: Context<Env>,
  response: RegistrationResponseJSON,
  expectedChallenge: string,
) {
  try {
    const v = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      // Byte-for-byte the browser origin, port included — a mismatch fails
      // every verify while begin keeps succeeding.
      expectedOrigin: c.env.ORIGIN,
      expectedRPID: c.env.RP_ID,
      requireUserVerification: false,
    });
    return v.verified ? v.registrationInfo : null;
  } catch {
    return null;
  }
}

/**
 * register/begin through an 招待 (ADR-0011). Always a new 庭 — a fresh id and
 * nothing to exclude — so no 招待 can ever reach an existing 庭. Junk dies on
 * its shape before a hash or a D1 read; every unusable 招待 (unknown, expired,
 * revoked, used) answers the same invite_invalid.
 */
async function beginWithInvite(c: Context<Env>, body: unknown) {
  const parsed = inviteBeginSchema.safeParse(body);
  if (!parsed.success) return fail(c, "validation_error");
  if (!getSessionSecret(c.env)) return fail(c, "auth_not_configured");
  if (!isInviteTokenShape(parsed.data.inviteToken)) return fail(c, "invite_invalid");

  const tokenHash = await sha256Hex(parsed.data.inviteToken);
  const live = (
    await createDb(c.env.DB)
      .select({ id: invite.id })
      .from(invite)
      .where(and(eq(invite.tokenHash, tokenHash), gt(invite.expiresAt, Date.now())))
      .limit(1)
  )[0];
  if (!live) return fail(c, "invite_invalid");

  const uid = crypto.randomUUID();
  const { displayName } = parsed.data;
  const options = await registrationOptionsFor(c.env, uid, displayName, []);
  await issueChallenge(c, options.challenge, { kind: "invite", uid, displayName, inviteId: live.id });
  return c.json({ options });
}

export const authRoutes = new Hono<Env>()
  // ------------------------------------------------------------ register (PUBLIC)
  .post("/register/begin", authRateLimit, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (knocksWithInvite(body)) return beginWithInvite(c, body);

    // The 管理人's door. Door first: an unset secret closes it entirely —
    // including the window right after a fresh deploy (fail closed, any body
    // that is not an 招待).
    const expectedToken = c.env.INITIAL_REGISTRATION_TOKEN;
    if (!expectedToken) return fail(c, "registration_closed");

    const parsed = registerBeginSchema.safeParse(body);
    if (!parsed.success) return fail(c, "validation_error");
    if (!timingSafeEqualStr(parsed.data.initialRegistrationToken, expectedToken)) {
      return fail(c, "registration_closed");
    }
    if (!getSessionSecret(c.env)) return fail(c, "auth_not_configured");

    // The 管理人's 庭 rule: when it already exists — all-passkeys-lost
    // recovery, a future RP_ID change — this registration adds a credential
    // to it instead of minting a new user, whose `post` rows would otherwise
    // all orphan. The row's id also becomes the WebAuthn user handle, and its
    // display name wins. A 招かれた庭 is never the target (ADR-0011).
    const db = createDb(c.env.DB);
    const existing = (await operatorGarden(db))[0];
    const uid = existing?.id ?? crypto.randomUUID();
    const displayName = existing?.displayName ?? parsed.data.displayName;
    const exclude = existing
      ? await db
          .select({ id: credential.id, transports: credential.transports })
          .from(credential)
          .where(eq(credential.userId, existing.id))
      : [];

    const options = await registrationOptionsFor(c.env, uid, displayName, exclude);
    await issueChallenge(c, options.challenge, { kind: "initial", uid, displayName });
    return c.json({ options });
  })
  .post("/register/verify", authRateLimit, async (c) => {
    const parsed = registrationVerifySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, "validation_error");
    // The challenge cookie exists only if register/begin opened a door, so
    // the token is not re-checked here; the 招待 is, by consuming it below.
    const ch = await consumeChallenge(c);
    if (!ch || (ch.state.kind !== "initial" && ch.state.kind !== "invite")) {
      return fail(c, "challenge_mismatch");
    }
    const state = ch.state;

    const info = await verifyRegistrationCeremony(
      c,
      parsed.data.response as unknown as RegistrationResponseJSON,
      ch.challenge,
    );
    if (!info) return fail(c, "challenge_mismatch");

    const db = createDb(c.env.DB);
    const now = Date.now();
    const credentialFor = (userId: string): typeof credential.$inferInsert => ({
      id: info.credential.id,
      userId,
      publicKey: toBase64Url(info.credential.publicKey),
      counter: info.credential.counter,
      transports: info.credential.transports ? JSON.stringify(info.credential.transports) : null,
      deviceName: parsed.data.deviceName ?? null,
      backedUp: info.credentialBackedUp,
      createdAt: now,
      lastUsedAt: now,
    });

    if (state.kind === "invite") {
      // One batch, the 招待 consumed LAST and only while it still opens the
      // door: a second verify racing on the same 招待 — or one revoked or
      // expired since begin — deletes nothing there (skill
      // cloudflare-workers-space-membership-invite)…
      const [, , consumed] = await db.batch([
        db.insert(user).values({
          id: state.uid,
          displayName: state.displayName,
          createdAt: now,
          invitedAt: now,
        }),
        db.insert(credential).values(credentialFor(state.uid)),
        db
          .delete(invite)
          .where(and(eq(invite.id, state.inviteId), gt(invite.expiresAt, now)))
          .returning({ id: invite.id }),
      ]);
      if (consumed.length === 0) {
        // …and its 庭 is undone: the user row takes its credential (CASCADE).
        await db.delete(user).where(eq(user.id, state.uid));
        return fail(c, "invite_invalid");
      }
      await issueSession(c, info.credential.id);
      return c.json({ id: state.uid, displayName: state.displayName, operator: false }, 201);
    }

    // Re-checked at verify: the 管理人's 庭 rule is absolute, so a 庭 that
    // appeared since begin still wins over the uid in the challenge state.
    const existing = (await operatorGarden(db))[0];
    const userId = existing?.id ?? state.uid;
    if (existing) {
      await db.insert(credential).values(credentialFor(userId));
    } else {
      await db.batch([
        db.insert(user).values({ id: userId, displayName: state.displayName, createdAt: now }),
        db.insert(credential).values(credentialFor(userId)),
      ]);
    }

    await issueSession(c, info.credential.id);
    return c.json(
      { id: userId, displayName: existing?.displayName ?? state.displayName, operator: true },
      201,
    );
  })
  // ------------------------------------------------------------ login (PUBLIC)
  .post("/login/begin", authRateLimit, async (c) => {
    if (!getSessionSecret(c.env)) return fail(c, "auth_not_configured");
    // No allowCredentials -> the browser shows its passkey picker.
    const options = await generateAuthenticationOptions({
      rpID: c.env.RP_ID,
      userVerification: "preferred",
    });
    await issueChallenge(c, options.challenge, { kind: "authentication" });
    return c.json({ options });
  })
  .post("/login/verify", authRateLimit, async (c) => {
    const parsed = loginVerifySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, "validation_error");
    const ch = await consumeChallenge(c);
    if (!ch || ch.state.kind !== "authentication") return fail(c, "challenge_mismatch");

    const db = createDb(c.env.DB);
    const rows = await db
      .select({ cred: credential, displayName: user.displayName, invitedAt: user.invitedAt })
      .from(credential)
      .innerJoin(user, eq(credential.userId, user.id))
      .where(eq(credential.id, parsed.data.response.id));
    const row = rows[0];
    if (!row) return fail(c, "not_found", "Credential not registered");

    let verified: boolean;
    let newCounter: number;
    try {
      const v = await verifyAuthenticationResponse({
        response: parsed.data.response as unknown as AuthenticationResponseJSON,
        expectedChallenge: ch.challenge,
        expectedOrigin: c.env.ORIGIN,
        expectedRPID: c.env.RP_ID,
        credential: toWebAuthnCredential(row.cred),
        requireUserVerification: false,
      });
      verified = v.verified;
      newCounter = v.authenticationInfo.newCounter;
    } catch {
      return fail(c, "challenge_mismatch");
    }
    if (!verified) return fail(c, "challenge_mismatch");

    // Counter regression guard, only when the stored value is non-zero:
    // synced passkeys (iCloud / Google) report 0 forever, and a strict <=
    // would lock out every iPhone. @simplewebauthn 13.3.2 applies the same
    // rule internally; this stays as belt-and-braces.
    if (row.cred.counter !== 0 && newCounter <= row.cred.counter) {
      return fail(c, "unauthorized", "Authenticator counter regression");
    }

    await db
      .update(credential)
      .set({ counter: newCounter, lastUsedAt: Date.now() })
      .where(eq(credential.id, row.cred.id));
    if (!(await issueSession(c, row.cred.id))) {
      return fail(c, "not_found", "Credential not registered");
    }
    return c.json({
      id: row.cred.userId,
      displayName: row.displayName,
      operator: row.invitedAt === null,
    });
  })
  // ------------------------------------------------------------ session-only
  .post("/logout", sessionMiddleware(), async (c) => {
    await revokeSession(c);
    return c.json({});
  })
  // whoami — the one auth route a Bearer may read (the sender's smoke test:
  // `curl -H "Authorization: Bearer …" /api/auth/me`). Reachable without a
  // session, hence the same per-IP budget as the protected group; the SPA's
  // cookie path is unchanged (401 when anonymous).
  .get("/me", apiRateLimit, requireAuth, (c) =>
    // `operator` tells the SPA which settings this 庭 has (ADR-0011).
    c.json({
      id: c.get("userId"),
      displayName: c.get("displayName"),
      operator: c.get("operator") === true,
    }),
  )
  .get("/credentials", sessionMiddleware(), async (c) => {
    const rows = await createDb(c.env.DB)
      .select({
        id: credential.id,
        deviceName: credential.deviceName,
        backedUp: credential.backedUp,
        createdAt: credential.createdAt,
        lastUsedAt: credential.lastUsedAt,
      })
      .from(credential)
      .where(eq(credential.userId, c.get("userId")));
    return c.json(rows);
  })
  .post("/credentials/add/begin", sessionMiddleware(), async (c) => {
    const userId = c.get("userId");
    const db = createDb(c.env.DB);
    const exclude = await db
      .select({ id: credential.id, transports: credential.transports })
      .from(credential)
      .where(eq(credential.userId, userId));

    const options = await registrationOptionsFor(c.env, userId, c.get("displayName"), exclude);
    await issueChallenge(c, options.challenge, { kind: "add-credential", uid: userId });
    return c.json({ options });
  })
  .post("/credentials/add/verify", sessionMiddleware(), async (c) => {
    const parsed = registrationVerifySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, "validation_error");
    const ch = await consumeChallenge(c);
    if (!ch || ch.state.kind !== "add-credential" || ch.state.uid !== c.get("userId")) {
      return fail(c, "challenge_mismatch");
    }

    const info = await verifyRegistrationCeremony(
      c,
      parsed.data.response as unknown as RegistrationResponseJSON,
      ch.challenge,
    );
    if (!info) return fail(c, "challenge_mismatch");

    await createDb(c.env.DB)
      .insert(credential)
      .values({
        id: info.credential.id,
        userId: c.get("userId"),
        publicKey: toBase64Url(info.credential.publicKey),
        counter: info.credential.counter,
        transports: info.credential.transports ? JSON.stringify(info.credential.transports) : null,
        deviceName: parsed.data.deviceName ?? null,
        backedUp: info.credentialBackedUp,
        createdAt: Date.now(),
        lastUsedAt: null,
      });
    return c.json({ id: info.credential.id }, 201);
  })
  .delete("/credentials/:id", sessionMiddleware(), async (c) => {
    const id = credentialIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return fail(c, "validation_error");
    const userId = c.get("userId");
    const db = createDb(c.env.DB);

    // Without a passkey this account is unrecoverable except via the
    // INITIAL_REGISTRATION_TOKEN runbook — refuse to delete the last one.
    const own = eq(credential.userId, userId);
    const removable = and(eq(credential.id, id.data), own, gt(db.$count(credential, own), 1));
    // The 端末 that had it may be a lost one, still signed in. `session` does not
    // say which passkey opened it, so every browser but this one is signed out.
    // One batch: D1 does both deletes or neither. The sessions go first, while
    // the passkey is still there to tell whether it can be removed.
    const [, removed] = await db.batch([
      db
        .delete(session)
        .where(
          and(
            eq(session.userId, userId),
            ne(session.id, c.get("sessionId")),
            exists(db.select({ id: credential.id }).from(credential).where(removable)),
          ),
        ),
      db.delete(credential).where(removable).returning({ id: credential.id }),
    ]);
    if (removed.length > 0) return c.json({});
    // Look for the id, not at how many are left: a removal tried again after its
    // answer was lost has to be a 404, which src/auth-api.ts takes for done.
    const there = await db.$count(credential, and(eq(credential.id, id.data), own));
    if (there === 0) return fail(c, "not_found");
    return fail(c, "last_credential", "Cannot delete the last passkey");
  });

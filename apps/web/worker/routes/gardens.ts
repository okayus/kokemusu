import { and, desc, eq, isNotNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb, type Db } from "../db";
import { user } from "../db/schema";
import { clearCookie, sessionCookieName } from "../lib/cookies";
import { fail } from "../lib/errors";
import { requireOperator, requireSession } from "../middleware/auth";
import type { Env } from "../types";

const gardenIdSchema = z.string().min(1).max(64);

/**
 * Delete a 招かれた庭 — never the 管理人's: the WHERE requires `invited_at`, so
 * no caller, check or bug above can make this statement take the 管理人's 庭.
 * The user row's CASCADE takes everything in the 庭 with it: 苔片 (and their
 * links), 石, passkeys, sessions. Exported for the SQL-shape unit test.
 */
export const deleteInvitedGarden = (db: Db, id: string) =>
  db
    .delete(user)
    .where(and(eq(user.id, id), isNotNull(user.invitedAt)))
    .returning({ id: user.id });

// 庭 (CONTEXT.md, ADR-0011), cookie session only. The list is the 管理人's view
// of the 招かれた庭 it made; a 招かれた庭 is deleted by its own 持ち主 or by the
// 管理人.
export const gardenRoutes = new Hono<Env>()
  .use("*", requireSession)
  // ------------------------------------------------------------------- list
  .get("/", requireOperator, async (c) => {
    const rows = await createDb(c.env.DB)
      .select({ id: user.id, displayName: user.displayName, invitedAt: user.invitedAt })
      .from(user)
      .where(isNotNull(user.invitedAt))
      .orderBy(desc(user.invitedAt));
    return c.json(rows);
  })
  // ----------------------------------------------------------------- delete
  .delete("/:id", async (c) => {
    const id = gardenIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return fail(c, "validation_error");
    const own = id.data === c.get("userId");
    // Someone else's 庭 is the 管理人's business only. Refused the same 404 as a
    // 庭 that does not exist, so a 招かれた庭 learns nothing about the others.
    if (!own && c.get("operator") !== true) return fail(c, "not_found");

    const gone = await deleteInvitedGarden(createDb(c.env.DB), id.data);
    if (gone.length === 0) return fail(c, "not_found");
    // The CASCADE took this 持ち主's sessions too: nothing left to present.
    if (own) clearCookie(c, sessionCookieName(c));
    return c.json({});
  });

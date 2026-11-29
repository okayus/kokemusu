import { desc, eq, gt } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { INVITE_TOKEN_BYTES, inviteExpiresAt, inviteTokenFromBytes } from "../core/invite";
import { sha256Hex } from "../core/pat";
import { createDb } from "../db";
import { invite } from "../db/schema";
import { fail } from "../lib/errors";
import { requireOperator, requireSession } from "../middleware/auth";
import type { Env } from "../types";

const inviteIdSchema = z.string().min(1).max(64);

// 招待 (CONTEXT.md, ADR-0011). The 管理人's 庭 and a cookie session, end to end:
// a PAT can never mint a way in, and a 招かれた庭 cannot widen the circle. The
// same gates as index.ts's group, repeated so a remount cannot open them.
export const inviteRoutes = new Hono<Env>()
  .use("*", requireSession, requireOperator)
  // ------------------------------------------------------------------- list
  // The 招待 that still open the door. A used or revoked one is a deleted row;
  // an expired one is left out here and swept by the hourly Cron.
  .get("/", async (c) => {
    const rows = await createDb(c.env.DB)
      .select({ id: invite.id, createdAt: invite.createdAt, expiresAt: invite.expiresAt })
      .from(invite)
      .where(gt(invite.expiresAt, Date.now()))
      .orderBy(desc(invite.createdAt));
    return c.json(rows);
  })
  // ------------------------------------------------------------------- mint
  // No body: nothing about an 招待 is chosen — not even a name, so no
  // acquaintance's name ever sits in a plaintext column.
  .post("/", async (c) => {
    const token = inviteTokenFromBytes(crypto.getRandomValues(new Uint8Array(INVITE_TOKEN_BYTES)));
    const now = Date.now();
    const row: typeof invite.$inferInsert = {
      id: crypto.randomUUID(),
      tokenHash: await sha256Hex(token),
      createdAt: now,
      expiresAt: inviteExpiresAt(now),
    };
    await createDb(c.env.DB).insert(invite).values(row);
    // The raw token exists on the wire exactly once — here. D1 holds its hash.
    return c.json({ id: row.id, token, createdAt: row.createdAt, expiresAt: row.expiresAt }, 201);
  })
  // ----------------------------------------------------------------- revoke
  .delete("/:id", async (c) => {
    const id = inviteIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return fail(c, "validation_error");
    const gone = await createDb(c.env.DB)
      .delete(invite)
      .where(eq(invite.id, id.data))
      .returning({ id: invite.id });
    if (gone.length === 0) return fail(c, "not_found");
    return c.json({});
  });

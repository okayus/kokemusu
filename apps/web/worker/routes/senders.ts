import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { WORKER_ISSUER, WORKER_SUBJECT } from "../core/oidc";
import { parseScopes, type Scope } from "../core/pat";
import { createDb } from "../db";
import { sender } from "../db/schema";
import { fail } from "../lib/errors";
import { requireOperator, requireSession } from "../middleware/auth";
import type { Env } from "../types";

// Exported for direct unit tests (the D1-free harness stops at the gates).
export const createSenderSchema = z.object({
  name: z.string().trim().min(1).max(100),
  issuer: z.string().trim().regex(WORKER_ISSUER),
  subject: z.string().trim().regex(WORKER_SUBJECT),
});

const senderIdSchema = z.string().min(1).max(64);

/** What a registered Worker may do. Spelled out rather than SCOPES, so a scope added later is not granted on its own. */
const SENDER_SCOPES: Scope[] = ["post:write"];

const columns = {
  id: sender.id,
  name: sender.name,
  issuer: sender.issuer,
  subject: sender.subject,
  scopes: sender.scopes,
  createdAt: sender.createdAt,
  lastUsedAt: sender.lastUsedAt,
};

const toSummary = <T extends { scopes: string }>(row: T) => ({
  ...row,
  scopes: parseScopes(row.scopes),
});

// 送り側の登録 (features.md §7, ADR-0012). Gated like the PATs next door, for
// the same two reasons: a Bearer must not be able to let another sender in, and
// the free tier is shared by every 庭 (ADR-0011).
export const senderRoutes = new Hono<Env>()
  .use("*", requireSession, requireOperator)
  .get("/", async (c) => {
    const rows = await createDb(c.env.DB)
      .select(columns)
      .from(sender)
      .where(eq(sender.userId, c.get("userId")))
      .orderBy(desc(sender.createdAt));
    return c.json(rows.map(toSummary));
  })
  .post("/", async (c) => {
    const parsed = createSenderSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, "validation_error");

    const [row] = await createDb(c.env.DB)
      .insert(sender)
      .values({
        id: crypto.randomUUID(),
        userId: c.get("userId"),
        ...parsed.data,
        scopes: JSON.stringify(SENDER_SCOPES),
        createdAt: Date.now(),
      })
      .onConflictDoNothing({ target: [sender.issuer, sender.subject] })
      .returning(columns);
    if (!row) return fail(c, "sender_exists");
    return c.json(toSummary(row), 201);
  })
  .delete("/:id", async (c) => {
    const id = senderIdSchema.safeParse(c.req.param("id"));
    if (!id.success) return fail(c, "validation_error");
    // Not yours and nonexistent answer the same 404 — no existence oracle.
    const removed = await createDb(c.env.DB)
      .delete(sender)
      .where(and(eq(sender.id, id.data), eq(sender.userId, c.get("userId"))))
      .returning({ id: sender.id });
    return removed.length === 0 ? fail(c, "not_found") : c.json({});
  });

import { and, eq, exists, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createDb, type Db } from "../db";
import { postTags, tag } from "../db/schema";
import type { Env } from "../types";

/**
 * The stones there are to choose from, in the order of their norm. Archived
 * ones stay out, and so do those no 苔片 wears: a stone is minted only by
 * putting it on a 苔片, so an empty one is debris (a 付け替え emptied it, a typo
 * was taken off). The row stays — the same spelling stacked again lands on the
 * same stone (id, color).
 */
export function wornStones(db: Db, userId: string) {
  const worn = db
    .select({ one: sql`1` })
    .from(postTags)
    .where(eq(postTags.tagId, tag.id));
  return db
    .select({ id: tag.id, name: tag.name })
    .from(tag)
    .where(and(eq(tag.userId, userId), isNull(tag.archivedAt), exists(worn)))
    .orderBy(tag.norm);
}

// Session-guarded by the protected /api mount. Feeds the tag field's suggestions.
export const tagRoutes = new Hono<Env>().get("/", async (c) =>
  c.json(await wornStones(createDb(c.env.DB), c.get("userId"))),
);

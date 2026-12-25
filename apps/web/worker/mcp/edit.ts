// 編集する, as an エージェント does it (ADR-0013): it names only what it changes,
// and changes only a 苔片 that is still as it last saw it. The 画面's own edit,
// PATCH /api/posts/:id, sends the whole state instead, so there an omitted 石 or
// 向き is taken off.

import { and, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import { encryptBody } from "../core/crypto";
import { dayKey } from "../core/day";
import { decodeStacking, encodeStacking, patchStacking } from "../core/stacking";
import { parseTagNames } from "../core/tag";
import type { Db } from "../db";
import { post, postTags, tag } from "../db/schema";
import { createPostSchema, resolveTagRows, type Refused } from "../routes/posts";

/** Any of what 積む takes, by the same rules; what is left out stays. */
export const editFieldsSchema = createPostSchema.partial();

export type Edit = {
  id: string;
  /** The 苔片's `updatedAt` when the エージェント last saw it. */
  seen: number;
  fields: z.infer<typeof editFieldsSchema>;
};

/**
 * One edit as a batch: every statement holds only while the 苔片 is as it was
 * seen, so a write that slipped in since the check in editPost leaves all of
 * them without effect. The SELECT tells whether that happened; the UPDATE goes
 * last because it moves the `updated_at` the others compare. Exported for the
 * unit tests, which have no D1.
 */
export function editStatements(
  db: Db,
  input: {
    userId: string;
    id: string;
    seen: number;
    set: Partial<typeof post.$inferInsert>;
    /** Null leaves the 石 as they are. */
    stones: {
      newTags: Pick<typeof tag.$inferSelect, "id" | "name" | "norm" | "createdAt">[];
      ids: string[];
    } | null;
  },
) {
  const { stones } = input;
  const asSeen = and(
    eq(post.id, input.id),
    eq(post.userId, input.userId),
    eq(post.updatedAt, input.seen),
  );
  const seenPost = () => db.select({ id: post.id }).from(post).where(asSeen);
  const relink =
    stones === null
      ? []
      : [
          ...stones.newTags.map((t) =>
            db.insert(tag).select(
              db
                // Every column of `tag`, in its order: drizzle refuses anything else.
                .select({
                  id: sql<string>`${t.id}`.as("id"),
                  userId: post.userId,
                  name: sql<string>`${t.name}`.as("name"),
                  norm: sql<string>`${t.norm}`.as("norm"),
                  color: sql<null>`null`.as("color"),
                  emoji: sql<null>`null`.as("emoji"),
                  description: sql<null>`null`.as("description"),
                  archivedAt: sql<null>`null`.as("archived_at"),
                  createdAt: sql<number>`${t.createdAt}`.as("created_at"),
                })
                .from(post)
                .where(asSeen),
            ),
          ),
          db.delete(postTags).where(inArray(postTags.postId, seenPost())),
          ...stones.ids.map((tagId) =>
            db.insert(postTags).select(
              db
                .select({ postId: post.id, tagId: sql<string>`${tagId}`.as("tag_id") })
                .from(post)
                .where(asSeen),
            ),
          ),
        ];
  return [seenPost(), ...relink, db.update(post).set(input.set).where(asSeen)] as const;
}

/**
 * `absent`: no such 苔片 in this 庭. `changed`: it is not as it was seen, and
 * nothing of it is told — an エージェント without 読む may be the one asking.
 */
export async function editPost(
  db: Db,
  key: CryptoKey,
  userId: string,
  { id, seen, fields }: Edit,
): Promise<{ updatedAt: number } | { refused: Refused | "absent" | "changed" }> {
  const [row] = await db
    .select({
      firstDay: post.firstDay,
      lastDay: post.lastDay,
      thickness: post.thickness,
      updatedAt: post.updatedAt,
    })
    .from(post)
    .where(and(eq(post.id, id), eq(post.userId, userId)))
    .limit(1);
  if (row === undefined) return { refused: "absent" };
  if (row.updatedAt !== seen) return { refused: "changed" };

  const now = Date.now();
  const stacking = patchStacking(decodeStacking(row), fields, dayKey(now));
  if (stacking === null) return { refused: "days" };
  const wanted = fields.tags === undefined ? null : parseTagNames(fields.tags);
  if (wanted?.some((t) => t.norm === "")) return { refused: "tags" };
  const stones = wanted === null ? null : await resolveTagRows(db, userId, wanted, now);

  const updatedAt = Math.max(now, seen + 1);
  const [still] = await db.batch(
    editStatements(db, {
      userId,
      id,
      seen,
      set: {
        ...encodeStacking(stacking),
        ...(fields.kind === undefined ? {} : { kind: fields.kind }),
        ...(fields.body === undefined ? {} : { body: await encryptBody(fields.body, key) }),
        updatedAt,
      },
      stones: stones && { newTags: stones.newTags, ids: stones.resolved.map((t) => t.id) },
    }),
  );
  return still.length === 0 ? { refused: "changed" } : { updatedAt };
}

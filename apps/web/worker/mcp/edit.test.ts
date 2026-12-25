import { describe, expect, it } from "vitest";
import { createDb } from "../db";
import { editFieldsSchema, editStatements } from "./edit";

describe("editFieldsSchema", () => {
  it("fills in nothing for what an edit leaves out", () => {
    expect(editFieldsSchema.parse({})).toEqual({});
    expect(editFieldsSchema.parse({ kind: null })).toEqual({ kind: null });
  });

  it("keeps the rules of 積む for what an edit names", () => {
    expect(editFieldsSchema.safeParse({ body: "" }).success).toBe(false);
  });
});

describe("editStatements", () => {
  const asSeen = '("post"."id" = ? and "post"."user_id" = ? and "post"."updated_at" = ?)';
  const seenPost = `select "id" from "post" where ${asSeen}`;
  const params = ["p1", "g1", 100];

  const statements = (stones: Parameters<typeof editStatements>[1]["stones"]) =>
    editStatements(createDb(undefined as unknown as D1Database), {
      userId: "g1",
      id: "p1",
      seen: 100,
      set: { kind: "both", updatedAt: 200 },
      stones,
    }).map((s) => s.toSQL());

  it("writes only through the 苔片 as it was seen, and moves its updated_at last", () => {
    const newTags = [{ id: "t2", name: "New", norm: "new", createdAt: 200 }];
    expect(statements({ newTags, ids: ["t1", "t2"] })).toEqual([
      { sql: seenPost, params },
      {
        sql: `insert into "tag" ("id", "user_id", "name", "norm", "color", "emoji", "description", "archived_at", "created_at") select ? as "id", "user_id", ? as "name", ? as "norm", null as "color", null as "emoji", null as "description", null as "archived_at", ? as "created_at" from "post" where ${asSeen}`,
        params: ["t2", "New", "new", 200, ...params],
      },
      { sql: `delete from "post_tags" where "post_tags"."post_id" in (${seenPost})`, params },
      {
        sql: `insert into "post_tags" ("post_id", "tag_id") select "id", ? as "tag_id" from "post" where ${asSeen}`,
        params: ["t1", ...params],
      },
      {
        sql: `insert into "post_tags" ("post_id", "tag_id") select "id", ? as "tag_id" from "post" where ${asSeen}`,
        params: ["t2", ...params],
      },
      {
        sql: `update "post" set "kind" = ?, "updated_at" = ? where ${asSeen}`,
        params: ["both", 200, ...params],
      },
    ]);
  });

  it("leaves the 石 alone when the edit does not name them", () => {
    expect(statements(null).map((s) => s.sql.split(" ")[0])).toEqual(["select", "update"]);
  });
});

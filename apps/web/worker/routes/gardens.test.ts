import { describe, expect, it } from "vitest";
import { createDb } from "../db";
import { app } from "../index";
import { TEST_ORIGIN, testEnv } from "../test-support";
import { operatorGarden } from "./auth";
import { deleteInvitedGarden } from "./gardens";

// ADR-0011. The Node harness has no D1 (test-support.ts): these stay on the
// paths that answer before the database — mount order and the auth gates —
// and pin the SQL that keeps the 管理人's 庭 out of reach. Two real 庭 seeing
// each other's ids is e2e (e2e/invite.spec.ts) territory.

const errType = async (res: Response) =>
  ((await res.json()) as { error: { type: string } }).error.type;

describe("招待 and 庭 sit behind the auth gates", () => {
  for (const [method, path] of [
    ["GET", "/api/invites"],
    ["POST", "/api/invites"],
    ["DELETE", "/api/invites/some-id"],
    ["GET", "/api/gardens"],
    ["DELETE", "/api/gardens/some-id"],
  ] as const) {
    it(`${method} ${path} without a session is 401 (mounted, gated)`, async () => {
      const res = await app.request(path, { method, headers: { Origin: TEST_ORIGIN } }, testEnv());
      expect(res.status).toBe(401);
      expect(await errType(res)).toBe("unauthorized");
    });
  }

  it("a Bearer request cannot mint an 招待 (no PAT can be live without PAT_PEPPER)", async () => {
    const res = await app.request(
      "/api/invites",
      { method: "POST", headers: { Authorization: "Bearer kokemusu_pat_wellformed-but-dead" } },
      testEnv(),
    );
    expect(res.status).toBe(401);
  });
});

describe("the SQL that keeps the 管理人's 庭 apart", () => {
  const db = createDb(undefined as unknown as D1Database);

  it("the 管理人's door reaches only the row whose invited_at is NULL", () => {
    const { sql } = operatorGarden(db).toSQL();
    expect(sql).toMatch(/from "user" where "user"\."invited_at" is null limit \?$/);
  });

  it("deleting a 庭 can only ever take a 招かれた庭", () => {
    expect(deleteInvitedGarden(db, "g1").toSQL()).toEqual({
      sql: 'delete from "user" where ("user"."id" = ? and "user"."invited_at" is not null) returning "id"',
      params: ["g1"],
    });
  });
});

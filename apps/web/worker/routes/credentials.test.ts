import { Hono } from "hono";
import { sign } from "hono/jwt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../db";
import { credential, session, user } from "../db/schema";
import { app } from "../index";
import { issueSession } from "../middleware/session";
import { memoryD1, TEST_ORIGIN, TEST_SECRET, testEnv } from "../test-support";
import type { Env } from "../types";

// Who is still signed in after DELETE /api/auth/credentials/:id. Two browsers
// going through it on a real D1 are e2e/passkey-removal.spec.ts.

const LIFE_MS = 30 * 86_400_000;

/** What a 庭 starts with: a browser here and one on a lost 端末, a passkey each, and a third browser. */
const whole = (garden: string) => ({
  passkeys: [`${garden}-here`, `${garden}-lost`],
  sessions: [`${garden}-here`, `${garden}-lost`, `${garden}-third`],
});

/** The 管理人's 庭 and a 招かれた庭, both `whole`. */
async function twoGardens() {
  const { DB, sqlite } = memoryD1();
  const db = createDb(DB);
  const now = Date.now();
  for (const [garden, invitedAt] of [["operator", null], ["guest", now]] as const) {
    const own = { userId: garden, createdAt: now };
    const { passkeys, sessions } = whole(garden);
    await db.insert(user).values({ id: garden, displayName: garden, createdAt: now, invitedAt });
    await db
      .insert(credential)
      .values(passkeys.map((id) => ({ ...own, id, publicKey: "", counter: 0, backedUp: false })));
    await db.insert(session).values(sessions.map((id) => ({ ...own, id, expiresAt: now + LIFE_MS })));
  }

  const ids = (table: "credential" | "session", garden: string) =>
    sqlite
      .prepare(`SELECT id FROM ${table} WHERE user_id = ? ORDER BY id`)
      .all(garden)
      .map((row) => row["id"]);
  const held = (garden: string) => ({
    passkeys: ids("credential", garden),
    sessions: ids("session", garden),
  });

  /** Remove a passkey from the browser that holds the session `sid`. */
  const remove = async (sid: string, passkey: string) => {
    const exp = Math.floor((now + LIFE_MS) / 1000);
    const token = await sign({ sid, aud: "kokemusu:session", exp }, TEST_SECRET);
    const res = await app.request(
      `/api/auth/credentials/${passkey}`,
      { method: "DELETE", headers: { Origin: TEST_ORIGIN, Cookie: `session=${token}` } },
      testEnv({ DB }),
    );
    const { error } = (await res.json()) as { error?: { type: string } };
    return error ? `${res.status} ${error.type}` : res.status;
  };

  return { DB, sqlite, held, remove };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("removing a passkey", () => {
  it.each([
    ["operator", "guest"],
    ["guest", "operator"],
  ])("signs every other browser out of the %s's 庭, and none out of the %s's", async (garden, other) => {
    const { held, remove } = await twoGardens();
    expect(await remove(`${garden}-here`, `${garden}-lost`)).toBe(200);
    expect(held(garden)).toEqual({ passkeys: [`${garden}-here`], sessions: [`${garden}-here`] });
    expect(held(other)).toEqual(whole(other));
  });

  it.each([
    ["an unknown passkey", "nowhere"],
    ["another 庭's passkey", "guest-lost"],
  ])("signs nobody out when asked for %s", async (_, passkey) => {
    const { held, remove } = await twoGardens();
    expect(await remove("operator-here", passkey)).toBe("404 not_found");
    expect(held("operator")).toEqual(whole("operator"));
    expect(held("guest")).toEqual(whole("guest"));
  });

  it.each([
    ["that one", "operator-here", "400 last_credential"],
    ["another 庭's", "guest-lost", "404 not_found"],
  ])("signs nobody out of a 庭 with one passkey when asked for %s", async (_, passkey, answer) => {
    const { sqlite, held, remove } = await twoGardens();
    sqlite.exec("DELETE FROM credential WHERE id = 'operator-lost'");
    expect(await remove("operator-here", passkey)).toBe(answer);
    expect(held("operator")).toEqual({ ...whole("operator"), passkeys: ["operator-here"] });
    expect(held("guest")).toEqual(whole("guest"));
  });

  it("answers 404 when tried again after it worked, with one passkey left", async () => {
    const { held, remove } = await twoGardens();
    expect(await remove("operator-here", "operator-lost")).toBe(200);
    expect(await remove("operator-here", "operator-lost")).toBe("404 not_found");
    expect(held("operator")).toEqual({ passkeys: ["operator-here"], sessions: ["operator-here"] });
  });

  it("leaves one when two browsers remove each other's at once", async () => {
    const { DB, held, remove } = await twoGardens();
    // The other one's removal lands once this request is let in, before its writes.
    const batch = DB.batch.bind(DB);
    vi.spyOn(DB, "batch").mockImplementationOnce(async (statements) => {
      expect(await remove("operator-lost", "operator-here")).toBe(200);
      return batch(statements);
    });
    expect(await remove("operator-here", "operator-lost")).toBe("400 last_credential");
    expect(held("operator")).toEqual({ passkeys: ["operator-lost"], sessions: ["operator-lost"] });
  });

  it.each(["credential", "session"])(
    "changes nothing when D1 fails on a %s, and the next try does it all",
    async (table) => {
      const { sqlite, held, remove } = await twoGardens();
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      sqlite.exec(
        `CREATE TRIGGER down BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'D1 is down'); END`,
      );
      expect(await remove("operator-here", "operator-lost")).toBe("500 internal");
      expect(logged).toHaveBeenCalledOnce();
      expect(held("operator")).toEqual(whole("operator"));

      sqlite.exec("DROP TRIGGER down");
      expect(await remove("operator-here", "operator-lost")).toBe(200);
      expect(held("operator")).toEqual({ passkeys: ["operator-here"], sessions: ["operator-here"] });
    },
  );
});

describe("a login that finishes after its passkey is removed", () => {
  it("signs nobody in, where one with a passkey still there does", async () => {
    const { DB, held } = await twoGardens();
    const finish = async (passkey: string) => {
      const login = new Hono<Env>().post("/", async (c) => c.json(await issueSession(c, passkey)));
      const res = await login.request("/", { method: "POST" }, testEnv({ DB }));
      return { issued: await res.json(), cookie: res.headers.get("Set-Cookie") };
    };
    expect(await finish("removed")).toEqual({ issued: false, cookie: null });
    expect(held("operator")).toEqual(whole("operator"));
    expect(held("guest")).toEqual(whole("guest"));

    expect(await finish("guest-lost")).toEqual({
      issued: true,
      cookie: expect.stringMatching(/^session=/),
    });
    expect(held("operator")).toEqual(whole("operator"));
    expect(held("guest").sessions).toHaveLength(whole("guest").sessions.length + 1);
  });
});

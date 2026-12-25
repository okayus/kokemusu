import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { E2E_INITIAL_REGISTRATION_TOKEN, E2E_ORIGIN } from "./env";
import { executeSql, queryRows } from "./helpers/db";
import { enableVirtualAuthenticator } from "./helpers/webauthn";

// 招待 (ADR-0011) end to end, and the wall between two 庭 — the condition the
// 管理人 opened the door on: nothing of the 管理人's 庭 reaches a 招かれた庭.
// The 管理人 makes a link in the settings → a browser of its own (its own
// passkey) opens it and makes its 庭 → from there every route is asked about
// the 管理人's 苔片, 石, PAT, 送り側, passkey and 庭 by id, and answers 404, 403 or
// nothing → a used link and a revoked one open no door, an 招待 opened while
// logged in stays unused, a second 庭 is removed by the 管理人 → the 招かれた人
// leaves, and the CASCADE takes the 庭. A request a route refuses before
// reading its body carries none — wrangler dev's proxy turns an unread body
// into a 500 on the next request (e2e/README.md).

type Answer = { status: number; json: unknown };

/** A same-origin fetch from the page: its session cookie, its Origin. */
const call = (page: Page, method: string, path: string, body?: unknown): Promise<Answer> =>
  page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      return { status: res.status, json: (await res.json().catch(() => null)) as unknown };
    },
    { method, path, body },
  );

const errorType = (a: Answer) => (a.json as { error?: { type?: string } } | null)?.error?.type;

const panelOf = (page: Page, summary: string): Locator =>
  page.locator("details.panel").filter({ has: page.locator("summary", { hasText: summary }) });

/** Open a settings panel by its summary, leaving an open one open. */
async function openPanel(page: Page, summary: string): Promise<Locator> {
  const panel = panelOf(page, summary);
  if (!(await panel.evaluate((d) => (d as HTMLDetailsElement).open))) {
    await panel.locator("summary").click();
  }
  return panel;
}

/** The 管理人's 招待 panel makes a link and shows it once (a new one each time). */
async function makeInviteLink(page: Page, previous = ""): Promise<string> {
  const panel = await openPanel(page, "招待（知り合いの庭）");
  await panel.getByRole("button", { name: "招待リンクを作る" }).click();
  const shown = panel.locator(".token-once code");
  await expect(shown).toBeVisible();
  if (previous !== "") await expect(shown).not.toHaveText(previous);
  return (await shown.textContent()) ?? "";
}

/** Someone with no 庭 yet opens the link in a browser of their own and makes one. */
async function join(
  browser: Browser,
  link: string,
  name: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await enableVirtualAuthenticator(page);
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "招待されています" })).toBeVisible();
  await expect(page.getByText("あなたの庭の本文を読める立場にあります")).toBeVisible();
  await page.getByLabel("表示名").fill(name);
  await page.getByRole("button", { name: "パスキーを作って庭をつくる" }).click();
  await expect(page.getByText(`${name} の庭。`)).toBeVisible();
  return { context, page };
}

test("招待: a link makes a new 庭, the wall holds, and a 招かれた庭 can be left or removed", async ({
  page,
  browser,
  request,
}) => {
  // The 管理人: the registration token's door adds this passkey to the 管理人's
  // 庭 when an earlier spec made it, or makes it on a fresh DB.
  await enableVirtualAuthenticator(page);
  await page.goto("/");
  await page.getByText("初回登録（登録トークンが必要）").click();
  await page.getByLabel("表示名").fill("e2e-operator");
  await page.getByLabel("登録トークン").fill(E2E_INITIAL_REGISTRATION_TOKEN);
  await page.getByRole("button", { name: "パスキーを作って登録" }).click();
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();
  const operator = (await call(page, "GET", "/api/auth/me")).json as { id: string; operator: boolean };
  expect(operator.operator).toBe(true);

  // What the 管理人's 庭 holds, by id: a 苔片 on a 石, a PAT, a registered 送り側, a passkey.
  const seeded = await call(page, "POST", "/api/posts", { body: "管理人だけの苔片", tags: ["管理人の石"] });
  expect(seeded.status).toBe(201);
  const opPost = seeded.json as { id: string; tags: { id: string }[] };
  const opTagId = opPost.tags[0]?.id ?? "";
  const minted = await call(page, "POST", "/api/tokens", { name: "e2e-invite-operator" });
  expect(minted.status).toBe(201);
  const opTokenId = (minted.json as { id: string }).id;
  const registered = await call(page, "POST", "/api/senders", {
    name: "e2e-invite-worker",
    issuer: `https://oidc.cloudflare.com/accounts/${"a".repeat(32)}`,
    subject: `worker:${"1".repeat(32)}`,
  });
  expect(registered.status).toBe(201);
  const opSenderId = (registered.json as { id: string }).id;
  const opCredId = ((await call(page, "GET", "/api/auth/credentials")).json as { id: string }[])[0]?.id ?? "";

  const contexts: BrowserContext[] = [];
  try {
    // ---- an 招待, made in the settings and shown once; D1 holds its hash only
    const link = await makeInviteLink(page);
    expect(link).toMatch(/^http:\/\/localhost:5183\/%E6%8B%9B%E5%BE%85#token=[A-Za-z0-9_-]{43}$/);
    const atRest = queryRows<{ token_hash: string }>("SELECT token_hash FROM invite");
    expect(atRest).toHaveLength(1);
    expect(atRest[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(atRest)).not.toContain(link.split("#token=")[1] ?? "");

    // ---- the 招かれた人, in a browser of its own with a passkey of its own
    const a = await join(browser, link, "e2e-guest");
    contexts.push(a.context);
    const guest = a.page;
    // The link left the address bar with the 招待 used up.
    expect(new URL(guest.url()).pathname).toBe("/");
    expect(new URL(guest.url()).hash).toBe("");
    const guestMe = (await call(guest, "GET", "/api/auth/me")).json as { id: string; operator: boolean };
    expect(guestMe.operator).toBe(false);
    expect(guestMe.id).not.toBe(operator.id);
    const invitedAt = queryRows<{ invited_at: number | null }>(
      `SELECT invited_at FROM user WHERE id = '${guestMe.id}'`,
    );
    expect(invitedAt[0]?.invited_at).toBeGreaterThan(0);
    expect(queryRows("SELECT id FROM invite")).toHaveLength(0);

    // Its settings: passkeys and the way out — no 招待, no エージェント, no PAT, no 送り側.
    await expect(panelOf(guest, "パスキー（端末）")).toHaveCount(1);
    await expect(panelOf(guest, "この庭を消す")).toHaveCount(1);
    await expect(panelOf(guest, "招待（知り合いの庭）")).toHaveCount(0);
    await expect(panelOf(guest, "エージェント（MCP）")).toHaveCount(0);
    await expect(panelOf(guest, "API トークン（PAT）")).toHaveCount(0);
    await expect(panelOf(guest, "送り側の Worker（OIDC）")).toHaveCount(0);
    // Its 庭 starts empty: the 管理人's 苔片 is nowhere on its screen.
    await expect(guest.getByText("管理人だけの苔片")).toHaveCount(0);

    const own = await call(guest, "POST", "/api/posts", { body: "招かれた庭の苔片", tags: ["招かれた石"] });
    expect(own.status).toBe(201);
    const guestPost = own.json as { id: string; tags: { id: string }[] };
    const guestTagId = guestPost.tags[0]?.id ?? "";

    // ---- the wall, route by route, asked about the 管理人's ids and names
    const feed = (await call(guest, "GET", "/api/posts")).json as { posts: { id: string }[] };
    expect(feed.posts.map((p) => p.id)).toEqual([guestPost.id]);
    for (const q of [`tag=${encodeURIComponent("管理人の石")}`, `tags=${opTagId},${guestTagId}`]) {
      const narrowed = (await call(guest, "GET", `/api/posts?${q}`)).json as { posts: unknown[] };
      expect(narrowed.posts, q).toEqual([]);
      expect((await call(guest, "GET", `/api/posts/count?${q}`)).json, q).toEqual({ count: 0 });
    }
    // Writes through the 管理人's 苔片 or 石 land nowhere (both read their body first).
    expect((await call(guest, "PATCH", `/api/posts/${opPost.id}`, { body: "書き換え" })).status).toBe(404);
    expect((await call(guest, "DELETE", `/api/posts/${opPost.id}`)).status).toBe(404);
    const retag = await call(guest, "PATCH", `/api/posts?tag=${encodeURIComponent("管理人の石")}`, {
      add: ["乗っ取り"],
    });
    expect(retag.json).toEqual({ matched: 0, changed: 0 });
    // The 石, the 総草, the 年表 and the つながり know only the 招かれた石.
    const tags = (await call(guest, "GET", "/api/tags")).json as { name: string }[];
    expect(tags.map((t) => t.name)).toEqual(["招かれた石"]);
    expect(((await call(guest, "GET", "/api/stats/heatmap")).json as { total: number }).total).toBe(1);
    const chronicle = (await call(guest, "GET", "/api/stats/timeline")).json as {
      rows: { tags: { name: string }[] }[];
    };
    expect(chronicle.rows.flatMap((r) => r.tags.map((t) => t.name))).toEqual(["招かれた石"]);
    for (const q of [`focus=${opTagId}`, `tags=${opTagId},${guestTagId}`]) {
      const rows = ((await call(guest, "GET", `/api/stats/timeline?${q}`)).json as { rows: unknown[] }).rows;
      expect(rows, q).toEqual([]);
    }
    const graph = (await call(guest, "GET", "/api/stats/graph")).json as { nodes: { name: string }[] };
    expect(graph.nodes.map((n) => n.name)).toEqual(["招かれた石"]);
    // The 管理人's passkey is not in its list, and does not die from here.
    const creds = (await call(guest, "GET", "/api/auth/credentials")).json as { id: string }[];
    expect(creds.map((c) => c.id)).not.toContain(opCredId);
    expect(creds).toHaveLength(1);
    const credDelete = await call(guest, "DELETE", `/api/auth/credentials/${encodeURIComponent(opCredId)}`);
    expect(credDelete.status).not.toBe(200);
    // PATs, 送り側, 許可, Client IDs, 招待 and the list of 庭 are the 管理人's alone;
    // another 庭 is not found.
    for (const [method, path] of [
      ["GET", "/api/tokens"],
      ["POST", "/api/tokens"],
      ["DELETE", `/api/tokens/${opTokenId}`],
      ["GET", "/api/senders"],
      ["POST", "/api/senders"],
      ["DELETE", `/api/senders/${opSenderId}`],
      ["GET", "/api/grants"],
      ["POST", "/api/grants"],
      ["POST", "/api/grants/request"],
      ["DELETE", "/api/grants/some-id"],
      ["GET", "/api/agents"],
      ["POST", "/api/agents"],
      ["DELETE", "/api/agents/some-id"],
      ["GET", "/api/invites"],
      ["POST", "/api/invites"],
      ["GET", "/api/gardens"],
    ] as const) {
      const answer = await call(guest, method, path);
      expect(answer.status, `${method} ${path}`).toBe(403);
      expect(errorType(answer), `${method} ${path}`).toBe("operator_only");
    }
    expect((await call(guest, "DELETE", `/api/gardens/${operator.id}`)).status).toBe(404);
    // Nothing of the 管理人's moved: its 苔片 reads as it was, on its one 石, and
    // the 管理人's own feed holds none of the 招かれた庭's.
    const opFeed = (await call(page, "GET", "/api/posts")).json as {
      posts: { id: string; body: string; tags: { name: string }[] }[];
    };
    const mine = opFeed.posts.find((p) => p.id === opPost.id);
    expect(mine?.body).toBe("管理人だけの苔片");
    expect(mine?.tags.map((t) => t.name)).toEqual(["管理人の石"]);
    expect(opFeed.posts.map((p) => p.id)).not.toContain(guestPost.id);
    expect(queryRows(`SELECT id FROM credential WHERE id = '${opCredId}'`)).toHaveLength(1);
    expect(queryRows(`SELECT id FROM api_token WHERE id = '${opTokenId}' AND revoked_at IS NULL`)).toHaveLength(1);
    expect(queryRows(`SELECT id FROM sender WHERE id = '${opSenderId}'`)).toHaveLength(1);

    // ---- the 管理人's list: the 庭 it made, and no 招待 left to use
    await page.reload();
    const invites = await openPanel(page, "招待（知り合いの庭）");
    await expect(invites.locator(".gardens li", { hasText: "e2e-guest" })).toBeVisible();
    await expect(invites.getByText("ありません。", { exact: true })).toBeVisible();

    // ---- a used link opens no door
    const late = await browser.newContext();
    contexts.push(late);
    const latePage = await late.newPage();
    await enableVirtualAuthenticator(latePage);
    await latePage.goto(link);
    await latePage.getByLabel("表示名").fill("e2e-late");
    await latePage.getByRole("button", { name: "パスキーを作って庭をつくる" }).click();
    await expect(latePage.getByRole("alert")).toContainText("この招待リンクは使えません");
    expect(queryRows("SELECT id FROM user WHERE display_name = 'e2e-late'")).toHaveLength(0);

    // ---- a revoked link opens no door either
    const revokedLink = await makeInviteLink(page, link);
    await invites.locator(".invites li").getByRole("button", { name: "取り消す" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "取り消す" }).click();
    await expect(invites.getByText("ありません。", { exact: true })).toBeVisible();
    expect(queryRows("SELECT id FROM invite")).toHaveLength(0);
    const revokedBegin = await request.post("/api/auth/register/begin", {
      headers: { Origin: E2E_ORIGIN },
      data: { displayName: "e2e-revoked", inviteToken: revokedLink.split("#token=")[1] ?? "" },
    });
    expect(revokedBegin.status()).toBe(403);
    expect(((await revokedBegin.json()) as { error: { type: string } }).error.type).toBe("invite_invalid");

    // ---- an 招待 opened while logged in stays unused, with a word
    const secondLink = await makeInviteLink(page);
    await page.goto(secondLink);
    await expect(page.locator(".bar-notice")).toContainText("ログイン中なので招待リンクは使いませんでした");
    expect(new URL(page.url()).pathname).toBe("/");
    expect(queryRows("SELECT id FROM invite")).toHaveLength(1);

    // ---- a second 庭, removed by the 管理人; its browser is logged out
    const b = await join(browser, secondLink, "e2e-guest-b");
    contexts.push(b.context);
    const bId = ((await call(b.page, "GET", "/api/auth/me")).json as { id: string }).id;
    await page.reload();
    const again = await openPanel(page, "招待（知り合いの庭）");
    await again
      .locator(".gardens li", { hasText: "e2e-guest-b" })
      .getByRole("button", { name: "庭を消す" })
      .click();
    await page.getByRole("dialog").getByRole("button", { name: "庭を消す" }).click();
    await expect(again.locator(".gardens li", { hasText: "e2e-guest-b" })).toHaveCount(0);
    expect(queryRows(`SELECT id FROM user WHERE id = '${bId}'`)).toHaveLength(0);
    expect(queryRows(`SELECT id FROM session WHERE user_id = '${bId}'`)).toHaveLength(0);
    await b.page.reload();
    await expect(b.page.getByRole("button", { name: "パスキーでログイン" })).toBeVisible();

    // ---- the 管理人's own 庭 is not deletable here, not even by the 管理人
    expect((await call(page, "DELETE", `/api/gardens/${operator.id}`)).status).toBe(404);
    expect((await call(page, "GET", "/api/auth/me")).status).toBe(200);

    // ---- the 招かれた人 leaves; the CASCADE takes the whole 庭
    const leave = await openPanel(guest, "この庭を消す");
    await leave.locator("button.danger", { hasText: "この庭を消す" }).click();
    await guest.getByRole("dialog").getByRole("button", { name: "消す", exact: true }).click();
    await expect(guest.getByRole("button", { name: "パスキーでログイン" })).toBeVisible();
    for (const where of [
      "user WHERE id",
      "post WHERE user_id",
      "tag WHERE user_id",
      "credential WHERE user_id",
      "session WHERE user_id",
    ]) {
      expect(queryRows(`SELECT 1 FROM ${where} = '${guestMe.id}'`), where).toHaveLength(0);
    }
    expect(queryRows(`SELECT 1 FROM post_tags WHERE post_id = '${guestPost.id}'`)).toHaveLength(0);
  } finally {
    for (const context of contexts) await context.close();
    // Leave the DB as the later specs expect it (pat.spec counts api_token rows, senders.spec sender's).
    executeSql(
      [
        `DELETE FROM post WHERE id = '${opPost.id}'`,
        `DELETE FROM tag WHERE id = '${opTagId}'`,
        `DELETE FROM api_token WHERE id = '${opTokenId}'`,
        `DELETE FROM sender WHERE id = '${opSenderId}'`,
        "DELETE FROM user WHERE invited_at IS NOT NULL",
        "DELETE FROM invite",
      ].join("; "),
    );
  }
});

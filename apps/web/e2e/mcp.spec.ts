import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { E2E_INITIAL_REGISTRATION_TOKEN, E2E_ORIGIN } from "./env";
import { executeSql, queryRows } from "./helpers/db";
import { enableVirtualAuthenticator } from "./helpers/webauthn";

// 許可 (ADR-0013) end to end, with this spec for the エージェント: the 管理人 issues
// it a Client ID in the settings → it knows only the URL of /mcp and is led from
// there → /authorize waits through a login, and gives nothing until something is
// ticked → the code buys a token → the tools stack, read and edit real rows, and
// refuse an edit of what has changed since → the token opens nothing under /api →
// taking the 許可 back shuts /mcp and ends the refresh.
//
// What each 許可 offers and what the gates refuse are worker/routes/mcp.test.ts's.
// An エージェント that publishes its own Client ID needs https and the network, so
// it is worker/routes/grants.test.ts's.

const CALLBACK = "http://localhost:7777/oauth/callback";
const REVISION = "2026-07-28";

test("許可: a consent opens /mcp as far as it goes, and taking it back shuts it", async ({
  page,
  playwright,
}) => {
  await enableVirtualAuthenticator(page);
  await page.goto("/");
  await page.getByText("初回登録（登録トークンが必要）").click();
  await page.getByLabel("表示名").fill("e2e-mcp");
  await page.getByLabel("登録トークン").fill(E2E_INITIAL_REGISTRATION_TOKEN);
  await page.getByRole("button", { name: "パスキーを作って登録" }).click();
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();

  // KV outlives the reset of D1: a run that failed left its Client ID behind.
  const left = (await (await page.request.get("/api/agents")).json()) as { id: string }[];
  for (const { id } of left) {
    await page.request.delete(`/api/agents/${id}`, { headers: { Origin: E2E_ORIGIN } });
  }

  // ---- a Client ID, issued in the settings
  const panel = page
    .locator("details.panel")
    .filter({ has: page.locator("summary", { hasText: "エージェント（MCP）" }) });
  await panel.locator("summary").click();
  await expect(panel.locator(".token-once code")).toHaveText(`${E2E_ORIGIN}/mcp`);
  await expect(panel.getByText("まだ発行していません。")).toBeVisible();
  const redirectUri = panel.getByLabel("リダイレクト URI");
  const issue = panel.getByRole("button", { name: "発行" });
  await panel.getByLabel("エージェントの名前").fill("e2e-agent");
  // The browser stops plain http to anywhere but this machine.
  await redirectUri.fill("http://agent.example/callback");
  await issue.click();
  expect(
    await redirectUri.evaluate((input) => (input as HTMLInputElement).validity.patternMismatch),
  ).toBe(true);
  // No port: an エージェント picks one as it starts.
  await redirectUri.fill("http://localhost/oauth/callback");
  await issue.click();
  const issued = panel.locator(".agents li", { hasText: "e2e-agent" });
  await expect(issued).toBeVisible();
  const clientId = (await issued.locator("code").textContent()) ?? "";

  // ---- from the URL of /mcp to where to ask
  const agent = await playwright.request.newContext({ baseURL: E2E_ORIGIN });
  const door = await agent.post("/mcp");
  expect(door.status()).toBe(401);
  const lead = /resource_metadata="([^"]+)"/.exec(door.headers()["www-authenticate"] ?? "")?.[1];
  const resource = (await (await agent.get(lead ?? "")).json()) as {
    resource: string;
    authorization_servers: string[];
  };
  const metadata = `${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`;
  const server = (await (await agent.get(metadata)).json()) as {
    authorization_endpoint: string;
    token_endpoint: string;
  };

  // ---- /authorize, opened logged out: the request waits through the login
  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page.getByRole("button", { name: "パスキーでログイン" })).toBeVisible();
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope: "post:read post:write",
    state: "e2e-state",
    resource: resource.resource,
  });
  await page.goto(`${server.authorization_endpoint}?${query}`);
  await expect(page.getByText("ログインすると、エージェントに許可を出す画面が開きます。")).toBeVisible();
  await page.getByRole("button", { name: "パスキーでログイン" }).click();
  await expect(page.getByRole("heading", { name: "「e2e-agent」に許可を出しますか" })).toBeVisible();
  await expect(page.getByText("この庭で発行したもの")).toBeVisible();
  await expect(page.locator(".badge", { hasText: "求められている" })).toHaveCount(2);
  const refusal = new URL(
    (await page.getByRole("link", { name: "許可しない" }).getAttribute("href")) ?? "",
  );
  expect(refusal.origin + refusal.pathname).toBe(CALLBACK);
  expect(refusal.searchParams.get("error")).toBe("access_denied");

  // ---- nothing is given until something is ticked
  const allow = page.getByRole("button", { name: "許可する" });
  await allow.click();
  await expect(page.getByRole("alert")).toHaveText("許可することを、1 つは選んでください。");
  for (const name of ["読む", "積む", "編集する"]) await page.getByRole("checkbox", { name }).check();
  await page.route(
    (url) => url.origin === new URL(CALLBACK).origin,
    (route) => route.fulfill({ contentType: "text/plain", body: "back at the agent" }),
  );
  await allow.click();
  await page.waitForURL((url) => url.origin === new URL(CALLBACK).origin);
  const back = new URL(page.url()).searchParams;
  expect(back.get("state")).toBe("e2e-state");

  const bought = await agent.post(server.token_endpoint, {
    form: {
      grant_type: "authorization_code",
      client_id: clientId,
      code: back.get("code") ?? "",
      code_verifier: verifier,
      redirect_uri: CALLBACK,
    },
  });
  expect(bought.status()).toBe(200);
  const tokens = (await bought.json()) as { access_token: string; refresh_token: string };
  const bearer = { Authorization: `Bearer ${tokens.access_token}` };

  /** Call a tool; `value` is what it tells, parsed, or null when it refuses. */
  const call = async <T>(name: string, args: object) => {
    const res = await agent.post(resource.resource, {
      headers: {
        ...bearer,
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": REVISION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": name,
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": REVISION,
            "io.modelcontextprotocol/clientInfo": { name: "e2e", version: "0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      },
    });
    const { result } = (await res.json()) as {
      result: { isError?: boolean; content: { text: string }[] };
    };
    const text = result.content[0]?.text ?? "";
    return { text, value: result.isError ? null : (JSON.parse(text) as T) };
  };
  type Receipt = { id: string; updatedAt: number };
  type Post = Receipt & { body: string; tags: string[]; kind: string | null };

  try {
    // ---- 積む and 読む: what lands is what comes back, and is sealed at rest
    const stacked = (
      await call<Receipt>("create_post", {
        body: "エージェントが積んだ",
        tags: ["e2e-mcp"],
        kind: "output",
      })
    ).value;
    const id = stacked?.id ?? "";
    const list = async (tag: string) =>
      (await call<{ posts: Post[] }>("list_posts", { tags: [tag] })).value?.posts;
    expect(await list("e2e-mcp")).toMatchObject([
      {
        id,
        body: "エージェントが積んだ",
        tags: ["e2e-mcp"],
        kind: "output",
        updatedAt: stacked?.updatedAt,
      },
    ]);
    const [atRest] = queryRows<{ body: string }>(`SELECT body FROM post WHERE id = '${id}'`);
    expect(atRest?.body).toMatch(/^k1\./);

    // ---- 編集する: what is left out stays, and a new 石 is made on the way
    const reworded = (
      await call<Receipt>("edit_post", {
        id,
        updatedAt: stacked?.updatedAt,
        body: "エージェントが編集した",
      })
    ).value;
    const get = async () => (await call<Post>("get_post", { id })).value;
    expect(await get()).toMatchObject({
      body: "エージェントが編集した",
      tags: ["e2e-mcp"],
      kind: "output",
      updatedAt: reworded?.updatedAt,
    });
    const retagged = (
      await call<Receipt>("edit_post", {
        id,
        updatedAt: reworded?.updatedAt,
        tags: ["e2e-mcp-new"],
      })
    ).value;
    expect(await list("e2e-mcp")).toEqual([]);
    expect(await list("e2e-mcp-new")).toMatchObject([
      { id, body: "エージェントが編集した", tags: ["e2e-mcp-new"], kind: "output" },
    ]);

    // ---- but not over what has changed since it was seen
    const stale = await call("edit_post", { id, updatedAt: stacked?.updatedAt, body: "古い文面" });
    expect(stale.value).toBeNull();
    expect(stale.text).toContain("書き換わっている");
    expect(await get()).toMatchObject({
      body: "エージェントが編集した",
      updatedAt: retagged?.updatedAt,
    });

    for (const path of ["/api/auth/me", "/api/posts"]) {
      expect((await agent.get(path, { headers: bearer })).status(), path).toBe(401);
    }

    // ---- the 管理人 sees the 苔片 and the 許可, and takes the 許可 back
    await page.goto("/");
    await expect(page.locator("li.post", { hasText: "エージェントが編集した" })).toBeVisible();
    await panel.locator("summary").click();
    const grant = panel.locator(".agents li", { hasText: "使われなければ" });
    await expect(grant.locator(".badge")).toHaveText(["読む", "積む", "編集する"]);
    await grant.getByRole("button", { name: "取り消す" }).click();
    const confirm = page.getByRole("dialog");
    await expect(confirm).toContainText("「e2e-agent」の許可を取り消します。");
    await confirm.getByRole("button", { name: "取り消す" }).click();
    await expect(panel.getByText("まだありません。")).toBeVisible();
    expect((await agent.post("/mcp", { headers: bearer })).status()).toBe(401);
    const refresh = await agent.post(server.token_endpoint, {
      form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token },
    });
    expect(refresh.status()).toBe(400);

    await issued.getByRole("button", { name: "削除" }).click();
    await confirm.getByRole("button", { name: "削除する" }).click();
    await expect(panel.getByText("まだ発行していません。")).toBeVisible();
  } finally {
    await agent.dispose();
    executeSql(
      [
        "DELETE FROM post WHERE id IN (SELECT post_id FROM post_tags JOIN tag ON tag.id = tag_id WHERE tag.name LIKE 'e2e-mcp%')",
        "DELETE FROM tag WHERE name LIKE 'e2e-mcp%'",
      ].join("; "),
    );
  }
});

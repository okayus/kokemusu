import { expect, test } from "@playwright/test";
import { E2E_INITIAL_REGISTRATION_TOKEN } from "./env";
import { queryRows } from "./helpers/db";
import { enableVirtualAuthenticator } from "./helpers/webauthn";

// 送り側の登録 (features.md §7, ADR-0012) as the 管理人 does it: register a Worker
// in the settings → it is at rest as typed, and only once → 登録を外す takes the
// row, and the Worker's name on a token opens nothing. The accepted path is not
// here, since only Cloudflare can sign for a Worker: worker/middleware/oidc.test.ts
// walks it with keys of its own. No token names the Worker WHILE it is
// registered, because that sends the Worker out to fetch Cloudflare's keys.

const ISSUER = `https://oidc.cloudflare.com/accounts/${"a".repeat(32)}`;
const SUBJECT = `worker:${"1".repeat(32)}`;

/** A token in the shape the Worker would send, signed by nobody. */
function unsignedToken(): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "ES256", kid: "none", typ: "JWT" })}.${part({ iss: ISSUER, sub: SUBJECT })}.AA`;
}

test("送り側の登録: a Worker is registered by its identity, once, and removed", async ({
  page,
  request,
}) => {
  await enableVirtualAuthenticator(page);
  await page.goto("/");
  await page.getByText("初回登録（登録トークンが必要）").click();
  await page.getByLabel("表示名").fill("e2e-senders");
  await page.getByLabel("登録トークン").fill(E2E_INITIAL_REGISTRATION_TOKEN);
  await page.getByRole("button", { name: "パスキーを作って登録" }).click();
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();

  const panel = page
    .locator("details.panel")
    .filter({ has: page.locator("summary", { hasText: "送り側の Worker（OIDC）" }) });
  await panel.locator("summary").click();
  await expect(panel.getByText("まだ登録はありません。")).toBeVisible();

  const name = panel.getByLabel("送り側の名前");
  const issuer = panel.getByLabel("Issuer");
  const subject = panel.getByLabel("Subject");
  const register = panel.getByRole("button", { name: "登録する" });

  // The browser stops a Preview's subject before any request.
  await name.fill("e2e-worker");
  await issuer.fill(ISSUER);
  await subject.fill(`${SUBJECT}:preview:0a1b`);
  await register.click();
  expect(
    await subject.evaluate((input) => (input as HTMLInputElement).validity.patternMismatch),
  ).toBe(true);
  expect(queryRows("SELECT id FROM sender")).toHaveLength(0);

  // Pasted with a space in front, kept without it.
  await subject.fill(` ${SUBJECT}`);
  await register.click();
  const card = panel.locator(".senders li");
  await expect(card).toContainText("e2e-worker");
  await expect(card).toContainText(ISSUER);
  await expect(card).toContainText(SUBJECT);
  await expect(name).toHaveValue("");
  expect(queryRows("SELECT name, issuer, subject, scopes, last_used_at FROM sender")).toEqual([
    {
      name: "e2e-worker",
      issuer: ISSUER,
      subject: SUBJECT,
      scopes: '["post:write"]',
      last_used_at: null,
    },
  ]);

  await name.fill("the same Worker again");
  await issuer.fill(ISSUER);
  await subject.fill(SUBJECT);
  await register.click();
  await expect(panel.getByRole("alert")).toHaveText("その Worker はもう登録されています。");
  await expect(card).toHaveCount(1);
  expect(queryRows("SELECT name FROM sender")).toEqual([{ name: "e2e-worker" }]);

  // Through the native confirm: Esc keeps it, 登録を外す takes the row.
  const remove = card.getByRole("button", { name: "登録を外す" });
  const confirm = page.getByRole("dialog");
  await remove.click();
  await expect(confirm).toContainText("送り側「e2e-worker」の登録を外します。");
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(card).toHaveCount(1);
  await remove.click();
  await confirm.getByRole("button", { name: "登録を外す" }).click();
  await expect(panel.getByText("まだ登録はありません。")).toBeVisible();
  expect(queryRows("SELECT id FROM sender")).toHaveLength(0);

  const refused = await request.get("/api/auth/me", {
    headers: { Authorization: `Bearer ${unsignedToken()}` },
  });
  expect(refused.status()).toBe(401);
  expect(await refused.json()).toEqual({ error: { type: "unauthorized" } });
});

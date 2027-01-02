import { expect, test, type Page } from "@playwright/test";
import { E2E_INITIAL_REGISTRATION_TOKEN } from "./env";
import { enableVirtualAuthenticator } from "./helpers/webauthn";

// 端末を失くした人 removes its passkey from another browser, and the lost one —
// signed in, its settings open, with that passkey still on it — is out for good.
// Which sessions go and which stay in every other case is
// worker/routes/credentials.test.ts.

/** Signs in to the 管理人's 庭 with a new passkey: the registration token's door adds one. */
async function signUp(page: Page, deviceName: string): Promise<void> {
  await enableVirtualAuthenticator(page);
  await page.goto("/");
  await page.getByText("初回登録（登録トークンが必要）").click();
  await page.getByLabel("表示名").fill("テストの庭");
  await page.getByLabel("登録トークン").fill(E2E_INITIAL_REGISTRATION_TOKEN);
  await page.getByLabel("この端末の名前（任意）").fill(deviceName);
  await page.getByRole("button", { name: "パスキーを作って登録" }).click();
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();
}

const rowOf = (page: Page, deviceName: string) =>
  page.locator(".devices li").filter({ hasText: deviceName });

/** Presses 削除 on a passkey in `page`'s settings, which are open, and confirms it. */
async function remove(page: Page, deviceName: string): Promise<void> {
  await rowOf(page, deviceName).getByRole("button", { name: "削除" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`「${deviceName}」のパスキーを削除します。`);
  await expect(dialog).toContainText("ほかの端末とブラウザは、失くした端末も含めて、すべてログアウトします");
  await dialog.getByRole("button", { name: "削除する" }).click();
}

test("removing a lost 端末's passkey signs it out, and leaves this browser in", async ({
  page: here,
  browser,
}) => {
  const elsewhere = await browser.newContext();
  const lost = await elsewhere.newPage();
  await signUp(lost, "失くした端末");
  await signUp(here, "手元の端末");
  // The list of passkeys is read when the page opens: the lost one's has only its own yet.
  await lost.reload();
  await lost.getByText("パスキー（端末）").click();
  await here.getByText("パスキー（端末）").click();

  // A failure says so and leaves the passkey in the list, to be tried again.
  await here.route("**/api/auth/credentials/*", (route) => route.fulfill({ status: 500, json: {} }), {
    times: 1,
  });
  await remove(here, "失くした端末");
  const failed = here.getByRole("alert");
  await expect(failed).toContainText("「失くした端末」のパスキーを削除できませんでした。");
  await expect(failed).toBeInViewport();
  await remove(here, "失くした端末");
  await expect(rowOf(here, "失くした端末")).toHaveCount(0);
  await expect(failed).toHaveCount(0);

  // What the lost one still shows does nothing but lead to the login screen.
  await remove(lost, "手元の端末");
  const login = lost.getByRole("button", { name: "パスキーでログイン" });
  await expect(login).toBeVisible();
  await lost.reload();
  await expect(login).toBeVisible();
  await login.click();
  await expect(lost.getByRole("alert")).toHaveText("この端末のパスキーは登録されていません。");
  await elsewhere.close();
  await here.reload();
  await expect(here.getByRole("button", { name: "ログアウト" })).toBeVisible();
});

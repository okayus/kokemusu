import { expect, test } from "@playwright/test";
import { E2E_INITIAL_REGISTRATION_TOKEN } from "./env";
import { executeSql } from "./helpers/db";
import { enableVirtualAuthenticator } from "./helpers/webauthn";

// A logout that fails leaves the session and its cookie as they were (worker/
// middleware/session.test.ts), so a 持ち主 who walks away from a shared machine
// leaves the 庭 open. The screen has to say so each time, and the button has to
// lead out once no session is left.
test("a failed logout says so in view each time, and the button still leads out", async ({ page }) => {
  await enableVirtualAuthenticator(page);
  await page.goto("/");
  await page.getByText("初回登録（登録トークンが必要）").click();
  await page.getByLabel("表示名").fill("e2e-logout");
  await page.getByLabel("登録トークン").fill(E2E_INITIAL_REGISTRATION_TOKEN);
  await page.getByRole("button", { name: "パスキーを作って登録" }).click();
  const logout = page.getByRole("button", { name: "ログアウト" });
  await expect(logout).toBeVisible();

  // From down the page: the bar with the button is sticky, the message is at the top.
  await page.setViewportSize({ width: 390, height: 640 });
  const failure = { status: 500, json: { error: { type: "internal" } } };
  await page.route("**/api/auth/logout", (route) => route.fulfill(failure), { times: 2 });
  const alert = page.getByRole("alert");
  for (const said of ["ログアウトに失敗しました。", "ログアウトに 2 回失敗しました。"]) {
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
    await logout.click();
    await expect(alert).toContainText(`${said}もう一度「ログアウト」を押してください。`);
    await expect(alert).toBeInViewport();
  }

  // The row went and only the answer was lost: the real Worker has a 401 for the next press.
  executeSql("DELETE FROM session");
  await logout.click();
  await expect(page.getByRole("button", { name: "パスキーでログイン" })).toBeVisible();
});

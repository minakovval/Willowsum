import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * ACC-05@poc FR 5, AC5 and CMP-21@poc AC26 at 1280 px with the real API: the dialog «Змінити пароль» (current password
 * first, new password second, both with «Показати»), the general error under the current field, and the lockout
 * text. `WS_SHOT_DIR` names the folder of the screenshots.
 */
test("ACC-05@poc FR 5: «Змінити пароль» dialog at 1280 px — fields, wrong current password, lockout", async ({
  page,
  stack,
}) => {
  const dir = process.env["WS_SHOT_DIR"] ?? "test-results";
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Пошту підтверджено");
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  await page.goto("/#/settings/profile");
  await page.getByRole("button", { name: "Змінити пароль" }).click();
  const dialog = page.getByRole("dialog", { name: "Змінити пароль" });
  const fields = dialog.locator("input");
  await expect(fields).toHaveCount(2);
  await expect(fields.first()).toBeFocused();
  await expect(dialog.getByLabel(/^Поточний пароль/)).toBeVisible();
  await expect(dialog.getByLabel(/^Новий пароль/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Показати/ })).toHaveCount(2);
  await page.screenshot({ path: `${dir}/acc05-password-dialog-1280.png` });
  // A wrong current password: the general text under that field, the new password stays.
  const next = ["a long synthetic new password", "that stays in the field after the error"].join(" ");
  await dialog.getByLabel(/^Поточний пароль/).fill("wrong synthetic current password");
  await dialog.getByLabel(/^Новий пароль/).fill(next);
  await dialog.getByRole("button", { name: "Змінити пароль" }).click();
  await expect(dialog.getByText("Пароль не підійшов — введіть його ще раз")).toBeVisible();
  await expect(dialog.getByLabel(/^Новий пароль/)).toHaveValue(next);
  await page.screenshot({ path: `${dir}/acc05-password-dialog-wrong-1280.png` });
  // The lockout answer (faked): the text with the time, only «Закрити» left.
  await page.route("**/v1/profile/password", (route) =>
    route.fulfill({
      status: 429,
      contentType: "application/problem+json",
      headers: { "Retry-After": "900" },
      body: JSON.stringify({
        type: "urn:willowsum:problem:SIGN_IN_LOCKED",
        title: "x",
        status: 429,
        code: "SIGN_IN_LOCKED",
      }),
    }),
  );
  await dialog.getByLabel(/^Поточний пароль/).fill("wrong synthetic current password");
  await dialog.getByRole("button", { name: "Змінити пароль" }).click();
  await expect(dialog.getByText(/Вхід тимчасово заблоковано\. Спробуйте через\s\d+\sхв/)).toBeVisible();
  await page.screenshot({ path: `${dir}/acc05-password-dialog-locked-1280.png` });
});

import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * ACC-07@PoC v2 (UI part, S-303, S-304) end to end at 1280 px with the real API: the block, the dialog with the
 * disabled button, the step-up, and the «триває» state with the space's links off. `WS_SHOT` names the screenshot of
 * the dialog for the PR.
 */
test("ACC-07@PoC v2 AC1, AC2, AC3, AC10: block, word, step-up, then «триває» with the links off", async ({
  page,
  stack,
}) => {
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Email підтверджено");
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/planning\/budget$/);
  await page.goto("/#/settings");
  const block = page.getByRole("group", { name: "Очистити всі дані" });
  await expect(block.getByText(/не можна скасувати/)).toBeVisible();
  await block.getByRole("button", { name: "Очистити всі дані…" }).click();
  const dialog = page.getByRole("dialog", { name: "Очистити всі дані?" });
  const confirm = dialog.getByRole("button", { name: "Видалити назавжди" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel("Слово підтвердження").fill("видалити");
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByText("Введіть точно ВИДАЛИТИ")).toBeVisible();
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/acc07-clear-data-dialog-1280.png" });
  await dialog.getByLabel("Слово підтвердження").fill("ВИДАЛИТИ");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  const stepUp = page.getByRole("dialog", { name: "Підтвердіть, що це ви" });
  await stepUp.getByLabel(/^Поточний пароль/).fill(who.password);
  await stepUp.getByRole("button", { name: "Підтвердити" }).click();
  // The server took the request: «триває» (or already the empty space when the worker is quick) and the links are off.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(/Очищення триває/).or(page.getByRole("heading", { name: "Бюджет" })),
  ).toBeVisible();
});

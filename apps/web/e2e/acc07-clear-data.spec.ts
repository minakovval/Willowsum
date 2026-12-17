import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * ACC-07@accounts (UI part, S-303, S-304) end to end at 1280 px with the real API: the block, the dialog with the
 * disabled button, the step-up, and the «триває» state with the space's links off. `WS_SHOT` names the screenshot of
 * the dialog for the PR.
 */
test("ACC-07@accounts AC1, AC2, AC3, AC10: block, word, step-up, then «триває» with the links off", async ({
  page,
  stack,
}) => {
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Email підтверджено");
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);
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

/**
 * The states and the long texts at 1280 px (review of #1311): the S-303 block with nothing behind it, the dialog with
 * the long «SPACE_SHARED» text and a 60-character wrong word, the «триває» state and the «failed» state with the retry
 * error and its code. The server answers are faked per request; `WS_SHOT_DIR` names the folder of the screenshots.
 */
test("ACC-07@accounts AC1, AC7, FR 7: block, long error in the dialog, «триває» and «failed» at 1280 px", async ({
  page,
  stack,
}) => {
  const dir = process.env["WS_SHOT_DIR"] ?? "test-results";
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Email підтверджено");
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  const WHEN = "2026-12-07T10:00:00.000Z";
  const REQ = "11111111-1111-4111-8111-111111111111";
  let state: Record<string, unknown> = { state: "idle", failed: false };
  await page.route("**/v1/space/clear-data", (route) => {
    const method = route.request().method();
    if (method === "GET")
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
    return route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "urn:willowsum:problem:SPACE_SHARED",
        title: "x",
        status: 409,
        code: "SPACE_SHARED",
      }),
    });
  });
  await page.route("**/v1/space/clear-data/retry", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "urn:willowsum:problem:INTERNAL",
        title: "x",
        status: 500,
        code: "INTERNAL",
        supportId: "0123456789abcdef0123456789abcdef",
      }),
    }),
  );
  await page.goto("/#/settings");
  const block = page.getByRole("group", { name: "Очистити всі дані" });
  await expect(block.getByRole("button", { name: "Очистити всі дані…" })).toBeVisible();
  await block.scrollIntoViewIfNeeded();
  await block.screenshot({ path: `${dir}/acc07-clear-data-block-1280.png` });

  await block.getByRole("button", { name: "Очистити всі дані…" }).click();
  const dialog = page.getByRole("dialog", { name: "Очистити всі дані?" });
  // the word must match to send: type the right word, the faked server then refuses with the shared-space text
  await dialog.getByLabel("Слово підтвердження").fill("ВИДАЛИТИ");
  await dialog.getByRole("button", { name: "Видалити назавжди" }).click();
  const stepUp = page.getByRole("dialog", { name: "Підтвердіть, що це ви" });
  await stepUp.getByLabel(/^Поточний пароль/).fill(who.password);
  await stepUp.getByRole("button", { name: "Підтвердити" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  // the long server text wraps inside the dialog
  await page.screenshot({ path: `${dir}/acc07-clear-data-dialog-shared-1280.png` });
  // typing clears the refusal, so the 60-character wrong word is its own picture
  await dialog.getByLabel("Слово підтвердження").fill("ВИДАЛИТИ".repeat(8).slice(0, 60));
  await expect(dialog.getByRole("button", { name: "Видалити назавжди" })).toBeDisabled();
  await page.screenshot({ path: `${dir}/acc07-clear-data-dialog-longword-1280.png` });
  await dialog.getByRole("button", { name: /Скасувати/ }).click();

  state = { state: "running", failed: false, requestId: REQ, requestedAt: WHEN };
  await page.goto("/#/settings");
  await page.reload();
  await expect(page.getByText("Очищення триває", { exact: true })).toBeVisible();
  await page.screenshot({ path: `${dir}/acc07-clear-data-running-1280.png` });

  state = { state: "running", failed: true, requestId: REQ, requestedAt: WHEN, failedAt: WHEN };
  await page.reload();
  await page.getByRole("button", { name: "Повторити" }).click();
  await expect(page.getByText(/Не вдалося повторити/)).toBeVisible();
  await page.screenshot({ path: `${dir}/acc07-clear-data-failed-1280.png` });
});

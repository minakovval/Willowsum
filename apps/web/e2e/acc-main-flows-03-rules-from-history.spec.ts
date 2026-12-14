import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { mainFlowsFiles } from "./main-flows-files.ts";
import { addFiles } from "./main-flows-support.ts";

/**
 * Acceptance scenario 3 of the release card `main-flows` (G20 part 3): «Правила з історії» (BUD-21@main-flows,
 * BUD-14@main-flows): the table `category-breakdown.csv` (the person's own categories) gives «Правила з вашої історії» with
 * the confident ones ticked, «Прийняти N правил» saves them, the past transactions without a category are sorted,
 * «Відмінити» takes it back, an unsure rule asks in «До розбору». Chromium at 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

test("BUD-21@main-flows scenario 3: «Правила з вашої історії» has the confident rules ticked and «Прийняти N правил» saves them", async ({
  browser,
}) => {
  test.fixme(
    true,
    "BUD-21@main-flows (G18): the screen is still «Пропозиції правил» with «Прийняти вибране»; «Правила з вашої історії» and «Прийняти N правил» are not built",
  );
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const { page } = world;
    await addFiles(page, data, ["category-breakdown.csv"]);
    await page.getByRole("button", { name: "Відповісти" }).click();
    await page.getByRole("radio", { name: /Вивести правила категорій/ }).check();
    await page.getByRole("button", { name: "Продовжити" }).click();
    await expect(page.getByRole("heading", { name: "Правила з вашої історії" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Прийняти \d+ правил/ })).toBeVisible();
  } finally {
    await world.close();
    data.remove();
  }
});

test("BUD-21@main-flows scenario 3: after the rules are accepted the past transactions without a category are sorted, «Відмінити» takes it back, an unsure rule asks in «До розбору»", async ({
  browser,
}) => {
  test.fixme(
    true,
    "BUD-21@main-flows (G18): the sorting of past transactions, «Відмінити» and the unsure question in «До розбору» are not built",
  );
  test.setTimeout(150_000);
  const world = await World.create(browser);
  try {
    await world.page.goto("/#/money/transactions/review");
    await expect(world.page.getByText(/Невпевнене правило/)).toBeVisible();
  } finally {
    await world.close();
  }
});

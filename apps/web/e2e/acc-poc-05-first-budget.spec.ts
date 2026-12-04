import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";
import { budgetModuleToday } from "./today.ts";
import { dayOf, eur, monthOf, shiftMonth, World } from "./world.ts";

/**
 * Acceptance scenario 5 of the release card `poc` (wave 4, row 3): «Перший бюджет і ціль накопичення» — «Створити
 * бюджет» → «Створити за моїми витратами» on three full months → two limits corrected → the goal «Подорож» with an
 * amount and a date → «Внести». Real API and PostgreSQL, Chromium at 1280 px, synthetic amounts. The months are the
 * budget module's own (Kyiv day, as in `flw38-seed.ts`).
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("ACC-POC-05: «Створити за моїми витратами» gives the averages, «Можна витратити» shows the sum, the goal's contribution lowers it", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const m = monthOf(budgetModuleToday());
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("9000.00"),
      balanceDate: dayOf(shiftMonth(m, -4), 1),
    });
    // Three full months: «Продукти» 1 000 / 1 200 / 1 100 (average 1 100), «Кафе і ресторани» 200 / 300 / 250.
    const spending: readonly [number, string, string][] = [
      [-3, "1000.00", "200.00"],
      [-2, "1200.00", "300.00"],
      [-1, "1100.00", "250.00"],
    ];
    for (const [back, groceries, cafes] of spending) {
      const month = shiftMonth(m, back);
      await world.transaction(account, "4000.00", dayOf(month, 2), "Зарплата");
      await world.transaction(account, `-${groceries}`, dayOf(month, 10), "Продукти");
      await world.transaction(account, `-${cafes}`, dayOf(month, 15), "Кафе і ресторани");
    }

    await page.goto("/#/planning/budget");
    await page.getByRole("link", { name: "Створити за моїми витратами" }).click();
    await page.getByRole("button", { name: "Далі" }).click();
    await page.getByRole("radio", { name: /^З 1 / }).check();
    await page.getByRole("button", { name: "Далі" }).click();
    // The limits are the averages of the three months, rounded: 1 100 € and 250 €; then two of them are corrected.
    const limit = (category: string) => page.getByRole("textbox", { name: `Ліміт: ${category}` });
    await expect(limit("Продукти")).toHaveValue(/^1\s?100,00$/);
    await expect(limit("Кафе і ресторани")).toHaveValue(/^250,00$/);
    await limit("Продукти").fill("1200");
    await limit("Кафе і ресторани").fill("260");
    await page.getByRole("button", { name: "Далі" }).click();
    await expect(page.getByText(/^Можна витратити в \S+ ≈/)).toBeVisible();
    await page.getByRole("button", { name: "Створити бюджет" }).click();
    await expect(page).toHaveURL(/#\/planning\/budget$/);
    await expect(page.getByText("Можна витратити", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("2 800,00 €", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/на день/)).toBeVisible();
    await page.goto("/#/planning/goals");
    await page.getByRole("button", { name: /^Подорож/ }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    await dlg.getByRole("textbox", { name: /^Назва/ }).fill("Подорож");
    await dlg.getByRole("textbox", { name: /^Цільова сума/ }).fill("3000");
    await dlg.getByRole("button", { name: /^Дата/ }).click();
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Наступний місяць" }).last().click();
    await page.getByRole("gridcell", { name: /^15 / }).click();
    await dlg.getByRole("button", { name: "Далі" }).click();
    await dlg.getByRole("button", { name: "Створити ціль" }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByText("Подорож").first()).toBeVisible();
    await page.getByRole("button", { name: "Внести" }).click();
    const deposit = page.getByRole("dialog", { name: /Внести у/ });
    await deposit.getByLabel(/Сума/).fill("500");
    await deposit.getByRole("button", { name: "Додати внесок" }).click();
    await expect(deposit).toBeHidden();
    await expect(page.getByText(/500,00\s€/).first()).toBeVisible();

    // The goal's monthly need is in the plan of the month and lowers «Можна витратити».
    await page.goto("/#/planning/budget");
    await expect(page.getByText(/на день/)).toBeVisible();
    await expect(page.locator("main")).toContainText(/Цілі\s*−[1-9][\d\s]*,\d\d\s€/);
    await expect(page.locator("main")).toContainText(/Обов’язкові\s*−1\s?200,00\s€/);
    // 4 000 € of the plan − 1 200 € of the mandatory limit − the goal's need: less than the 2 800 € before the goal.
    await expect(page.getByText("2 800,00 €", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: "test-results/acc-poc-05-budget-goal-1280.png" });
  } finally {
    await world.close();
  }
});

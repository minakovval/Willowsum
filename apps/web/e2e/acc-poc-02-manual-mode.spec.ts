import { expect, type Page } from "@playwright/test";
import { eur, worldToday, World } from "./world.ts";
import { test } from "./fixtures.ts";

/**
 * Acceptance scenario 2 of the release card `poc` (wave 4, row 3): «Ручний режим без банку» — a manual cash account
 * «Гаманець» with a balance, expenses through «+ Додати → Транзакція», the same expense again (the hint «Схожа витрата
 * вже є», saving is not blocked), the budget and a goal with the manual account. The real API, Chromium at 1280 px.
 */
test.use({ viewport: { width: 1280, height: 800 } });

async function addExpense(page: Page, amount: string, category: string): Promise<void> {
  await page.getByRole("button", { name: "Додати", exact: true }).click();
  await page.getByRole("menuitem", { name: "Транзакція" }).click();
  const dialog = page.getByRole("dialog", { name: "Нова транзакція" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: /Сума/ }).fill(amount);
  await dialog.getByRole("button", { name: "Далі" }).click();
  await dialog.getByRole("button", { name: /^Категорія/ }).click();
  await page.getByRole("option", { name: category, exact: true }).click();
  await dialog.getByRole("button", { name: "Додати транзакцію" }).click();
}

test("ACC-POC-02: «Гаманець» 800 €, three expenses, the same one again — balance = 800 − expenses, «Схожа витрата вже є» and saving goes through; budget and goal work", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  try {
    const p = world.page;
    const today = worldToday();
    const wallet = await world.account({
      kind: "cash",
      name: "Гаманець",
      balance: eur("800.00"),
      balanceDate: today,
    });
    await p.goto("/#/money/accounts");
    await expect(p.getByText("Гаманець")).toBeVisible();

    await addExpense(p, "25,00", "Продукти");
    await expect(p.getByRole("dialog")).toHaveCount(0);
    await addExpense(p, "40,00", "Кафе і ресторани");
    await expect(p.getByRole("dialog")).toHaveCount(0);
    await addExpense(p, "10,00", "Транспорт");
    await expect(p.getByRole("dialog")).toHaveCount(0);

    // The same expense again: the hint, and the save is not blocked.
    await addExpense(p, "25,00", "Продукти");
    const hint = p.getByRole("dialog", { name: "Схожа витрата вже є" });
    await expect(hint.getByText("Транзакцію додано. Перевірте, чи це не повтор.")).toBeVisible();
    await p.getByRole("button", { name: "Готово", exact: true }).click();

    const items = (
      await world.api<{ items: { id: string; currencies: { amount: { amount: string } }[] }[] }>(
        "GET",
        "/v1/accounts",
      )
    ).items;
    expect(items.find((a) => a.id === wallet)!.currencies[0]!.amount.amount).toMatch(/^700(\.0+)?$/);
    const listed = await world.api<{ count: number }>("GET", "/v1/transactions");
    expect(listed.count).toBe(4);

    // The budget and a goal work with the manual account.
    const groceries = await world.categoryId("Продукти");
    await world.api(
      "POST",
      "/v1/budget",
      {
        firstPeriod: today.slice(0, 7),
        incomePlan: eur("3000.00"),
        limits: [{ categoryId: groceries, amount: eur("400.00") }],
      },
      [201],
    );
    await p.goto("/#/planning/budget");
    await expect(p.getByText("Можна витратити").first()).toBeVisible();
    await world.api("POST", "/v1/goals", {
      template: "travel",
      name: "Подорож",
      target: eur("2000.00"),
      targetDate: `${Number(today.slice(0, 4)) + 1}-07-01`,
      part: { kind: "envelope", accountId: wallet, startAmount: "100.00" },
    });
    await p.goto("/#/planning/goals");
    await expect(p.getByText("Подорож").first()).toBeVisible();
  } finally {
    await world.close();
  }
});

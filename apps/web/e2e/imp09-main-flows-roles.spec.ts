import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";

/**
 * IMP-09@main-flows FR 1, FR 2, AC1 at 1280 px with long names: a file whose fourth column names no known role is opened in
 * the editor from the action «Змінити, як читати файл» on its card, the column gets the role «Рахунок», the live preview
 * shows the account of each row, and after the save «Рахунки» shows that account. The real API and PostgreSQL; synthetic file.
 * Screenshots go to `WS_SHOT_EDITOR` (the editor with the role list) and `WS_SHOT_ACCOUNTS` («Рахунки»).
 */
const FILE = "synthetic-table-with-a-very-long-name-of-the-export-of-all-my-cards-and-wallets-final.csv";
const csv = Buffer.from(
  [
    "Дата;Сума;Опис;Звідки",
    "15.10.2026;500,00;Зарплата ТОВ «Вигадка»;Синтетична картка А",
    "20.10.2026;-60,00;Кав'ярня «Синтетика»;Синтетична картка Б",
    "21.10.2026;-12,40;Хліб «Вигаданий»;Синтетична картка А",
  ].join("\r\n") + "\r\n",
  "utf8",
);

test("IMP-09@main-flows FR 1, FR 2, AC1: the action on the card opens the editor, the role «Рахунок» shows accounts in the preview and in «Рахунки»", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles({ name: FILE, mimeType: "text/csv", buffer: csv });
    await expect(page.getByText(FILE).first()).toBeVisible({ timeout: 25_000 });
    await page.getByRole("link", { name: "Змінити, як читати файл" }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: "Правила розбору" })).toBeVisible();
    const role = page.getByRole("button", { name: /^Роль колонки D / });
    await role.click();
    await expect(page.getByRole("option", { name: "Нотатка", exact: true })).toHaveCount(1);
    await page.getByRole("option", { name: "Рахунок", exact: true }).click();
    await expect(page.getByText("Синтетична картка А").first()).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole("columnheader", { name: "Рахунок", exact: true })).toBeVisible({
      timeout: 25_000,
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
    await page.screenshot({
      path: process.env["WS_SHOT_EDITOR"] ?? "test-results/imp09-editor-1280.png",
      fullPage: true,
    });
    await page.getByRole("button", { name: "Перевірити на всьому файлі" }).click();
    const check = page.getByRole("dialog");
    await check.getByLabel("Так, прочитати файл за новими правилами").check();
    await check.getByRole("button", { name: "Прочитати за новими правилами" }).click();
    await expect(check).toBeHidden({ timeout: 25_000 });
    // CMP-14@main-flows: the editor returns to the step it was opened from («Файли»), and «Далі» leads to «Рахунки».
    await expect(page.getByRole("button", { name: "Крок 2: Рахунки — ще недоступний" })).toBeDisabled();
    await page.getByRole("button", { name: "Далі: рахунки" }).click();
    await expect(page.getByText("Синтетична картка А").first()).toBeVisible({ timeout: 25_000 });
    await page.screenshot({
      path: process.env["WS_SHOT_ACCOUNTS"] ?? "test-results/imp09-accounts-1280.png",
      fullPage: true,
    });
  } finally {
    await world.close();
  }
});

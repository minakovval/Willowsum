import { expect, test } from "@playwright/test";
import {
  EXPENSE_PAYEE_FIELD,
  SONIA,
  addAccount,
  chooseDetailAction,
  chooseOption,
  expectBackOnAccountsList,
  registerAndSignIn,
} from "../lib/flows.ts";

// FIN-03@PoC FR 1, 28; BUD-13@PoC FR 6–8 and AC 3: one payment by hand, split by categories 85,00 + 35,00 + 12,40.
test("транзакція з поділом: «Leroy Merlin» −132,40 € на три категорії", async ({ page, baseURL }) => {
  await registerAndSignIn(page, baseURL!, SONIA);
  await addAccount(page, { type: "Поточний", name: "Родинний поточний", balance: "25000", currency: "EUR" });
  // FIN-01@main-flows FR 1 (П-18): the first account returns to «Рахунки» and does not open the budget wizard.
  await expectBackOnAccountsList(page);

  await test.step("нова транзакція: списання −132,40 € з контрагентом і категорією «Дім»", async () => {
    await page.goto("/#/money/accounts");
    await page.getByRole("button", { name: "Додати", exact: true }).click();
    await page.getByRole("menuitem", { name: /Транзакція/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Додати транзакцію" })).toBeDisabled();
    await dialog.getByLabel(/Сума/).fill("132,40");
    await expect(dialog.getByRole("button", { name: "Додати транзакцію" })).toBeEnabled();
    await dialog.getByRole("button", { name: "Далі" }).click();
    await dialog.getByRole("button", { name: EXPENSE_PAYEE_FIELD }).click();
    await page.keyboard.type("Leroy Merlin");
    await page.getByText(/Додати «Leroy Merlin»/).click();
    await dialog.getByRole("button", { name: /^Категорія/ }).click();
    await page.getByRole("option", { name: "Дім", exact: true }).click();
    await dialog.getByRole("button", { name: "Додати транзакцію" }).click();
    await expect(dialog).toHaveCount(0);
  });

  await test.step("«Транзакції»: рядок із сумою, рахунком і категорією «Дім»", async () => {
    await page.goto("/#/money/transactions");
    const row = page.getByRole("row", { name: /Leroy Merlin/ });
    await expect(row).toContainText("−132,40 €");
    await expect(row).toContainText("Родинний поточний");
    // BUD-13 FR 8 / FIN-03 FR 23: the category the owner chose is the one the list shows.
    await expect.soft(row).toContainText("Дім");
    await expect.soft(row).not.toContainText("Без категорії");
  });

  await test.step("«Розділити» → «За категоріями»: частини, калькулятор, залишок", async () => {
    await page.getByText("Leroy Merlin").first().click();
    // FIN-03@PoC FR 27, BUD-13@PoC FR 1: «Розділити» is an item of the «…» menu of the detail.
    await chooseDetailAction(page, "Розділити");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Розділити транзакцію")).toBeVisible();
    await expect(dialog).toContainText("Leroy Merlin");
    await expect(dialog).toContainText("−132,40 €");
    await expect(dialog.getByText("За категоріями", { exact: true })).toBeVisible();
    await expect(dialog.getByText("На кілька місяців", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Зберегти" })).toBeDisabled();

    // The category of each part, in order; the native select is temporary (see chooseOption).
    const partCategories = dialog.locator("select, button[aria-haspopup=listbox]");
    await chooseOption(page, partCategories.nth(0), "Продукти");
    await dialog.getByRole("textbox").nth(0).fill("85,00");
    await chooseOption(page, partCategories.nth(1), "Дім");
    await dialog.getByRole("textbox").nth(1).fill("132,40-85-12,40");
    await dialog.getByRole("textbox").nth(1).press("Enter");
    await expect(dialog.getByRole("textbox").nth(1)).toHaveValue("35,00");
    await expect(dialog).toContainText("Залишилось 12,40 €");
    await expect(dialog).toContainText("Сума частин має дорівнювати 132,40 €");
    await expect(dialog.getByRole("button", { name: "Зберегти" })).toBeDisabled();

    await dialog.getByRole("button", { name: "Додати частину" }).click();
    await chooseOption(page, partCategories.nth(2), "Аптека");
    await dialog.getByRole("textbox").nth(2).fill("12,40");
    await expect(dialog).not.toContainText("Залишилось");
    await expect(dialog.getByRole("button", { name: "Зберегти" })).toBeEnabled();
    await dialog.getByRole("button", { name: "Зберегти" }).click();
    await expect(dialog).toHaveCount(0);
  });

  await test.step("деталь: бейдж «розділено» і три частини, сума оригіналу не змінилась", async () => {
    const detail = page.getByRole("complementary").or(page.locator("main"));
    await expect(detail.getByText("розділено").first()).toBeVisible();
    await expect(detail.getByText("Розділення")).toBeVisible();
    await expect(detail.getByText("−85,00 €")).toBeVisible();
    await expect(detail.getByText("−35,00 €")).toBeVisible();
    await expect(detail.getByText("−12,40 €")).toBeVisible();
    // BUD-13@PoC FR 8, UC-BUD 6а: the detail offers «Об'єднати назад»; FIN-03@PoC FR 27: actions on the whole transaction are in «…».
    await page.getByRole("complementary").getByRole("button", { name: "Ще дії" }).click();
    await expect(page.getByRole("menuitem", { name: /Об.єднати назад/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail.getByText("−132,40 €").first()).toBeVisible();
  });

  await test.step("список: одна транзакція, бейдж «розділено», у колонці «Категорія» перша частина", async () => {
    await page.goto("/#/money/transactions");
    await expect(page.getByRole("row", { name: /Leroy Merlin/ })).toHaveCount(1);
    const row = page.getByRole("row", { name: /Leroy Merlin/ });
    await expect(row).toContainText("−132,40 €");
    // BUD-13 FR 8, FIN-03 FR 23.
    await expect.soft(row).toContainText("розділено");
    await expect.soft(row).toContainText("Продукти");
  });

  await test.step("залишок рахунку розділенням не змінюється: 25 000,00 € − 132,40 € = 24 867,60 €", async () => {
    await page.goto("/#/money/accounts");
    await expect(page.getByRole("row", { name: /Родинний поточний/ })).toContainText("24 867,60 €");
    await expect(page.getByText("24 867,60 €").first()).toBeVisible();
  });

  await test.step("«Об’єднати назад» повертає одну категорію й не міняє суму", async () => {
    await page.goto("/#/money/transactions");
    await page.getByText("Leroy Merlin").first().click();
    await chooseDetailAction(page, /Об.єднати назад/);
    const confirm = page.getByRole("dialog");
    if (await confirm.count())
      await confirm.getByRole("button", { name: /Об’єднати|Так|Підтвердити/ }).click();
    await expect(page.getByText("Розділення")).toHaveCount(0);
    await expect(page.getByRole("row", { name: /Leroy Merlin/ })).toContainText("−132,40 €");
  });
});

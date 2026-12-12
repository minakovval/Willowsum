import { expect, test } from "@playwright/test";
import { ANDRII, addAccount, expectBackOnAccountsList, registerAndSignIn } from "../lib/flows.ts";

// FIN-01@PoC FR 1, 3, 5, 7 and AC 1, 2, 5; FIN-01@main-flows FR 1 and AC 2 (П-18); GRID-02@main-flows AC 1: a new owner adds the family's first account by hand.
test("новий рахунок: перший і другий рахунок за формою «Новий рахунок»", async ({ page, baseURL }) => {
  await registerAndSignIn(page, baseURL!, ANDRII);

  await test.step("порожній розділ «Рахунки»", async () => {
    await page.goto("/#/money/accounts");
    // GRID-02@main-flows AC 1: «Рахунків ще немає», main action «Додати дані з файлів», secondary «Додати рахунок вручну».
    await expect(page.getByText("Рахунків ще немає").first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Додати дані з файлів" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Додати рахунок вручну" })).toBeVisible();
  });

  await test.step("форма: кнопка неактивна, доки не заповнено обов'язкове; типи з описом", async () => {
    await page.getByRole("button", { name: "Додати рахунок" }).first().click();
    await page.getByText("Додати вручну").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Поля з * обов’язкові.").first()).toBeVisible();
    for (const type of ["Поточний", "Ощадний", "Депозит", "Готівка", "Кредитна картка", "Кредит"]) {
      await expect(dialog.getByRole("option", { name: type, exact: true })).toHaveCount(1);
    }
    await expect(dialog.getByRole("button", { name: "Далі" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Додати рахунок" })).toBeDisabled();
    await dialog.getByLabel("Тип рахунку").selectOption("Поточний");
    await dialog.getByLabel("Назва").fill("Родинний поточний");
    await dialog.getByRole("button", { name: "Далі" }).click();
    await dialog
      .getByLabel(/Залишок/)
      .first()
      .fill("25000");
    // Without the currency the account is not added.
    await expect(dialog.getByRole("button", { name: "Додати рахунок" })).toBeDisabled();
    await page.keyboard.press("Escape");
  });

  await test.step("перший рахунок: після «Додати рахунок» повернення на список «Рахунки», бюджет не створюється (П-18)", async () => {
    await addAccount(page, {
      type: "Поточний",
      name: "Родинний поточний",
      balance: "25000",
      currency: "EUR",
    });
    // FIN-01@main-flows AC 2: the list «Рахунки» is open, the budget wizard is not.
    await expectBackOnAccountsList(page);
  });

  await test.step("«Рахунки»: рахунок з початковим залишком, група «Готівкові», джерело «Вручну»", async () => {
    await page.goto("/#/money/accounts");
    const row = page.getByRole("row", { name: /Родинний поточний/ });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Поточний");
    await expect(row).toContainText("EUR");
    await expect(row).toContainText("Вручну");
    await expect(row).toContainText("25 000,00 €");
    await expect(page.getByRole("heading", { name: "Готівкові" })).toBeVisible();
    await expect(page.getByText("Гроші разом")).toBeVisible();
    await expect(page.getByText("25 000,00 €").first()).toBeVisible();
    await expect(page.getByText("1 рахунок")).toBeVisible();
  });

  await test.step("другий рахунок: повернення на список, сума «Гроші разом» зростає", async () => {
    await addAccount(page, { type: "Готівка", name: "Готівка в гаманці", balance: "1500", currency: "EUR" });
    // FIN-01@PoC FR 6: after saving, the user returns to the list «Рахунки».
    await expectBackOnAccountsList(page);
    await page.goto("/#/money/accounts");
    await expect(page.getByRole("row", { name: /Готівка в гаманці/ })).toContainText("1 500,00 €");
    await expect(page.getByRole("row", { name: /Родинний поточний/ })).toContainText("25 000,00 €");
    await expect(page.getByText("26 500,00 €").first()).toBeVisible();
    await expect(page.getByText("2 рахунки")).toBeVisible();
  });
});

import { expect, test } from "@playwright/test";
import { DANYLO, addAccount, addExpense, createBudgetFromScratch, registerAndSignIn } from "../lib/flows.ts";

// BUD-07@PoC FR 6, 7, 8, 9, 19 and its empty state; JRN-05 stage 3 «Щоденна звичка»: Данило adds the gym by hand, sees
// the charge expected, pays it with a transaction and sees it paid on «Регулярні платежі» and on the «Бюджет» card.
test("регулярний платіж: «Спортзал» 40,00 € щомісяця вручну, потім оплата транзакцією", async ({
  page,
  baseURL,
}) => {
  await registerAndSignIn(page, baseURL!, DANYLO);
  await addAccount(page, { type: "Поточний", name: "Зарплатний", balance: "3000", currency: "EUR" });
  // The first account opens the budget wizard (BUD-01); the budget is created at the end of this journey.
  await expect(page.getByRole("heading", { name: "Новий бюджет" })).toBeVisible();
  await page.getByRole("button", { name: "Закрити" }).click();

  await test.step("порожня сторінка «Регулярні платежі»: «Регулярних платежів ще немає» і «Додати вручну»", async () => {
    await page.getByRole("link", { name: "Планування" }).click();
    await page.getByRole("link", { name: "Регулярні платежі" }).first().click();
    await expect(page.getByRole("heading", { name: "Регулярні платежі", level: 1 })).toBeVisible();
    await expect(page.getByText("Регулярних платежів ще немає")).toBeVisible();
  });

  await test.step("FR 6: «Додати вручну» — окрема сторінка з хлібними крихтами, а не діалог", async () => {
    const add = page
      .getByRole("link", { name: "Додати вручну" })
      .or(page.getByRole("button", { name: "Додати вручну" }));
    await add.first().click();
    const main = page.getByRole("main");
    await expect(main.getByRole("button", { name: "Зберегти" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // FR 6 names the trail «Регулярні платежі › Додати вручну»: the evaluator checks the way back to the list.
    await expect(
      page
        .getByRole("navigation", { name: "Хлібні крихти" })
        .getByRole("link", { name: "Регулярні платежі" }),
    ).toBeVisible();
  });

  await test.step("FR 6: поля форми; «Спортзал» 40,00 €, «Витрата», щомісяця, «Спорт», рахунок «Зарплатний»", async () => {
    const main = page.getByRole("main");
    for (const field of [
      /^Назва/,
      /^Сума/,
      /^Частота/,
      /^Дата прив’язки/,
      /^Категорія/,
      /^Рахунок/,
      /^Дата завершення/,
    ]) {
      await expect(main.getByLabel(field)).toHaveCount(1);
    }
    await expect(main.getByRole("radio", { name: "Витрата" })).toBeChecked();
    await expect(main.getByRole("radio", { name: "Дохід" })).toHaveCount(1);
    await expect(main.getByRole("checkbox", { name: "Підписка" })).toHaveCount(1);
    await expect(main.getByRole("checkbox", { name: "Змінна сума" })).toHaveCount(1);
    for (const frequency of ["щотижня", "раз на 2 тижні", "щомісяця", "щокварталу", "щороку"]) {
      await expect(
        main.getByLabel(/^Частота/).getByRole("option", { name: frequency, exact: true }),
      ).toHaveCount(1);
    }
    // The anchor date is filled in for the owner (today of the space).
    await expect(main.getByLabel(/^Дата прив’язки/)).not.toHaveValue("");

    await main.getByLabel(/^Назва/).fill("Спортзал");
    await main.getByLabel(/^Сума/).fill("40,00");
    await main.getByLabel(/^Частота/).selectOption({ label: "щомісяця" });
    await main.getByLabel(/^Категорія/).selectOption({ label: "Спорт" });
    await main.getByLabel(/^Рахунок/).selectOption({ label: "Зарплатний" });
    await main.getByRole("button", { name: "Зберегти" }).click();
  });

  await test.step("FR 7, 9: «Усі платежі», календар і «Найближчі» — «Спортзал» 40,00 €, «Очікується»", async () => {
    await expect(page.getByRole("heading", { name: "Регулярні платежі", level: 1 })).toBeVisible();
    await expect(page.getByText("Регулярних платежів ще немає")).toHaveCount(0);
    const row = page.getByRole("table").getByRole("row", { name: /Спортзал/ });
    await expect(row).toContainText("щомісяця");
    await expect(row).toContainText("Зарплатний");
    await expect(row).toContainText("40,00 €");
    await expect(row).toContainText("Очікується");
    await expect(page.getByRole("gridcell", { name: /Спортзал 40,00 € Статус: Очікується/ })).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Найближчі" })).toContainText("Спортзал");
  });

  await test.step("оплата: транзакція −40,00 € «Спортзал» з категорією «Спорт» з рахунку «Зарплатний»", async () => {
    await addExpense(page, { amount: "40,00", counterparty: "Спортзал", category: "Спорт" });
    await page.goto("/#/money/transactions");
    await expect(
      page.getByRole("link", { name: /^Спортзал, .*Спорт, Зарплатний, мінус 40,00 євро/ }),
    ).toBeVisible();
  });

  await test.step("FR 8, 9: списання зіставлено з транзакцією — «✓ Сплачено <дата>», прострочених немає", async () => {
    await page.getByRole("link", { name: "Планування" }).click();
    await page.getByRole("link", { name: "Регулярні платежі" }).first().click();
    const row = page.getByRole("table").getByRole("row", { name: /Спортзал/ });
    await expect(row).toContainText(/✓\s*Сплачено\s\d{1,2}\s\S+/);
    await expect(row).not.toContainText("Очікується");
    await expect(page.getByRole("region", { name: "Підсумок" })).toContainText("Прострочених списань немає.");
  });

  await test.step("FR 19: на сторінці «Бюджет» картка «Регулярні платежі» — «сплачено 1 з 1»", async () => {
    await page.getByRole("link", { name: "Бюджет", exact: true }).click();
    await page.getByRole("link", { name: "Почати з нуля" }).click();
    await createBudgetFromScratch(page);
    const card = page.getByRole("region", { name: "Регулярні платежі" });
    await expect(card).toContainText("сплачено 1 з 1");
    await expect(card).toContainText("Спортзал");
    await expect(card.getByRole("link", { name: "Відкрити «Регулярні платежі»" })).toBeVisible();
  });
});

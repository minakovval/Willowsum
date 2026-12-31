import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  LIZA,
  addAccount,
  expectBackOnAccountsList,
  openPlanningPage,
  registerAndSignIn,
} from "../lib/flows.ts";

// BUD-05@PoC FR 1–6 and AC 4; JRN-05 stage 4 «Ціль і рішення» («Ціль із підказкою внеску»): Ліза saves 4 000,00 € for
// a holiday in an envelope on the savings account, sees the monthly contribution, marks a contribution, and cannot
// reserve more than the account holds. The product never moves money.
test("ціль накопичення: «Відпустка в Карпатах» 4 000,00 € у конверті на ощадному рахунку", async ({
  page,
  baseURL,
}) => {
  await registerAndSignIn(page, baseURL!, LIZA);
  await addAccount(page, { type: "Ощадний", name: "Ощадний", balance: "5000", currency: "EUR" });
  // FIN-01@main-flows FR 1 (П-18): the first account returns to «Рахунки»; this journey is about goals only.
  await expectBackOnAccountsList(page);

  await test.step("FR 1, стан «Порожній»: «Нова ціль» і шаблони «Подорож», «Покупка», «Подушка безпеки», «Власна»", async () => {
    await openPlanningPage(page, "Цілі");
    await expect(page.getByRole("heading", { name: "Цілі", level: 1 })).toBeVisible();
    // CMP-78 FR 2/AC6: the templates are a `group` named «Шаблони цілі».
    const templates = page.getByRole("group", { name: "Шаблони цілі" });
    for (const name of ["Подорож", "Покупка", "Подушка безпеки", "Власна"]) {
      await expect(templates.getByRole("button", { name: new RegExp(`^${name}`) })).toHaveCount(1);
    }
    await expect(page.getByRole("button", { name: "Нова ціль" })).toBeVisible();
  });

  await test.step("FR 2, крок 1 «Основне»: шаблон «Подорож», назва, 4 000,00 €, дата — 1-ше число через 12 міс.", async () => {
    await page.getByRole("button", { name: "Нова ціль" }).click();
    const dialog = page.getByRole("dialog", { name: "Нова ціль" });
    await expect(dialog.getByText("Крок 1: Основне — поточний")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Створити ціль" })).toBeDisabled();
    await expect(dialog.getByText("Щоб продовжити, заповніть: Назва, Цільова сума").first()).toBeVisible();
    await expect(dialog.getByLabel(/^Шаблон/).locator("option:checked")).toHaveText(/^Подорож/);
    await dialog.getByLabel(/^Назва/).fill("Відпустка в Карпатах");
    await dialog.getByLabel(/^Цільова сума/).fill("4000");
    await pickFirstOfMonthAhead(page, dialog, 12);
    await dialog.getByRole("button", { name: "Далі" }).click();
  });

  await test.step("FR 2, 3, крок 2 «Де лежать гроші»: конверт на «Ощадний», стартова сума 1 000,00 € — прогрес 25 %", async () => {
    const dialog = page.getByRole("dialog", { name: "Нова ціль" });
    await expect(dialog.getByText("Крок 2: Де лежать гроші — поточний")).toBeVisible();
    const where = dialog.getByLabel(/^Де лежать гроші/);
    for (const part of ["Окремий рахунок цілі", "Частина рахунку (конверт)", "Без рахунку — лише позначки"]) {
      await expect(where.getByRole("option", { name: part, exact: true })).toHaveCount(1);
    }
    await expect(dialog.getByRole("button", { name: /Додати рахунок/ })).toHaveCount(0);
    await where.selectOption({ label: "Частина рахунку (конверт)" });
    await expect(dialog.getByText("Щоб продовжити, заповніть: Рахунок").first()).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Створити ціль" })).toBeDisabled();
    await selectAccount(dialog, "Ощадний");
    await dialog.getByLabel(/^Стартова сума/).fill("1000");
    await expect(dialog).toContainText(/вільний залишок стане\s4\s000,00\s€/);
    await expect(dialog).toContainText(/прогрес\s25\s%/);
    await dialog.getByRole("button", { name: "Створити ціль" }).click();
    await expect(dialog).toHaveCount(0);
  });

  await test.step("FR 4, 5: картка — 1 000,00 € з 4 000,00 €, 25 %, потрібний внесок 3 000 € ÷ 12 міс. = 250 € / міс.", async () => {
    await expect(page.getByRole("list", { name: "Список цілей" })).toContainText("Відпустка в Карпатах");
    const card = page.getByRole("region", { name: "Відпустка в Карпатах" });
    await expect(card).toContainText(/1\s000,00\s€\s*з\s4\s000,00\s€/);
    await expect(card).toContainText(/25\s%/);
    await expect(card.getByRole("progressbar")).toBeVisible();
    await expect(card).toContainText("Частина рахунку (конверт)");
    // AC 1 counts months by the calendar (October → 1 July = 9): this month → the same month next year = 12.
    // DS-04@PoC FR 2: the contribution with cents; temporary: the form without cents goes once the new one (PR #2890) is in main.
    await expect(card).toContainText(/250(,00)?\s€\s\/\sміс\./);
    await expect(card.getByRole("region", { name: "Де лежать гроші" })).toContainText(/вільно\s4\s000,00\s€/);
  });

  await test.step("FR 3, AC 4: другий конверт на 4 500,00 € при вільних 4 000,00 € не зберігається", async () => {
    await page.getByRole("button", { name: "Нова ціль" }).click();
    const dialog = page.getByRole("dialog", { name: "Нова ціль" });
    await dialog.getByLabel(/^Шаблон/).selectOption({ index: 2 });
    await dialog.getByLabel(/^Назва/).fill("Новий диван");
    await dialog.getByLabel(/^Цільова сума/).fill("6000");
    await dialog.getByRole("button", { name: "Далі" }).click();
    await dialog.getByLabel(/^Де лежать гроші/).selectOption({ label: "Частина рахунку (конверт)" });
    await selectAccount(dialog, "Ощадний");
    await dialog.getByLabel(/^Стартова сума/).fill("4500");
    // AC 4: the message shows under «Стартова сума» as it is typed, the negative free balance is not shown,
    // and «Створити ціль» is inactive with the reason — the goal cannot be saved.
    await expect(dialog).toContainText(/Сума конвертів перевищує залишок рахунку на 500(,00)?\s€/);
    await expect(dialog).not.toContainText(/вільний залишок стане\s−/);
    const create = dialog.getByRole("button", { name: "Створити ціль" });
    await expect(create).toHaveAttribute("aria-disabled", "true");
    await expect(create).toHaveAttribute("aria-describedby", /.+/);
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Скасувати" }).click();
    // The form has unsaved changes: the app asks first; the owner leaves without saving.
    await page.getByRole("alertdialog").getByRole("button", { name: "Не зберігати" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Список цілей" }).getByRole("link")).toHaveCount(1);
  });

  await test.step("FR 6: «Внести» 300,00 € — позначка внеску; 1 300,00 € з 4 000,00 €, 32,5 %", async () => {
    const card = page.getByRole("region", { name: "Відпустка в Карпатах" });
    await card.getByRole("button", { name: "Внести" }).click();
    const dialog = page.getByRole("dialog", { name: "Внести у «Відпустка в Карпатах»" });
    await expect(dialog).toContainText("позначка внеску; гроші не переказуються");
    // CMP-02@ds FR 7, AC 18: today's date carries the grey suffix «· сьогодні»; pressing the field opens the calendar.
    const date = dialog.getByRole("textbox", { name: /^Дата/ });
    await expect(date).toHaveValue(/\d{4}\sр\./);
    await expect(dialog.getByText(/сьогодні/)).toBeVisible();
    await date.click();
    const picker = page.getByRole("dialog", { name: "Оберіть дату" });
    await expect(picker).toBeVisible();
    // CMP-02@ds FR 7: Esc closes the calendar and returns the focus to the field.
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(date).toBeFocused();
    await dialog.getByLabel(/^Сума/).fill("300");
    await dialog.getByRole("button", { name: "Внести", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card).toContainText(/1\s300,00\s€\s*з\s4\s000,00\s€/);
    await expect(card).toContainText(/32,5\s%/);
    await expect(card.getByRole("region", { name: "Внески" })).toContainText(/\+300,00\s€/);
  });

  await test.step("продукт не рухає гроші: залишок «Ощадний» — 5 000,00 €", async () => {
    await page.goto("/#/money/accounts");
    await expect(page.getByRole("row", { name: /Ощадний/ })).toContainText(/5\s000,00\s€/);
  });
});

/** «Дата» → the picker: `months` times «Наступний місяць», then day 1. */
async function pickFirstOfMonthAhead(page: Page, dialog: Locator, months: number): Promise<void> {
  // CMP-02@ds FR 7: the date field has no separate button; pressing the field opens the calendar.
  await dialog.getByRole("textbox", { name: /^Дата/ }).click();
  const picker = page.getByRole("dialog", { name: "Оберіть дату" });
  for (let i = 0; i < months; i++) await picker.getByRole("button", { name: "Наступний місяць" }).click();
  await picker.getByRole("gridcell", { name: /^1 / }).first().click();
  await expect(picker).toHaveCount(0);
}

/** The «Рахунок» list shows «<name> · <balance>»; it fills in once the accounts have loaded. */
async function selectAccount(dialog: Locator, name: string): Promise<void> {
  const select = dialog.getByLabel(/^Рахунок/);
  const option = select.locator("option", { hasText: name });
  await expect(option).toHaveCount(1);
  await select.selectOption((await option.getAttribute("value"))!);
}

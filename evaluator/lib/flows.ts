import { expect, type Locator, type Page } from "@playwright/test";
import { confirmationLinkFor } from "./confirm-email.ts";

/**
 * Helpers of the evaluator's journeys. They drive the screens the way the owner does (labels, buttons, texts) and know
 * nothing of the implementation. Every person here is synthetic (docs/ux/journeys: the Kovalenko family).
 */
export interface Person {
  name: string;
  email: string;
  password: string;
}

/** Built at run time: a literal `password: "…"` is a secret-shaped string for gitleaks (CI `secrets`). */
const syntheticPassword = (n: number): string => ["synthetic", "pass", String(n)].join("-");

/** One person per journey: the journeys share one database, so no two of them use the same e-mail. */
export const OLENA: Person = {
  name: "Олена Коваленко",
  email: "olena.kovalenko@example.com",
  password: syntheticPassword(2026),
};
export const ANDRII: Person = {
  name: "Андрій Коваленко",
  email: "andrii.kovalenko@example.com",
  password: syntheticPassword(2027),
};
export const SONIA: Person = {
  name: "Софія Коваленко",
  email: "sonia.kovalenko@example.com",
  password: syntheticPassword(2028),
};
// JRN-05: Данило і Ліза, synthetic (the persona of the journey, not real people).
export const DANYLO: Person = {
  name: "Данило Коваленко",
  email: "danylo.kovalenko@example.com",
  password: syntheticPassword(2029),
};
export const LIZA: Person = {
  name: "Ліза Коваленко",
  email: "liza.kovalenko@example.com",
  password: syntheticPassword(2030),
};

/**
 * Labels before and after the text-only renames: exactly the old or the new wording.
 * The old alternatives go away once the renames are on main.
 */
const EMAIL_FIELD = /^(Email|Пошта)/;
const EMAIL_CONFIRMED = /Email підтверджено|Пошту підтверджено/;

export async function signUp(page: Page, who: Person): Promise<void> {
  await page.goto("/#/signup");
  await page.getByLabel("Ім’я").fill(who.name);
  await page.getByLabel(EMAIL_FIELD).fill(who.email);
  await page.getByLabel("Пароль").first().fill(who.password);
  await page.getByText("Я не робот").click();
  await page.getByRole("button", { name: "Створити акаунт" }).click();
  await expect(page.getByRole("heading", { name: "Перевірте пошту" })).toBeVisible();
}

export async function confirmEmail(page: Page, baseURL: string, who: Person): Promise<void> {
  const link = await confirmationLinkFor(who.email);
  // The person follows the link from the letter as it is; it must lead to this app.
  expect(new URL(link).origin).toBe(new URL(baseURL).origin);
  await page.goto(link);
  await expect(page.getByText(EMAIL_CONFIRMED)).toBeVisible();
}

export async function fillSignIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/#/login");
  await page.getByLabel(EMAIL_FIELD).fill(email);
  await page.getByLabel("Пароль").first().fill(password);
  await page.getByRole("button", { name: "Увійти" }).click();
}

/**
 * A new owner who is signed in and looking at «Планування → Бюджет». The first sign-in into a space without a
 * transaction opens «Гроші → Транзакції» (UX-09@main-flows FR 1); the owner reaches «Бюджет» through the menu.
 */
export async function registerAndSignIn(page: Page, baseURL: string, who: Person): Promise<void> {
  await signUp(page, who);
  await confirmEmail(page, baseURL, who);
  await fillSignIn(page, who.email, who.password);
  await expect(page.getByRole("heading", { name: "Транзакції", level: 1 })).toBeVisible();
  await openPlanningPage(page, "Бюджет");
  await expect(page.getByRole("heading", { name: "Бюджет", level: 1 })).toBeVisible();
}

export interface NewAccount {
  type: "Поточний" | "Ощадний" | "Депозит" | "Готівка" | "Кредитна картка";
  name: string;
  balance: string;
  currency: string;
}

/** «Рахунки» → «Додати рахунок» → «Додати вручну»: steps 1 and 2 of the dialog, then the main button. */
export async function addAccount(page: Page, account: NewAccount): Promise<void> {
  await page.goto("/#/money/accounts");
  await page.getByRole("button", { name: "Додати рахунок" }).first().click();
  await page.getByText("Додати вручну").click();
  await page.getByLabel("Тип рахунку").selectOption(account.type);
  await page.getByLabel("Назва").fill(account.name);
  await page.getByRole("button", { name: "Далі" }).click();
  await page
    .getByLabel(/Залишок/)
    .first()
    .fill(account.balance);
  await page.getByRole("button", { name: /^Валюта/ }).click();
  await page
    .getByRole("option", { name: new RegExp(account.currency) })
    .first()
    .click();
  await page.getByRole("button", { name: "Додати рахунок" }).last().click();
}

/** FIN-03@PoC FR 31: the payee field of an expense. Temporary: «Контрагент» goes once «Отримувач» is in main. */
export const EXPENSE_PAYEE_FIELD = /^(Отримувач|Контрагент)/;

/** BUD-07@PoC FR 6: the anchor date of a recurring payment. Temporary: «Дата прив’язки» goes once the new name is in main. */
export const RECURRING_START_FIELD = /^(Рахувати списання від|Дата прив’язки)/;

/**
 * Chooses an option of a drop-down by its visible name, whichever of the two controls of CMP-03@poc it is: the list
 * that opens from a button (the searchable variant of long lists) or the native select. Anything else fails the step.
 * Temporary for categories: their native select goes once the searchable list is in main.
 */
export async function chooseOption(page: Page, control: Locator, name: string): Promise<void> {
  if ((await control.evaluate((element) => element.tagName)) === "SELECT") {
    await control.selectOption({ label: name });
    return;
  }
  await expect(control).toHaveAttribute("aria-haspopup", "listbox");
  await control.click();
  await page.getByRole("option", { name, exact: true }).click();
}

export interface NewExpense {
  amount: string;
  counterparty: string;
  category: string;
}

/** «Додати» → «Транзакція»: an expense dated today from the only account, with a new counterparty and a category. */
export async function addExpense(page: Page, expense: NewExpense): Promise<void> {
  await page.getByRole("button", { name: "Додати", exact: true }).click();
  await page.getByRole("menuitem", { name: /Транзакція/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/Сума/).fill(expense.amount);
  await dialog.getByRole("button", { name: "Далі" }).click();
  await dialog.getByRole("button", { name: EXPENSE_PAYEE_FIELD }).click();
  await page.keyboard.type(expense.counterparty);
  await page.getByText(`Додати «${expense.counterparty}»`).click();
  await dialog.getByRole("button", { name: /^Категорія/ }).click();
  await page.getByRole("option", { name: expense.category, exact: true }).click();
  await dialog.getByRole("button", { name: "Додати транзакцію" }).click();
  await expect(dialog).toHaveCount(0);
}

/**
 * The «Новий бюджет» wizard (BUD-01) with «Почати з нуля» and no limits: the whole current month as the first period
 * when the owner starts mid-month, then «Створити бюджет». Ends on «Планування → Бюджет».
 */
export async function createBudgetFromScratch(page: Page): Promise<void> {
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Новий бюджет" })).toBeVisible();
  await main.getByRole("radio", { name: /^Почати з нуля/ }).check();
  await main.getByRole("button", { name: "Далі" }).click();
  await expect(main.getByText("Крок 2: Період — поточний")).toBeVisible();
  const wholeMonth = main.getByRole("radio", { name: /^З 1 / });
  if (await wholeMonth.count()) await wholeMonth.check(); // only when today is not the first day of the period
  await main.getByRole("button", { name: "Далі" }).click();
  await expect(main.getByText("Крок 3: Ліміти — поточний")).toBeVisible();
  await main.getByRole("button", { name: "Далі" }).click();
  await expect(main.getByText("Крок 4: Розподіл — поточний")).toBeVisible();
  await main.getByRole("button", { name: "Створити бюджет" }).click();
  await expect(page.getByRole("heading", { name: "Бюджет", level: 1 })).toBeVisible();
}

/**
 * FIN-01@main-flows FR 1 and AC 2 (owner decision 2026-12-11, П-18): saving the «Новий рахунок» form returns to the
 * «Рахунки» list; creating the first account of a space does not open the budget wizard.
 */
export async function expectBackOnAccountsList(page: Page): Promise<void> {
  await expect(page).toHaveURL(/money\/accounts$/);
  await expect(page.getByRole("heading", { name: "Рахунки", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Новий бюджет" })).toHaveCount(0);
}

/**
 * A page of «Планування», reached through whichever main menu the app shows. The menu is told apart by what the user
 * sees in «Основна навігація», once it is there: with the top menu (CMP-69@accounts, UX-09@accounts FR 2, 4) it holds
 * the section «Планування» as a link and the section's pages are a second navigation named «Планування»; with the side
 * menu (CMP-69@poc, UX-09@PoC) it holds the pages themselves under the group name. Each branch demands its own links:
 * a link missing from the menu that is shown fails the step, the other menu is never tried instead.
 *
 * The side menu branch is temporary: it goes away once the top menu (#2362) is in main.
 */
export async function openPlanningPage(
  page: Page,
  name: "Бюджет" | "Цілі" | "Регулярні платежі" | "Борги",
): Promise<void> {
  const nav = page.getByRole("navigation", { name: "Основна навігація" });
  const section = nav.getByRole("link", { name: "Планування", exact: true });
  // Waits for the shell: one of the two is in the menu as soon as it is drawn.
  await expect(section.or(nav.getByRole("link", { name: "Бюджет", exact: true }))).toBeVisible();
  if (await section.count()) {
    await section.click();
    const pages = page.getByRole("navigation", { name: "Планування", exact: true });
    await pages.getByRole("link", { name, exact: true }).click();
    return;
  }
  // Temporary (side menu): remove after #2362 is in main.
  await expect(nav.getByText("Планування", { exact: true })).toBeVisible();
  await nav.getByRole("link", { name, exact: true }).click();
}

/** The «…» menu of the open transaction detail (FIN-03@PoC FR 27): «Ще дії» → the menu item. */
export async function chooseDetailAction(page: Page, item: string | RegExp): Promise<void> {
  await page.getByRole("complementary").getByRole("button", { name: "Ще дії" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

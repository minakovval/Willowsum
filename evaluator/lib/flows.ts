import { expect, type Page } from "@playwright/test";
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

export async function signUp(page: Page, who: Person): Promise<void> {
  await page.goto("/#/signup");
  await page.getByLabel("Ім’я").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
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
  await expect(page.getByText("Email підтверджено")).toBeVisible();
}

export async function fillSignIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/#/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Пароль").first().fill(password);
  await page.getByRole("button", { name: "Увійти" }).click();
}

/** A new owner who is signed in and looking at «Планування → Бюджет». */
export async function registerAndSignIn(page: Page, baseURL: string, who: Person): Promise<void> {
  await signUp(page, who);
  await confirmEmail(page, baseURL, who);
  await fillSignIn(page, who.email, who.password);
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

import { expect, test } from "@playwright/test";
import { confirmEmail, fillSignIn, OLENA, openPlanningPage, signUp } from "../lib/flows.ts";

// The old or the new wording of the renamed texts; the old alternatives go away once the renames are on main.
const CONFIRM_FIRST = /Спершу підтвердіть email|Спершу підтвердіть пошту/;
const SIGN_IN_REFUSED = /Невірний email або пароль|Пошта або пароль не підійшли — перевірте й введіть ще раз/;

// JRN-05@PoC moment 1 («Після входу відкривається стартова сторінка»; для нового простору без транзакцій — «Транзакції», UX-09@main-flows FR 1), ACC-01@PoC FR 3–5, 7, 9, 11, AC 1, 5, 7, 10, 13, 15,
// UJ-01 stage 2, UJ-02 stage 1. The owner of a new family signs up, cannot enter before confirming the e-mail, then signs in.
test("вхід: реєстрація, непідтверджений акаунт, підтвердження і вхід на «Транзакції»", async ({
  page,
  baseURL,
}) => {
  await test.step("реєстрація: форма без входу через Google/Apple, відповідь «Перевірте пошту»", async () => {
    await page.goto("/#/signup");
    await expect(page.getByRole("button", { name: /Google|Apple/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Створити акаунт" })).toBeDisabled();
    await signUp(page, OLENA);
    await expect(page.getByText(OLENA.email)).toBeVisible();
    await expect(page.getByRole("button", { name: /Надіслати ще раз/ })).toBeDisabled();
  });

  await test.step("вхід до підтвердження: «Спершу підтвердіть email», сесії немає", async () => {
    await page.goto("/#/login");
    await expect(page.getByText(/Увійти за посиланням/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Google|Apple/ })).toHaveCount(0);
    await fillSignIn(page, OLENA.email, OLENA.password);
    await expect(page.getByText(CONFIRM_FIRST)).toBeVisible();
    await expect(page.getByRole("button", { name: "Надіслати лист ще раз" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Бюджет", level: 1 })).toHaveCount(0);
  });

  await test.step("підтвердження email", async () => {
    // A resent letter replaces the live link (ACC-01 FR 5): the helper takes the link of the newest letter.
    await page.getByRole("button", { name: "Надіслати лист ще раз" }).click();
    await confirmEmail(page, baseURL!, OLENA);
  });

  await test.step("невдалий вхід: одне повідомлення для невірного пароля і невідомого email", async () => {
    await fillSignIn(page, OLENA.email, "wrong-password-0000");
    await expect(page.getByText(SIGN_IN_REFUSED)).toBeVisible();
    await fillSignIn(page, "nobody.here@example.com", OLENA.password);
    await expect(page.getByText(SIGN_IN_REFUSED)).toBeVisible();
  });

  await test.step("пароль можна показати й сховати", async () => {
    await page.goto("/#/login");
    const field = page.getByLabel("Пароль").first();
    await field.fill("visible-check-0000");
    const toggle = page.getByRole("button", { name: "Показати пароль" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(field).toHaveAttribute("type", "text");
    await toggle.click();
    await expect(field).toHaveAttribute("type", "password");
  });

  await test.step("вхід: сторінка «Транзакції» простору «Родина Коваленко» без кроків онбордингу, далі «Бюджет»", async () => {
    await fillSignIn(page, OLENA.email, OLENA.password);
    await expect(page.getByRole("heading", { name: "Транзакції", level: 1 })).toBeVisible();
    await expect(page).toHaveURL(/money\/transactions/);
    await openPlanningPage(page, "Бюджет");
    await expect(page.getByRole("heading", { name: "Бюджет", level: 1 })).toBeVisible();
    await expect(page).toHaveURL(/planning\/budget/);
    await expect(page.getByText("Родина Коваленко").first()).toBeVisible();
    await expect(page.getByText("Бюджету ще немає")).toBeVisible();
    await expect(page.getByText("Створити за моїми витратами")).toBeVisible();
    await expect(page.getByText("Почати з нуля")).toBeVisible();
  });
});

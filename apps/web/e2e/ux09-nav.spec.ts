import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * UX-09@ds AC15, AC17 (the owner's decision of 2026-12-30): the menus lead where they say, with the real API at 1280 px.
 */
test("UX-09@ds AC15, AC17: «Налаштування» from the profile menu; «Імпорт» → «Транзакції» → «Імпорт» by the menu", async ({
  page,
  stack,
}) => {
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Email підтверджено");
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);

  await page
    .getByRole("banner")
    .getByRole("button", { name: /Меню профілю/ })
    .click();
  await page.getByRole("menuitem", { name: "Налаштування", exact: true }).click();
  await expect(h1(page)).toHaveText("Налаштування");

  await page.goto("/#/money/transactions/import");
  await expect(h1(page)).toHaveText("Імпорт");
  const row = (name: string) => page.locator(".ws-nav-page").filter({ hasText: name });
  await row("Транзакції").click();
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  await row("Імпорт").click();
  await expect(page).toHaveURL(/#\/money\/transactions\/import$/);
  await expect(h1(page)).toHaveText("Імпорт");
});

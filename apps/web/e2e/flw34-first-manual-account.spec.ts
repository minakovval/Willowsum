import { expect, test, type Page } from "@playwright/test";
import { World } from "./world.ts";

/**
 * FLW-34@PoC AC4 end to end (wave 2, row 148; the owner's decision 2026-12-03, point 3): the first manual account
 * «Гаманець» of the type «Готівка» with a balance of 800 € is saved in the form «Новий рахунок» — with no budget in the
 * space the creation of the budget opens (from scratch: the step «Вести вручну» does not exist), with a budget the person
 * returns to the list «Рахунки». The real API and a real browser at 1280 px; synthetic data only.
 */
test.use({ viewport: { width: 1280, height: 800 } });

/** The form «Новий рахунок» of the type «Готівка» filled as in the scenario and saved. */
async function addWallet(page: Page): Promise<void> {
  await page.goto("/#/money/accounts/new?type=cash");
  const dialog = page.getByRole("dialog", { name: "Новий рахунок" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: /^Назва/ }).fill("Гаманець");
  await dialog.getByRole("button", { name: "Далі" }).click();
  await dialog.getByRole("textbox", { name: /^Залишок/ }).fill("800");
  await dialog.getByRole("button", { name: /^Валюта/ }).click();
  await page.getByRole("combobox", { name: "Пошук" }).fill("EUR");
  await page.getByRole("option", { name: "EUR", exact: true }).click();
  await dialog.getByRole("button", { name: "Далі" }).click();
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/v1/accounts") && r.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Додати рахунок" }).click();
  expect((await saved).status()).toBe(201);
}

test("FLW-34@PoC AC4: a first manual account with 800 € and no budget in the space — «Гаманець» is created and the creation of the budget opens, from scratch", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const p = world.page;
    expect((await world.api<{ items: unknown[] }>("GET", "/v1/accounts")).items).toHaveLength(0);
    await addWallet(p);

    const accounts = (
      await world.api<{
        items: {
          name: string;
          kind: string;
          currencies: { currency: string; amount: { amount: string } }[];
        }[];
      }>("GET", "/v1/accounts")
    ).items;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ name: "Гаманець", kind: "cash" });
    expect(accounts[0]!.currencies[0]).toMatchObject({ currency: "EUR" });
    expect(accounts[0]!.currencies[0]!.amount.amount).toMatch(/^800(\.0+)?$/);

    // The budget does not exist yet, so its creation opens — «Почати з нуля», with no step «Вести вручну».
    await expect(p).toHaveURL(/#\/planning\/budget/);
    await expect(p.getByRole("radio", { name: /^Почати з нуля/ })).toBeVisible();
    await expect(p.getByText("Вести вручну")).toHaveCount(0);
  } finally {
    await world.close();
  }
});

test("FLW-34@PoC AC4: the same account in a space that already has a budget — back to the list «Рахунки»", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const p = world.page;
    const groceries = await world.categoryId("Продукти");
    await world.api(
      "POST",
      "/v1/budget",
      {
        firstPeriod: new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" })
          .format(new Date())
          .slice(0, 7),
        incomePlan: { amount: "3000.00", currency: "EUR" },
        limits: [{ categoryId: groceries, amount: { amount: "400.00", currency: "EUR" } }],
      },
      [201],
    );
    await addWallet(p);
    await expect(p).toHaveURL(/#\/money\/accounts$/);
    await expect(p.getByText("Гаманець").first()).toBeVisible();
  } finally {
    await world.close();
  }
});

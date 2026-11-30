import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * FLW-41@PoC FR 1, FR 2 (BUD-14@PoC FR 2, FR 3, AC1, AC16): the details of a transaction on the real stack — the merchant
 * with initials and «Оригінальний опис: …»; «Перейменувати мерчанта», «Об'єднати з…», «Роз'єднати» change the merchant
 * for the space and leave the bank's description as it was. 1280 px with long names; the screenshot goes to `WS_SHOT`.
 */
const LONG = "Надзвичайнодовганазвамерчантабезпробілівдляперевірки переносу рядка в деталях";

test("FLW-41@PoC FR 1, FR 2: rename, merge and unmerge a merchant in the details", async ({ browser }) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("500.00"),
      balanceDate: "2026-11-01",
    });
    const silpo = await world.transaction(account, "-10.00", "2026-11-05", null, "SILPO 1234");
    await world.transaction(account, "-11.00", "2026-11-06", null, "SILPO 1234");
    const other = await world.transaction(account, "-12.00", "2026-11-07", null, "Starbucks Coffee");
    const p = world.page;
    await p.setViewportSize({ width: 1280, height: 900 });

    // FR 1: the merchant with its initials and the bank's text.
    await p.goto(`/#/money/transactions/${silpo}`);
    await expect(p.getByText("Оригінальний опис: SILPO 1234")).toBeVisible();

    // FR 2: «Перейменувати мерчанта» — the name changes for the space, the description stays.
    await p.getByRole("button", { name: "Перейменувати мерчанта" }).click();
    await p.getByRole("textbox", { name: /Назва мерчанта/ }).fill(LONG);
    await p.getByRole("button", { name: "Зберегти" }).click();
    await expect(p.getByRole("heading", { level: 1 })).toHaveText(LONG);
    await expect(p.getByText("Оригінальний опис: SILPO 1234")).toBeVisible();
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/flw41-merchant-details-1280.png",
      fullPage: true,
    });

    // FR 2: «Об'єднати з…» — «Starbucks Coffee» joins; «Роз'єднати» undoes it.
    await p.goto(`/#/money/transactions/${silpo}`);
    await p.getByRole("button", { name: "Об’єднати з…" }).click();
    const dialog = p.getByRole("dialog");
    await dialog.getByRole("radio", { name: /Starbucks Coffee/ }).check({ force: true });
    await dialog.getByRole("button", { name: "Об’єднати", exact: true }).click();
    await expect(dialog).toBeHidden();
    // «Роз'єднати» is on the transaction of the description that joined, not on the one that stays.
    await expect(p.getByRole("button", { name: "Роз’єднати" })).toHaveCount(0);
    await p.goto(`/#/money/transactions/${other}`);
    await expect(p.getByRole("heading", { level: 1 })).toHaveText(LONG);
    await expect(p.getByText("Оригінальний опис: Starbucks Coffee")).toBeVisible();
    await expect(p.getByRole("button", { name: "Роз’єднати" })).toBeVisible();
    await p.getByRole("button", { name: "Роз’єднати" }).click();
    await expect(p.getByRole("heading", { level: 1 })).toHaveText("Starbucks Coffee");
  } finally {
    await world.close();
  }
});

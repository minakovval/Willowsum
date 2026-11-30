import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * FIN-03@PoC FR 37 (AC32): «Редагувати» in the details of a transaction on the real stack — the merchant and the
 * description change for this transaction only, the others of the same merchant stay. 1280 px with long texts; the
 * screenshot of the dialog goes to `WS_SHOT`.
 */
const LONG = "Надзвичайнодовганазвамерчантабезпробілівдляперевірки переносу рядка в діалозі редагування";

test("FIN-03@PoC FR 37: change the merchant and the description of one transaction", async ({ browser }) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("500.00"),
      balanceDate: "2026-11-01",
    });
    const first = await world.transaction(account, "-9.99", "2026-11-05", null, "PAYPAL");
    const second = await world.transaction(account, "-5.00", "2026-11-06", null, "PAYPAL");
    const p = world.page;
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.goto(`/#/money/transactions/${first}`);
    await p.getByRole("button", { name: "Редагувати" }).click();
    const dialog = p.getByRole("dialog", { name: "Редагувати транзакцію" });
    await dialog.getByRole("textbox", { name: "Опис" }).fill(LONG);
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/fin03e-edit-transaction-1280.png",
      fullPage: true,
    });
    await dialog.getByRole("textbox", { name: "Опис" }).fill("Сімейна підписка");
    await dialog.getByRole("button", { name: /^Мерчант/ }).click();
    await dialog.getByRole("combobox").fill("Spotify");
    await dialog.getByRole("option", { name: /Додати «Spotify»/ }).click();
    await dialog.getByRole("button", { name: "Зберегти" }).click();
    await expect(dialog).toBeHidden();
    await expect(p.getByRole("heading", { level: 1 })).toHaveText("Spotify");
    await expect(p.getByText("Сімейна підписка")).toBeVisible();
    // FR 15, AC8: «Зберегти як правило» beside the category change.
    await p.goto(`/#/money/transactions/${second}`);
    await p.getByRole("button", { name: "Змінити категорію" }).click();
    await expect(p.getByRole("checkbox", { name: "Зберегти як правило" })).toBeVisible();
    await p.screenshot({
      path: process.env["WS_SHOT2"] ?? "test-results/fin03-save-as-rule-1280.png",
      fullPage: true,
    });
    await p.goto(`/#/money/transactions/${second}`);
    await expect(p.getByRole("heading", { level: 1 })).toHaveText("PayPal");
  } finally {
    await world.close();
  }
});

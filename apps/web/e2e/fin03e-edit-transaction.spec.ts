import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * FIN-03@PoC FR 37 (numbered 38 in the requirement now; AC32): the pencils of the merchant and of the description in the
 * details of a transaction on the real stack — the merchant and the description change for this transaction only, the
 * others of the same merchant stay. 1280 px with long texts; the screenshot of the dialog goes to `WS_SHOT`.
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
    // Owner 2026-11-26 (FIN-03@PoC FR 38): no «Редагувати» button — a pencil in the row of each value. The merchant's
    // pencil opens «Змінити мерчанта» with the scope «Лише в цій транзакції» chosen; the description has its own pencil.
    await p.getByRole("button", { name: "Змінити мерчанта" }).click();
    const merchant = p.getByRole("dialog", { name: "Змінити мерчанта" });
    await expect(merchant.getByRole("radio", { name: /^Лише в цій транзакції/ })).toBeChecked();
    await merchant.getByRole("textbox", { name: /Назва/ }).fill(LONG);
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/fin03e-edit-transaction-1280.png",
      fullPage: true,
    });
    await merchant.getByRole("textbox", { name: /Назва/ }).fill("Spotify");
    await merchant.getByRole("button", { name: "Зберегти" }).click();
    await expect(merchant).toBeHidden();
    await expect(p.getByRole("heading", { level: 1 })).toHaveText("Spotify");
    await p.getByRole("button", { name: "Змінити опис" }).click();
    const description = p.getByRole("dialog", { name: "Змінити опис" });
    await description.getByRole("textbox", { name: "Опис" }).fill("Сімейна підписка");
    await description.getByRole("button", { name: "Зберегти" }).click();
    await expect(description).toBeHidden();
    await expect(p.getByText("Сімейна підписка")).toBeVisible();
    await expect(p.getByRole("heading", { level: 1 })).toHaveText("Spotify");
    // FR 15, AC8: the rule is saved from the category change, by the checkbox «Запам'ятати: …» (was «Зберегти як правило»).
    await p.goto(`/#/money/transactions/${second}`);
    await p.getByRole("button", { name: "Змінити категорію" }).click();
    await expect(
      p.getByRole("dialog", { name: "Змінити категорію" }).getByRole("checkbox", { name: /^Запам’ятати: / }),
    ).toBeVisible();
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

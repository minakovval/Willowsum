import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * DS-03@poc AC10 (UI part), AC6 on the real stack: «Видалити» a transaction entered by hand → the toast «Транзакцію
 * видалено» with «Відмінити» → the row is back; a search with no results → «Нічого не знайдено» with the
 * only action «Скинути пошук», which brings the list back.
 * Long names; the screenshots go to `WS_SHOT_TOAST`, `WS_SHOT_NONE` and `WS_SHOT_TOAST_FOCUS` («Відмінити» with `focus-visible` after F6) (1280 px).
 */
const LONG = "Надзвичайнодовганазвамерчантабезпробілівдляперевіркипереносурядкавтаблицітранзакцій";

test("DS-03@poc AC10: «Відмінити» in the toast after «Видалити» brings the row back; AC6: «Нічого не знайдено» after a search has «Скинути пошук»", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("250000.00"),
      balanceDate: "2026-11-01",
    });
    await world.transaction(account, "-123456.78", "2026-11-05", null, LONG);
    await world.transaction(account, "-9.99", "2026-11-07", null, "Сільпо");
    const p = world.page;
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.goto("/#/money/transactions");
    await p.getByRole("link", { name: /^Сільпо,/ }).click();
    const panel = p.getByRole("complementary");
    await panel.getByRole("button", { name: "Ще дії" }).click();
    await p.getByRole("menuitem", { name: /Видалити/ }).click();
    await p
      .getByRole("alertdialog", { name: /^Видалити\s«.+»,\s.+\sвід\s.+\?$/ })
      .getByRole("button", { name: "Видалити транзакцію" })
      .click();
    const toast = p.getByText("Транзакцію видалено").locator("xpath=ancestor::*[@role='status'][1]");
    await expect(toast).toBeVisible();
    await expect(p.getByRole("link", { name: /^Сільпо,/ })).toHaveCount(0);
    await p.screenshot({ path: process.env["WS_SHOT_TOAST"] ?? "test-results/ds03-toast-1280.png" });
    await toast.getByRole("button", { name: "Відмінити" }).click();
    await expect(p.getByText("Транзакцію повернуто")).toBeVisible();
    await expect(p.getByRole("link", { name: /^Сільпо,/ })).toBeVisible();

    await p.getByRole("searchbox").fill("немаєтакого");
    const none = p.getByRole("region", { name: "Нічого не знайдено" });
    await expect(none).toBeVisible();
    await expect(none.getByRole("button")).toHaveCount(1);
    await p.screenshot({ path: process.env["WS_SHOT_NONE"] ?? "test-results/ds03-none-1280.png" });
    await none.getByRole("button", { name: "Скинути пошук" }).click();
    await expect(p.getByRole("link", { name: /^Сільпо,/ })).toBeVisible();
  } finally {
    await world.close();
  }
});

test("DS-03@poc AC10: «Відмінити» in the toast is reachable from the keyboard: F6 moves the focus to it, Enter restores the row, Ctrl+Z does the same without moving", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("250000.00"),
      balanceDate: "2026-11-01",
    });
    await world.transaction(account, "-9.99", "2026-11-07", null, "Сільпо");
    const p = world.page;
    await p.setViewportSize({ width: 1280, height: 900 });
    const remove = async () => {
      await p.goto("/#/money/transactions");
      await p.getByRole("link", { name: /^Сільпо,/ }).click();
      await p.getByRole("complementary").getByRole("button", { name: "Ще дії" }).click();
      await p.getByRole("menuitem", { name: /Видалити/ }).click();
      await p
        .getByRole("alertdialog", { name: /^Видалити\s«.+»,\s.+\sвід\s.+\?$/ })
        .getByRole("button", { name: "Видалити транзакцію" })
        .click();
      await expect(p.getByText("Транзакцію видалено")).toBeVisible();
    };
    await remove();
    await p.keyboard.press("F6");
    await expect(p.getByRole("button", { name: "Відмінити" })).toBeFocused();
    await expect(p.getByRole("button", { name: "Відмінити" })).toHaveCSS("outline-style", "solid");
    await p.screenshot({
      path: process.env["WS_SHOT_TOAST_FOCUS"] ?? "test-results/ds03-toast-focus-1280.png",
    });
    await p.keyboard.press("Enter");
    await expect(p.getByText("Транзакцію повернуто")).toBeVisible();
    await expect(p.getByRole("link", { name: /^Сільпо,/ })).toBeVisible();

    await remove();
    await p.keyboard.press("Control+z");
    await expect(p.getByText("Транзакцію повернуто")).toBeVisible();
    await expect(p.getByRole("link", { name: /^Сільпо,/ })).toBeVisible();
  } finally {
    await world.close();
  }
});

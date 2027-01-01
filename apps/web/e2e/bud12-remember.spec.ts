import { expect } from "@playwright/test";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { apply, upload } from "./acc-poc-support.ts";
import { test } from "./fixtures.ts";
import { eur, worldToday, World } from "./world.ts";

/**
 * BUD-12@poc FR 14, FR 6, AC8, AC12 in a real browser at 1280 px: in the opened group of «До розбору» «Запам'ятати» makes
 * the rule and confirms the group, the toast says how many, and «Відмінити» brings them back. The real API, worker and
 * PostgreSQL; the file is made here from synthetic rows (a long description among them).
 */
test.use({ viewport: { width: 1280, height: 800 } });

const LONG = "Синтетичний-постачальник-із-дуже-довгою-назвою-для-перевірки-переносу-тексту-в-групі-черги";

test("BUD-12@poc FR 14 e2e: «Запам'ятати» in an opened group confirms it with a toast, «Відмінити» brings the group back, at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const today = worldToday();
    await world.account({ kind: "current", name: "Поточний", balance: eur("1000.00"), balanceDate: today });
    await upload(
      page,
      "rozbir.csv",
      csv([
        ["Дата", "Сума", "Опис", "Статус"],
        [today, "-10.00", "Сільпо 12", "виконано"],
        [today, "-8.00", "Сільпо 12", "виконано"],
        [today, "-20.00", LONG, "виконано"],
        [today, "-21.00", LONG, "виконано"],
      ]),
      "Поточний",
    );
    await apply(page);
    // The group offers «Запам'ятати» only with a category, and the categoriser sets it in the background.
    await expect
      .poll(
        async () => {
          const list = await world.api<{ items: { id: string; counterparty: string | null }[] }>(
            "GET",
            "/v1/transactions?limit=100",
          );
          const mine = list.items.filter((t) => t.counterparty?.startsWith("Сільпо"));
          if (mine.length !== 2) return false;
          const found = await Promise.all(
            mine.map((t) =>
              world.api<{ categoryId: string | null }>("GET", `/v1/transactions/${t.id}/category`),
            ),
          );
          return found.every((c) => c.categoryId !== null);
        },
        { timeout: 240_000 },
      )
      .toBe(true);
    await page.goto("/#/money/transactions/review");
    await page.getByText("Отримувачі / платники").click();
    const queue = page.getByRole("list", { name: "Отримувачі / платники в черзі" });
    await expect(queue).toBeVisible();
    await queue.getByRole("button", { name: /^Розгорнути групу «Сільпо/ }).click();
    const action = page.getByRole("button", { name: "Запам’ятати й підтвердити групу" });
    await expect(action).toBeVisible();
    // Owner 2026-12-11: «Запам'ятати й підтвердити групу» is the only «Запам'ятати» of a whole group — no checkbox.
    await expect(page.getByRole("checkbox", { name: /^Запам’ятати/ })).toHaveCount(0);
    // The panel's transaction list has loaded (rows, not the skeleton) before the screenshot.
    await expect(page.getByRole("checkbox", { name: /^Підтвердити разом з групою/ })).toHaveCount(2);
    await page.mouse.move(900, 20);
    await page.screenshot({
      path: (process.env["WS_SHOT"] ?? "test-results/bud12-remember-1280.png").replace(".png", "-open.png"),
    });
    await action.click();
    const toast = page.locator(".ws-toast");
    await expect(toast).toContainText("Запам’ятано: Сільпо");
    await expect(toast).toContainText(/Підтверджено 2\s+транзакці/);
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud12-remember-1280.png" });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
    await toast.getByRole("button", { name: "Відмінити" }).click();
    await expect(page.locator(".ws-toast")).toContainText("Відмінено");
    await expect(queue.getByRole("button", { name: /групу «Сільпо/ })).toBeVisible();
    await expect
      .poll(async () => (await world.api<{ items: unknown[] }>("GET", "/v1/category-rules")).items.length)
      .toBe(0);
  } finally {
    await world.close();
  }
});

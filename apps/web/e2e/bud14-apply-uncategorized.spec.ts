import { expect, test } from "@playwright/test";
import { dayOf, eur, worldToday, monthOf, World } from "./world.ts";

/**
 * BUD-14@poc FR 18, AC18–AC19 in a real browser at 1280 px: «Поставити категорії транзакціям без категорії» on
 * «Правила категорій» with long rule values and a long unbroken word; the result notice (RunNotice) names the changed
 * transactions and offers «Відмінити». The real API, worker and PostgreSQL; the data is synthetic.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const LONG = "Синтетичний-постачальник-із-дуже-довгою-назвою-для-перевірки-переносу-тексту-у-таблиці-правил";

test("BUD-14@poc FR 18 e2e: the action runs over the transactions without a category and the notice shows the result with «Відмінити» at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const accountId = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("10000.00"),
      balanceDate: dayOf(monthOf(worldToday()), 1),
    });
    const date = dayOf(monthOf(worldToday()), 1);
    for (const [i, name] of [LONG, LONG, `${LONG} другий`, "Синтетична кав'ярня"].entries())
      await world.api("POST", "/v1/transactions", {
        accountId,
        amount: eur(`-${5 + i}.00`),
        date,
        counterparty: name,
        description: name,
      });
    await world.api("POST", "/v1/category-rules", {
      conditions: [{ field: "description", operator: "contains", value: LONG }],
      categoryId: await world.categoryId("Продукти"),
    });
    await page.goto("/#/money/transactions/rules");
    await page.getByRole("button", { name: "Поставити категорії транзакціям без категорії" }).click();
    const notice = page.getByRole("status").filter({ hasText: "Транзакції отримали категорію" });
    await expect(notice).toBeVisible({ timeout: 40_000 });
    await expect(notice.getByRole("button", { name: "Відмінити" })).toBeVisible();
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/bud14-apply-uncategorized-1280.png",
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});

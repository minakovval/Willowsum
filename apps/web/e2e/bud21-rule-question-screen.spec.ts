import { expect } from "@playwright/test";
import { ownerQuery } from "../../api/test/e2e-support.ts";
import { test } from "./fixtures.ts";
import { eur, worldToday, World } from "./world.ts";

/**
 * BUD-21@main-flows FR 13, AC18 in a real browser at 1280 px: the question «Створити правило» of an unsure merchant
 * stays under the queue after «Підтвердити» and under «Усе розібрано» after the last row, with a long merchant name
 * (60+ characters and one word without spaces) and a long category name. The real API and PostgreSQL; the past purchases
 * «з файлу» and the queue are set as the owner (what the import and the categoriser do with time). The screenshots go to
 * `WS_SHOT_DIR` (docs/design/bud21-rule-question/).
 */
test.use({ viewport: { width: 1280, height: 800 } });

const MERCHANT =
  "Роздрібна мережа побутової техніки з дуже довгою назвою Синтетичний-постачальник-із-дуже-довгою-назвою";
const LONG_CATEGORY = "Дуже довга назва категорії витрат для перевірки переносу ряд";
const shotDir = process.env["WS_SHOT_DIR"] ?? "test-results";

const daysBefore = (today: string, days: number): string => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

test("BUD-21@main-flows FR 13, AC18 e2e: the question stays under the queue and under «Усе розібрано», long texts, at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const today = worldToday();
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("1000.00"),
      balanceDate: today,
    });
    const tree = await world.api<{ groups: { id: string; kind: string }[] }>("GET", "/v1/categories");
    const expense = tree.groups.find((g) => g.kind === "expense")!;
    await world.api("POST", "/v1/categories", { name: LONG_CATEGORY, groupId: expense.id });
    const household = await world.householdId();
    // 12 of 20 past purchases in the long category, 8 in another one, alternating: the merchant is unsure (FR 13).
    const turns = Array.from({ length: 20 }, (_, k) => (k % 5 < 3 ? LONG_CATEGORY : "Кафе і ресторани"));
    for (const [k, name] of turns.entries()) {
      const id = await world.transaction(account, `-${10 + k}.00`, daysBefore(today, 30 + k), null, MERCHANT);
      await ownerQuery(
        world.databaseUrl,
        `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
         VALUES ($1, $2, $3, 'file') ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = $3, source = 'file'`,
        [household, id, await world.categoryId(name)],
      );
    }
    const queued = [
      await world.transaction(account, "-2499.00", daysBefore(today, 2), null, MERCHANT),
      await world.transaction(account, "-1250.00", daysBefore(today, 1), null, MERCHANT),
    ];
    await ownerQuery(
      world.databaseUrl,
      `UPDATE transactions.transactions SET review = 'queued' WHERE household_id = $1 AND id = ANY($2::uuid[])`,
      [household, queued],
    );
    await page.goto("/#/money/transactions/review");
    await page.getByText("По одній").click();
    // The queued rows have no category: «Лишити без категорії» stands in place of «Підтвердити» (BUD-01@poc AC 25).
    const confirm = page.getByRole("button", { name: "Лишити без категорії" });
    const question = page.getByRole("region", { name: "Питання про правило" });
    await confirm.click();
    await expect(question).toBeVisible({ timeout: 10_000 });
    await expect(question).toContainText(/12\D+20\D+минулих покупок/);
    await page.mouse.move(900, 20);
    await page.screenshot({ path: `${shotDir}/bud21-rule-question-queue-1280.png`, fullPage: true });
    await confirm.click();
    await expect(page.getByRole("heading", { name: "Усе розібрано" })).toBeVisible();
    await expect(question).toBeVisible({ timeout: 10_000 });
    await page.mouse.move(900, 20);
    await page.screenshot({ path: `${shotDir}/bud21-rule-question-done-1280.png`, fullPage: true });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});

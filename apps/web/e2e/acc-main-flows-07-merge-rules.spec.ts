import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";

/**
 * Acceptance scenario 7 of the release card `main-flows` (G20 part 3): «Об'єднання правил» (BUD-14@main-flows) — the
 * condition «одне з» in a rule; two rules with the same category are offered as «Можна об'єднати», «Об'єднати» joins
 * them and «Відмінити» brings both back; rules that conflict show both. Rules are made through the API of a new space;
 * the screens are the product's. Chromium at 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const rule = (category: string, values: readonly string[]) => ({
  conditions: [{ field: "merchant", operator: "oneOf", values }],
  categoryId: category,
});

test("BUD-14@main-flows FR 1: a rule with the condition «одне з» shows its count and first values in «Правила категорій»", async ({
  browser,
}) => {
  test.setTimeout(100_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const groceries = await world.categoryId("Продукти");
    await world.api("POST", "/v1/category-rules", rule(groceries, ["Synthetic Market", "Synthetic Bazaar"]));
    await page.goto("/#/money/transactions/rules");
    await expect(page.getByText("Мерчант — одне з 2: Synthetic Market, Synthetic Bazaar")).toBeVisible({
      timeout: 25_000,
    });
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/acc-main-flows-07-one-of-1280.png",
    });
  } finally {
    await world.close();
  }
});

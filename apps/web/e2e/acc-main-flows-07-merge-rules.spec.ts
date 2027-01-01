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
    await expect(
      page.getByText("Отримувач / платник — одне з 2: Synthetic Market, Synthetic Bazaar"),
    ).toBeVisible({
      timeout: 25_000,
    });
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/acc-main-flows-07-one-of-1280.png",
    });
  } finally {
    await world.close();
  }
});

const equalsRule = (category: string, value: string) => ({
  conditions: [{ field: "merchant", operator: "equals", value }],
  categoryId: category,
});

test("BUD-14@main-flows FR 4, FR 6, AC2, AC7: three rules of one category are offered as «Можна об'єднати», «Об'єднати» makes one «одне з» rule and «Відмінити» brings the three back", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const groceries = await world.categoryId("Продукти");
    const long = "Synthetic-Wholesale-Market-With-A-Very-Long-Merchant-Name-That-Has-No-Spaces-At-All";
    for (const name of [long, "Synthetic Bazaar", "Synthetic Kiosk"])
      await world.api("POST", "/v1/category-rules", equalsRule(groceries, name));
    await page.goto("/#/money/transactions/rules");
    await expect(page.getByText("Можна об'єднати: 1 група правил")).toBeVisible({ timeout: 25_000 });
    await page.getByRole("button", { name: "Переглянути" }).click();
    const dialog = page.getByRole("dialog", { name: "Правила, які можна об'єднати" });
    await expect(dialog.getByText("Стане:")).toBeVisible();
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/acc-main-flows-07-merge-1280.png",
    });
    // One list in the dialog: the button is as wide as its label, not as the group.
    const merge = dialog.getByRole("button", { name: /^Об'єднати:/ });
    expect((await merge.boundingBox())!.width).toBeLessThan((await dialog.boundingBox())!.width / 2);
    await merge.click();
    await expect(page.getByText("Об'єднано 3 правила")).toBeVisible();
    await expect(page.getByText(/Отримувач \/ платник — одне з 3/)).toBeVisible();
    await page.getByRole("button", { name: "Відмінити" }).click();
    await expect(page.getByText("Об'єднання відмінено: правила повернуто")).toBeVisible();
    await expect(page.getByText("Отримувач / платник = Synthetic Bazaar")).toBeVisible();
    await expect(page.getByText("Можна об'єднати: 1 група правил")).toBeVisible();
  } finally {
    await world.close();
  }
});

test("BUD-14@main-flows scenario 7, AC5: two rules that conflict show both and are not offered for joining, keeping one removes the other", async ({
  browser,
}) => {
  test.setTimeout(100_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.api(
      "POST",
      "/v1/category-rules",
      rule(await world.categoryId("Продукти"), ["Synthetic Market"]),
    );
    await world.api(
      "POST",
      "/v1/category-rules",
      rule(await world.categoryId("Кафе і ресторани"), ["Synthetic Market"]),
    );
    await page.goto("/#/money/transactions/rules");
    await expect(page.getByText("Можна об'єднати: 1 група правил")).toBeVisible({ timeout: 25_000 });
    await page.getByRole("button", { name: "Переглянути" }).click();
    const dialog = page.getByRole("dialog", { name: "Правила, які можна об'єднати" });
    await expect(dialog.getByText("Конфлікт: та сама умова, різні категорії")).toBeVisible();
    await expect(dialog.getByRole("heading", { level: 3 })).toHaveText(/Synthetic Market/);
    await expect(dialog.getByRole("listitem").filter({ hasText: /^№ 1 → Продукти/ })).toBeVisible();
    await expect(dialog.getByRole("listitem").filter({ hasText: /^№ 2 → Кафе і ресторани/ })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^Об'єднати:/ })).toHaveCount(0);
    await expect(dialog.getByText("Друге правило видалимо.")).toBeVisible();
    await dialog.getByRole("button", { name: "Лишити це правило: № 1, Продукти" }).click();
    await expect(page.getByText("Можна об'єднати: 1 група правил")).toHaveCount(0);
    await expect(page.getByText("1 правило · порядок = пріоритет")).toBeVisible();
    await expect(page.getByRole("cell", { name: "Продукти" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Кафе і ресторани" })).toHaveCount(0);
  } finally {
    await world.close();
  }
});

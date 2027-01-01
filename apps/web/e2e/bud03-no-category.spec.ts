import { expect, test, type Locator } from "@playwright/test";
import { dayOf, eur, monthOf, worldToday, World } from "./world.ts";

/**
 * BUD-03@poc FR 8, AC14 e2e (#2946) in a real browser at 1280×800: the breakdown of «Можна витратити» opens inside the
 * window, its lower part is reachable by a scroll of its own, and a regular payment without a category takes one right
 * there — then the sum holds it once. The real API, worker and PostgreSQL; the data is synthetic.
 */
test.use({ viewport: { width: 1280, height: 800 } });

/** The element lies inside the 1280×800 window and the page itself is not scrolled sideways. */
async function inWindow(element: Locator): Promise<void> {
  const box = (await element.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  expect(await element.page().evaluate(() => window.scrollX)).toBe(0);
}

test("BUD-03@poc AC14 e2e: a payment without a category takes one in the breakdown at 1280×800", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const today = worldToday();
    const month = monthOf(today);
    await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("10000.00"),
      balanceDate: dayOf(month, 1),
    });
    // «Продукти» is mandatory by default: its rest of 800 € is held beside the payment until the category is chosen.
    await world.api(
      "POST",
      "/v1/budget",
      {
        firstPeriod: month,
        incomePlan: eur("4000.00"),
        limits: [{ categoryId: await world.categoryId("Продукти"), amount: eur("800.00") }],
      },
      [201],
    );
    await world.api("POST", "/v1/recurring/payments", {
      type: "expense",
      frequency: "month",
      name: "Синтетична оренда",
      amount: eur("700.00"),
      anchorDate: today,
    });
    await page.goto(`/#/planning/budget?period=${month}`);
    // The page has read «no budget» before the seeding above; a hash change does not reload it.
    await page.reload();
    const amount = page.getByTestId("spendable-amount");
    await expect(amount).toHaveText(/^2\s500\s€$/, { timeout: 40_000 });

    await page.getByRole("button", { name: "Показати розбивку суми" }).click();
    const breakdown = page.getByRole("dialog", { name: "З чого складається сума" });
    await expect(breakdown.getByText("Сума може бути занижена")).toBeVisible();
    const choice = breakdown.getByRole("button", { name: /^Категорія для «Синтетична оренда»/ });
    await expect(choice).toBeVisible();
    await inWindow(breakdown);

    // The keyboard goes round: Shift+Tab from the first control reaches the last one, scrolled into sight.
    await expect(breakdown.getByRole("button", { name: "Закрити", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(breakdown.locator(":focus")).toBeInViewport({ ratio: 1 });
    await breakdown.locator(".bud-spend-total").scrollIntoViewIfNeeded();
    await expect(breakdown.locator(".bud-spend-total")).toBeInViewport({ ratio: 1 });
    await inWindow(breakdown);

    await choice.click();
    await page.getByRole("option", { name: "Продукти", exact: true }).click();
    await breakdown.getByRole("button", { name: "Зберегти: Синтетична оренда" }).click();
    await expect(breakdown.getByText("Категорію збережено")).toBeVisible();
    await expect(breakdown.getByText("Сума може бути занижена")).toHaveCount(0);
    await expect(breakdown.locator("li", { hasText: "Синтетична оренда" })).toHaveCount(1);
    // 4 000 − 700 − (800 − 700): the payment is subtracted once.
    await expect(amount).toHaveText(/^3\s200\s€$/);
    await inWindow(breakdown);
  } finally {
    await world.close();
  }
});

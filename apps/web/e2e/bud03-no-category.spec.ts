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

    // The heading with «×» and the total are pinned: in sight before and after the list is scrolled.
    const close = breakdown.getByRole("button", { name: "Закрити", exact: true });
    const total = breakdown.locator(".bud-spend-total");
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(total).toBeInViewport({ ratio: 1 });
    const box = breakdown.locator(".bud-spend-break");
    await box.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(close).toBeInViewport({ ratio: 1 });
    // Nothing of the scrolled list is painted over the pinned heading: «×» is the top element at its own place.
    await box.evaluate((el) => el.scrollTo(0, 60));
    const onTop = (el: Element) => {
      const at = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2));
    };
    expect(await close.evaluate(onTop)).toBe(true);
    await box.evaluate((el) => el.scrollTo(0, 0));

    // The keyboard goes round: Shift+Tab from the first control reaches the last one, scrolled into sight.
    await expect(breakdown.getByRole("button", { name: "Закрити", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(breakdown.locator(":focus")).toBeInViewport({ ratio: 1 });
    // A focused control never hides under the pinned heading or total, going back through the whole list.
    for (let i = 0; i < 12; i++) {
      const clear = await box.evaluate((el) => {
        const focused = document.activeElement!;
        if (focused.closest(".bud-spend-break-head")) return true;
        const at = focused.getBoundingClientRect();
        const head = el.querySelector(".bud-spend-break-head")!.getBoundingClientRect();
        const sum = el.querySelector(".bud-spend-total")!.getBoundingClientRect();
        return at.top >= head.bottom - 1 && at.bottom <= sum.top + 1;
      });
      expect(clear).toBe(true);
      await page.keyboard.press("Shift+Tab");
    }
    await inWindow(breakdown);

    await choice.click();
    await page.getByRole("option", { name: "Продукти", exact: true }).click();
    await breakdown.getByRole("button", { name: "Зберегти: Синтетична оренда" }).click();
    await expect(page.getByText("Синтетична оренда: категорія «Продукти»")).toBeVisible();
    await expect(breakdown.getByText("Сума може бути занижена")).toHaveCount(0);
    await expect(breakdown.locator("li", { hasText: "Синтетична оренда" })).toHaveCount(1);
    // 4 000 − 700 − (800 − 700): the payment is subtracted once.
    await expect(amount).toHaveText(/^3\s200\s€$/);
    await inWindow(breakdown);
    // «Відмінити» is clickable beside the open breakdown, and the payment is without a category again.
    await page.locator(".ws-toast").getByRole("button", { name: "Відмінити" }).click();
    await expect(amount).toHaveText(/^2\s500\s€$/);
  } finally {
    await world.close();
  }
});

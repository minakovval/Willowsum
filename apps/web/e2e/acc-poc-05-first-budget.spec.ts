import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";
import { worldToday } from "./today.ts";
import { dayOf, eur, monthOf, shiftMonth, World } from "./world.ts";

/**
 * Acceptance scenario 5 of the release card `poc` (wave 4, row 3): «Перший бюджет і ціль накопичення» — «Створити
 * бюджет» → «Створити за моїми витратами» on three full months → two limits corrected → the goal «Подорож» with an
 * amount and a date → «Внести». Real API and PostgreSQL, Chromium at 1280 px, synthetic amounts. The months are the
 * space's (today(space), ARC-03@poc FR 7: `worldToday`).
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("ACC-POC-05: «Створити за моїми витратами» gives the averages, «Можна витратити» shows the sum, the goal's contribution lowers it", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const m = monthOf(worldToday());
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("9000.00"),
      balanceDate: dayOf(shiftMonth(m, -4), 1),
    });
    // Three full months: «Продукти» 1 000 / 1 200 / 1 100 (average 1 100), «Кафе і ресторани» 200 / 300 / 250.
    const spending: readonly [number, string, string][] = [
      [-3, "1000.00", "200.00"],
      [-2, "1200.00", "300.00"],
      [-1, "1100.00", "250.00"],
    ];
    for (const [back, groceries, cafes] of spending) {
      const month = shiftMonth(m, back);
      await world.transaction(account, "4000.00", dayOf(month, 2), "Зарплата");
      await world.transaction(account, `-${groceries}`, dayOf(month, 10), "Продукти");
      await world.transaction(account, `-${cafes}`, dayOf(month, 15), "Кафе і ресторани");
    }

    await page.goto("/#/planning/budget");
    await page.getByRole("link", { name: "Створити за моїми витратами" }).click();
    // BUD-02@PoC FR 2 (owner, 2027-01-01): the ready budget of one page; the steps are «Скласти бюджет інакше».
    const limit = (category: string) => page.getByRole("textbox", { name: `Ліміт: ${category}` });
    await expect(page.getByRole("heading", { name: /^Ось ваш бюджет на / })).toBeVisible();
    await expect(limit("Продукти")).toHaveValue(/^1\s?100,00$/);
    await expect(page.getByText("Не розподілено", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Скласти бюджет інакше" }).click();
    await page.getByRole("button", { name: "Далі" }).click();
    // BUD-02@poc FR 5 and FR 14: the choice of the start opens only when today is not the first day of the month.
    await expect(page.getByRole("heading", { name: "Період бюджету" })).toBeVisible();
    if (worldToday().endsWith("-01")) await expect(page.getByRole("radio")).toHaveCount(0);
    else await page.getByRole("radio", { name: /^З 1 / }).check();
    await page.getByRole("button", { name: "Далі" }).click();
    // The limits are the averages of the three months, rounded: 1 100 € and 250 €; then two of them are corrected.
    await expect(limit("Продукти")).toHaveValue(/^1\s?100,00$/);
    await expect(limit("Кафе і ресторани")).toHaveValue(/^250,00$/);
    await limit("Продукти").fill("1200");
    await limit("Кафе і ресторани").fill("260");
    // ux-guide 11.7, WCAG 2.4.11: the bar with «Далі» is on screen in a low window and covers no focused field.
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: viewport.width, height: 500 });
    const next = page.getByRole("button", { name: "Далі" });
    await expect(next).toBeInViewport();
    const last = page.getByRole("textbox", { name: /^Ліміт: / }).last();
    await page.evaluate(() => window.scrollTo(0, 0));
    await last.focus();
    const bar = (await page.locator(".ws-action-bar").boundingBox())!;
    const field = (await last.boundingBox())!;
    expect(field.y + field.height).toBeLessThanOrEqual(bar.y);
    // The error appears when the field is left and makes the row taller: it is not left behind the bar.
    await last.evaluate((el) => el.scrollIntoView({ block: "end" }));
    await last.fill("abc");
    await page.keyboard.press("Shift+Tab");
    await expect(last).toHaveAttribute("aria-invalid", "true");
    const row = last.locator("xpath=ancestor::tr[1]");
    await expect
      .poll(async () => {
        const box = (await row.boundingBox())!;
        return box.y + box.height - (await page.locator(".ws-action-bar").boundingBox())!.y;
      })
      .toBeLessThanOrEqual(1);
    await last.fill("");
    await page.keyboard.press("Shift+Tab");
    await page.setViewportSize(viewport);
    await next.click();
    await expect(page.getByText(/^Можна витратити в \S+ ≈/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Розподіл профіциту" })).toBeVisible();
    // Back to the page of the ready budget: the corrected limits are on it, and it starts the budget.
    const back = page.getByRole("button", { name: "Назад" });
    for (const heading of ["Ліміти категорій", "Період бюджету", "Як створити бюджет?"]) {
      await back.click();
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    }
    await back.click();
    await expect(limit("Продукти")).toHaveValue(/^1\s?200,00$/);
    await expect(limit("Кафе і ресторани")).toHaveValue(/^260,00$/);
    await expect(page.getByText(/^Можна витратити в \S+ ≈/)).toBeVisible();
    await page.getByRole("button", { name: "Почати з цим бюджетом" }).click();
    await expect(page).toHaveURL(/#\/planning\/budget$/);
    await expect(page.getByText("Можна витратити", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("2 800 €", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/на день/)).toBeVisible();
    await page.goto("/#/planning/goals");
    await page.getByRole("button", { name: /^Подорож/ }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    await dlg.getByRole("textbox", { name: /^Назва/ }).fill("Подорож");
    await dlg.getByRole("textbox", { name: /^Цільова сума/ }).fill("3000");
    await dlg.getByRole("textbox", { name: /^Дата/ }).click();
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Наступний місяць" }).last().click();
    await page.getByRole("gridcell", { name: /^15 / }).click();
    await dlg.getByRole("button", { name: "Далі" }).click();
    await dlg.getByRole("button", { name: "Створити ціль" }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByText("Подорож").first()).toBeVisible();
    await page.getByRole("button", { name: "Внести" }).click();
    const deposit = page.getByRole("dialog", { name: /Внести у/ });
    await deposit.getByLabel(/Сума/).fill("500");
    await deposit.getByRole("button", { name: "Внести" }).click();
    await expect(deposit).toBeHidden();
    await expect(page.getByText(/500,00\s€/).first()).toBeVisible();

    // The goal's monthly need is in the plan of the month and lowers «Можна витратити».
    await page.goto("/#/planning/budget");
    await expect(page.getByText(/на день/)).toBeVisible();
    await expect(page.locator("main")).toContainText(/Цілі\s*−[1-9][\d\s]*\s€/);
    await expect(page.locator("main")).toContainText(/Обов’язкові: ще потрібно\s*−1\s?200\s€/);
    // 4 000 € of the plan − 1 200 € of the mandatory limit − the goal's need: less than the 2 800 € before the goal.
    await expect(page.getByText("2 800 €", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: "test-results/acc-poc-05-budget-goal-1280.png" });
  } finally {
    await world.close();
  }
});

import { expect, test } from "@playwright/test";
import { dayOf, eur, monthOf, shiftMonth, worldToday, World } from "./world.ts";

/**
 * BUD-02@poc FR 3 e2e (#2949) in a real browser at 1280 px: on the ready budget of «Створити за моїми витратами» and on
 * the limits step behind «Скласти бюджет інакше» the limit of a category is not less than its regular payments (23,98 €
 * of payments gives 30 €, not 20 €), and the hint of the step says so. The real API, worker and PostgreSQL; synthetic data with long category names and large amounts. The
 * screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });

const SUBSCRIPTIONS = "Синтетичні підписки на відео, музику та хмарні сховища";
const LONG = "Синтетичне-страхування-житла-без-пробілів-для-переносу";

test("BUD-02@poc FR 3 e2e: the proposed limit covers the category's regular payments and the hint says so at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const today = worldToday();
    const m = monthOf(today);
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("9000000.00"),
      balanceDate: dayOf(shiftMonth(m, -4), 1),
    });
    const tree = await world.api<{ groups: { id: string; kind: string }[] }>("GET", "/v1/categories");
    const groupId = tree.groups.find((g) => g.kind === "expense")!.id;
    for (const name of [SUBSCRIPTIONS, LONG]) await world.api("POST", "/v1/categories", { name, groupId });
    for (const back of [-3, -2, -1]) {
      const month = shiftMonth(m, back);
      await world.transaction(account, "1250000.00", dayOf(month, 2), "Зарплата");
      await world.transaction(account, "-23.98", dayOf(month, 5), SUBSCRIPTIONS);
      await world.transaction(account, "-987654.32", dayOf(month, 10), LONG);
    }
    // Due today: a past anchor in the month has no charge, a later one may not exist on the last days of the month.
    await world.api("POST", "/v1/recurring/payments", {
      type: "expense",
      frequency: "month",
      name: "Синтетична підписка",
      amount: eur("23.98"),
      anchorDate: today,
      categoryId: await world.categoryId(SUBSCRIPTIONS),
    });

    await page.goto("/#/planning/budget");
    // The page has read «no budget» before the seeding above.
    await page.reload();
    await page.getByRole("link", { name: "Створити за моїми витратами" }).click();
    // BUD-02@PoC FR 2 (owner, 2027-01-01): the ready budget of one page; the steps are «Скласти бюджет інакше».
    const limit = (category: string) => page.getByRole("textbox", { name: `Ліміт: ${category}` });
    await expect(page.getByRole("heading", { name: /^Ось ваш бюджет на / })).toBeVisible();
    await expect(limit(SUBSCRIPTIONS)).toHaveValue(/^30,00$/);
    await page.getByRole("button", { name: "Скласти бюджет інакше" }).click();
    await page.getByRole("button", { name: "Далі" }).click();
    await expect(page.getByRole("heading", { name: "Період бюджету" })).toBeVisible();
    // On the first day of a month there is no choice of a start.
    if (!today.endsWith("-01")) await page.getByRole("radio", { name: /^З 1 / }).check();
    await page.getByRole("button", { name: "Далі" }).click();

    await expect(limit(SUBSCRIPTIONS)).toHaveValue(/^30,00$/);
    await expect(limit(LONG)).toHaveValue(/^987\s?650,00$/);
    await expect(
      page.getByText(/округлено до 10\s€; не менше за регулярні платежі категорії\./),
    ).toBeVisible();
    // The window is made as tall as the page, so that the pinned action bar of a full-page shot covers no row.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: 1280, height: height + 100 });
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud02-limit-covers-1280.png" });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});

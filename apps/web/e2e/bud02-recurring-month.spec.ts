import { expect, test } from "@playwright/test";
import { dayOf, eur, monthOf, worldToday, World } from "./world.ts";

/**
 * BUD-02@PoC FR 9 e2e (#1046 item 2) in a real browser at 1280 px: the card «Регулярні платежі» of «Бюджет» lists the
 * month's payments with their status, from `GET /v1/recurring/months/{month}`. The real API, worker and PostgreSQL;
 * the data is synthetic. The month is the world's own day (`worldToday`, the day the recurring module counts), asked
 * for by `?period=`, so the module's own «today» never decides it. The screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const LONG = "Синтетична-підписка-без-пробілів-для-перевірки-переносу";

test("BUD-02@PoC FR 9 e2e: the card «Регулярні платежі» lists the month's payments with their status at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    // Both payments fall due today: a past anchor in the month has no charge (its next date is next month), a later
    // one may not exist on the last days of the month.
    const today = worldToday();
    const month = monthOf(today);
    await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("10000.00"),
      balanceDate: dayOf(month, 1),
    });
    await world.api("POST", "/v1/budget", { firstPeriod: month, incomePlan: eur("4000.00") }, [201]);
    await world.api("POST", "/v1/recurring/payments", {
      type: "expense",
      frequency: "month",
      name: "Синтетична оренда",
      amount: eur("700.00"),
      anchorDate: today,
    });
    await world.api("POST", "/v1/recurring/payments", {
      type: "expense",
      frequency: "month",
      name: LONG,
      amount: eur("40.00"),
      anchorDate: today,
    });
    await page.goto(`/#/planning/budget?period=${month}`);
    // The page has read «no budget» before the seeding above; a hash change does not reload it.
    await page.reload();
    const card = page.getByRole("region", { name: "Регулярні платежі" });
    await expect(card.getByRole("heading", { level: 2, name: "Регулярні платежі" })).toBeVisible();
    const list = card.getByRole("list", { name: "Регулярні платежі місяця" });
    const rows = list.getByRole("listitem");
    await expect(rows).toHaveCount(2, { timeout: 40_000 });
    await expect(rows.filter({ hasText: "Синтетична оренда" })).toContainText("700,00 €");
    await expect(rows.filter({ hasText: LONG })).toHaveCount(1);
    // Every payment carries its status, in words for a screen reader and as a marker for the eye.
    for (const row of await rows.all())
      await expect(row.getByText(/^Статус: (Очікується|Сплачено|Прострочено)/)).toHaveCount(1);
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud02-recurring-month-1280.png" });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});

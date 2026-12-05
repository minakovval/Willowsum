import { expect, test } from "./fixtures.ts";

/**
 * BUD-08@PoC EC4 in a real browser at 1280 px: the row «Потоки без курсу» of the screen «Грошовий потік» with the count
 * and the months of the flows left out, next to long goal names. Synthetic data, answered in the browser; the screenshot
 * goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const eur = (amount: string) => ({ amount, currency: "EUR" });
const month = (m: string) => ({
  month: m,
  income: eur("6000.00"),
  expenses: eur("4500.00"),
  netFlow: eur("1500.00"),
  savingsRate: "25.0",
  uncategorizedInflows: { count: 0, amount: eur("0.00") },
  goalContributions: { total: eur("500.00"), goals: [] },
  investmentContributions: eur("0.00"),
  investmentWithdrawals: eur("0.00"),
  debtRepayment: eur("0.00"),
  leftOnAccounts: eur("1000.00"),
  fromGoals: eur("0.00"),
});

test("BUD-08@PoC EC4: the row of flows without a rate fits 1280 px and names the months", async ({
  page,
}) => {
  const first = month("2026-08");
  const answers: Record<string, unknown> = {
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
    "/v1/cashflow": {
      type: "quarter",
      period: "2026-Q3",
      view: "monthly",
      currency: "EUR",
      months: [month("2026-07"), first, month("2026-09")],
      totals: { ...first, highest: "2026-09", lowest: "2026-07", averageMonthlyRate: "25.0" },
      loansWithoutRate: [],
      unpairedTransfers: 0,
      approximate: { nearestRateCount: 0, unavailableCount: 0 },
      unavailableFlows: {
        count: 3,
        months: [
          { month: "2026-08", count: 2 },
          { month: "2026-09", count: 1 },
        ],
      },
      empty: false,
    },
  };
  await page.route("**/v1/**", (route) => {
    const body = answers[new URL(route.request().url()).pathname];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body === undefined ? { goals: [], items: [] } : body),
    });
  });
  await page.goto("/#/planning/budget/money-flow?type=quarter&period=2026-Q3");
  const note = page.locator('[data-note="unavailable-flows"]');
  await expect(note).toContainText("Потоки без курсу: 3 · серпень 2026 (2), вересень 2026 (1)");
  const box = (await note.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT"] ?? "test-results/bud08-unavailable-flows-1280.png",
    fullPage: true,
  });
});

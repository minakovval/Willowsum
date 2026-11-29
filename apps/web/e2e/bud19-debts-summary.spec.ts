import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * BUD-19@PoC S-143, the summary of «Борги» at 1280 px with long names: «Загальний борг» and «Платежі на місяць» in the
 * reporting currency, the hint «Курс недоступний · N» for a debt in a currency without a rate. The screenshot goes to
 * `WS_SHOT` (the PR attaches it); the page must not scroll sideways.
 */
const LONG = "Довгострокова позика на обладнання для майстерні з дуже довгою назвою";
const WORD = "Надзвичайнодовганазвабезжодногопробілудляперевіркиперенесення";

test("BUD-19@PoC EC4: the summary of «Борги» shows the sums in the reporting currency and «Курс недоступний» for a debt without a rate; long names do not scroll the page", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const since = "2026-01-01";
    await world.account({
      kind: "loan",
      name: LONG,
      balance: eur("123456.78"),
      balanceDate: since,
      annualRate: "6",
      monthlyPayment: "2500.00",
    });
    await world.account({
      kind: "loan",
      name: WORD,
      balance: { amount: "800.00", currency: "CHF" },
      balanceDate: since,
      annualRate: "5",
      monthlyPayment: "100.00",
    });
    const p = world.page;
    await p.goto("/#/planning/debts");
    await p.reload();
    const summary = p.getByRole("region", { name: "Підсумок боргів" });
    await expect(summary).toBeVisible();
    await expect(summary.getByText("Загальний борг")).toBeVisible();
    await expect(summary.getByText("Платежі на місяць")).toBeVisible();
    await expect(summary).toContainText("123 456,78 €");
    await expect(summary).toContainText("Курс недоступний · 1");
    await p.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud19-debts-1280.png" });
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});

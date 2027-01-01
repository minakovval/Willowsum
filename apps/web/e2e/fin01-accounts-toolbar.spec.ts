import type { Page } from "@playwright/test";
import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * FIN-01@poc FR 23 and FIN-12@poc AC18 in a real browser at 1280 × 880 px: the list toolbar of «Рахунки» with
 * «Фільтри · 1», the chip «Валюта: UAH ×» and «Параметри» on one row, long names, no horizontal scroll. Synthetic data.
 */
test.use({ viewport: { width: 1280, height: 880 } });

const eur = (amount: string) => ({ amount, currency: "EUR" });
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const LONG = "Накопичувальний рахунок для відпустки всією родиною з дуже довгою назвою у банку";

const row = (n: number, name: string, currency: string, equivalent: string, source: string) => ({
  id: `b0000000-0000-4000-8000-00000000000${n}`,
  name,
  kind: "savings",
  group: "cash",
  institution: null,
  number: { last4: `510${n}`, masked: `··510${n}` },
  status: "active",
  closedOn: null,
  source,
  updatedOn: "2026-11-01",
  favourite: false,
  inProfileCurrency: { total: eur(equivalent), approximate: false, unavailableCount: 0 },
  currencies: [
    {
      currency,
      amount: { amount: equivalent, currency },
      equivalent: eur(equivalent),
      rateDate: null,
      approximate: false,
      restricted: false,
    },
  ],
  creditCard: null,
  loan: null,
});

async function answer(page: Page) {
  await page.route("**/v1/accounts?**", (route) =>
    route.fulfill(
      json({
        items: [
          row(1, "Євро", "EUR", "500.00", "manual"),
          row(2, LONG, "UAH", "900.00", "import"),
          row(3, "Мала гривня", "UAH", "100.00", "manual"),
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route("**/v1/space", (route) =>
    route.fulfill(json({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" })),
  );
}

test("FIN-12@poc AC18: «Валюта: UAH» and sort by «Баланс» in a real browser; the toolbar stays on one row at 1280 px", async ({
  page,
}) => {
  await answer(page);
  await page.goto("/#/money/accounts");
  await page.getByRole("button", { name: /^Фільтри/ }).click();
  await page.getByRole("button", { name: /^Валюта:/ }).click();
  await page.getByRole("option", { name: "UAH" }).click();
  await page.getByRole("button", { name: "Застосувати" }).click();
  await expect(page.getByRole("button", { name: "Фільтри · 1" })).toBeVisible();
  await page
    .getByRole("columnheader", { name: /Баланс/ })
    .getByRole("button")
    .click();
  await expect(page.getByRole("columnheader", { name: /Баланс/ })).toHaveAttribute("aria-sort", "ascending");
  const m = await page.evaluate(() => {
    const r = (el: Element) => el.getBoundingClientRect();
    // CMP-32@poc AC4: the chips of the active filter stand in a row of their own under the toolbar (ListPanelTemplate).
    const bar = document.querySelector(".accounts-toolbar [role=toolbar]")!;
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      oneRow: r(bar).height < 64,
    };
  });
  const shot = process.env["WS_SHOT_DIR"];
  await page.screenshot({
    path: shot ? `${shot}/fin01-accounts-toolbar-1280.png` : test.info().outputPath("accounts-toolbar.png"),
    fullPage: true,
  });
  expect(m.overflow).toBe(0);
  expect(m.oneRow).toBe(true);
});

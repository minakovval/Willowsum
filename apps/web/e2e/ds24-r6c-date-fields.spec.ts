import { expect, test } from "./fixtures.ts";

/**
 * DS-24@PoC v2 FR 1 (ui-base R6, part 2) in a real browser at 1280 px: the form «Додати вручну» of the recurring
 * payments uses the DateField of the design system (a button with the calendar, the date in the locale's format, the
 * chosen day) in place of the browser's `<input type="date">`; the page does not scroll sideways. Synthetic data,
 * answered in the browser; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

test("DS-24@PoC v2 FR 1: the anchor and end dates of «Додати вручну» are date fields with a calendar; the chosen day is shown", async ({
  page,
}) => {
  const answers: Record<string, unknown> = {
    "/v1/categories": { groups: [] },
    "/v1/accounts": { items: [], nextCursor: null },
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
  };
  await page.route("**/v1/**", (route) =>
    route.fulfill(json(answers[new URL(route.request().url()).pathname] ?? {})),
  );
  await page.goto("/#/planning/recurring/new");
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  const anchor = page.getByRole("button", { name: /^Дата прив’язки/ });
  await expect(anchor).toContainText("сьогодні");
  await page.getByRole("button", { name: /^Дата завершення/ }).click();
  const calendar = page.getByRole("dialog", { name: "Оберіть дату" });
  await expect(calendar).toBeVisible();
  await calendar
    .getByRole("gridcell", { name: /\b15\b/ })
    .first()
    .click();
  await expect(page.getByRole("button", { name: /^Дата завершення/ })).not.toContainText("Без дати");
  await page.getByRole("button", { name: /^Дата прив’язки/ }).click();
  await expect(page.getByRole("dialog", { name: "Оберіть дату" })).toBeVisible();
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/ds24-r6c-date-fields-1280.png" });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
});

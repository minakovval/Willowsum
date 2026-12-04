import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * BUD-07 FR22 in a real browser at 1280 px: the form «Додати вручну» shows the loan hint when the space has a loan
 * with a monthly payment, and nothing without it. Synthetic data; the screenshot (the hint wrapping) goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const loan = {
  id: "a2000000-0000-4000-8000-000000000001",
  name: "Іпотека",
  kind: "loan",
  status: "active",
  group: "credit",
  number: { last4: "7700", masked: "··7700" },
  currencies: [{ currency: "EUR" }],
  closedOn: null,
  creditCard: null,
  inProfileCurrency: { approximate: false, total: null, unavailableCount: 0 },
  institution: null,
  loan: {
    annualRate: "4.5",
    debt: { amount: "90000.00", currency: "EUR" },
    monthlyPayment: { amount: "650.00", currency: "EUR" },
    rateVariable: false,
    termsMissing: false,
  },
  source: "manual",
  updatedOn: "2026-11-01T10:00:00Z",
};

async function open(page: Page, accounts: unknown[]) {
  const answers: Record<string, unknown> = {
    "/v1/categories": { groups: [] },
    "/v1/accounts": { items: accounts, nextCursor: null },
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
  };
  await page.route("**/v1/**", (route) => {
    const body = answers[new URL(route.request().url()).pathname];
    return route.fulfill(json(body ?? {}));
  });
  await page.goto("/#/planning/recurring/new");
}

test("BUD-07 FR22: with a loan that has a monthly payment the hint is shown and fits 1280 px", async ({
  page,
}) => {
  await open(page, [loan]);
  const hint = page.getByRole("note");
  await expect(hint).toBeVisible();
  await expect(hint).toContainText("Щомісячний платіж кредиту вже враховано автоматично");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud07-loan-hint-1280.png" });
});

test("BUD-07 FR22: without a loan there is no hint", async ({ page }) => {
  await open(page, []);
  await expect(page.getByRole("button", { name: "Зберегти" })).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("BUD-07 FR22: a loan without a monthly payment and a closed loan show no hint", async ({ page }) => {
  const noPayment = {
    ...loan,
    id: "a2000000-0000-4000-8000-000000000002",
    loan: { ...loan.loan, monthlyPayment: null },
  };
  const closed = { ...loan, id: "a2000000-0000-4000-8000-000000000003", status: "closed" };
  await open(page, [noPayment, closed]);
  await expect(page.getByRole("button", { name: "Зберегти" })).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);
});

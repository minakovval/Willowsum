import { expect, test } from "./fixtures.ts";

/**
 * BUD-07@poc AC8 (board PocPlanRecurringCancel) in a real browser at 1280 px: «Позначити скасованим» on a payment
 * «Можливо, скасований» with a long name opens a modal dialog that fits the window. Synthetic data, answered in the
 * browser; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const eur = (amount: string) => ({ amount, currency: "EUR" });
const ID = "a1000000-0000-4000-8000-000000000001";
const NAME = "Річна підписка на дуже довго названий стрімінговий сервіс для всієї родини Синтетичних";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const charge = {
  dueOn: "2026-11-10",
  expectedAmount: eur("35.00"),
  status: "overdue",
  transactionId: null,
  paidOn: null,
  amount: null,
  overdueDays: 6,
  markedOn: null,
  approximate: false,
  amountChange: null,
};

test("BUD-07@poc AC8: the dialog «Позначити скасованим» is a modal that fits 1280 px with a long payment name", async ({
  page,
}) => {
  const answers: Record<string, unknown> = {
    "/v1/recurring/payments": {
      items: [
        {
          id: ID,
          name: NAME,
          type: "expense",
          frequency: "month",
          expectedAmount: eur("35.00"),
          anchorDate: "2026-08-10",
          nextDate: "2026-12-10",
          endDate: null,
          categoryId: null,
          accountId: null,
          merchantId: null,
          source: "manual",
          subscription: true,
          variable: false,
          createdOn: "2026-08-01",
          version: 1,
        },
      ],
    },
    "/v1/recurring/proposals": { items: [], more: false, noCounterparty: false },
    "/v1/recurring/statuses": {
      items: [
        {
          paymentId: ID,
          state: "possibly-cancelled",
          expectedAmount: eur("35.00"),
          amountChange: null,
          missesInRow: 2,
          approximate: false,
          lastCharge: charge,
          nextCharge: null,
        },
      ],
    },
    [`/v1/recurring/payments/${ID}/charges`]: { paymentId: ID, items: [charge] },
    "/v1/categories": { groups: [] },
    "/v1/accounts": { items: [], nextCursor: null },
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
  };
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = answers[path];
    return body === undefined ? route.fulfill(json({})) : route.fulfill(json(body));
  });
  await page.goto("/#/planning/recurring");
  await page.getByRole("button", { name: "Ще дії" }).first().click();
  await page.getByRole("menuitem", { name: "Позначити скасованим" }).click();
  const dialog = page.getByRole("dialog", { name: `Позначити «${NAME}» скасованим?` });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Не позначати" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Позначити скасованим" })).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud07-cancel-dialog-1280.png" });
});

import { expect, test } from "./fixtures.ts";

/**
 * BUD-07@poc «Регулярні платежі» in a real browser at 1280 px: the «…» menu of the last row of the list is not cut by
 * the card (CMP-61@PoC AC5: the opened menu is fully visible) — its last item is inside the window and nothing covers
 * it. Synthetic long names and 7-digit amounts, answered in the browser; the screenshot goes to `WS_SHOT_DIR`.
 */
// Tall enough that the window has room under the last row: the menu opens down, past the end of the card.
test.use({ viewport: { width: 1280, height: 1400 } });

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const LONG = "Річна підписка на дуже довго названий стрімінговий сервіс для всієї родини Синтетичних";
const payment = (id: string, name: string) => ({
  id,
  name,
  type: "expense",
  frequency: "month",
  expectedAmount: { amount: "1234567.89", currency: "EUR" },
  anchorDate: "2026-11-25",
  nextDate: "2027-01-25",
  endDate: null,
  categoryId: null,
  accountId: null,
  merchantId: null,
  source: "manual",
  subscription: true,
  variable: false,
  createdOn: "2026-10-01",
  version: 1,
});
const overdue = {
  dueOn: "2026-12-25",
  expectedAmount: { amount: "1234567.89", currency: "EUR" },
  status: "overdue",
  overdueDays: 6,
  transactionId: null,
  paidOn: null,
  amount: null,
  markedOn: null,
  approximate: false,
  amountChange: null,
};

test("BUD-07@poc CMP-61 AC5: the row menu of the last recurring payment is fully visible and clickable", async ({
  page,
}) => {
  const payments = [payment("p1", "Синтетична оренда"), payment("p2", LONG)];
  const answers: Record<string, unknown> = {
    "/v1/recurring/payments": { items: payments },
    "/v1/recurring/proposals": { items: [], more: false, noCounterparty: false },
    "/v1/recurring/statuses": {
      items: payments.map((p) => ({
        paymentId: p.id,
        state: "possibly-cancelled",
        expectedAmount: p.expectedAmount,
        amountChange: null,
        missesInRow: 2,
        approximate: false,
        lastCharge: overdue,
        nextCharge: null,
      })),
    },
    "/v1/recurring/payments/p1/charges": { paymentId: "p1", items: [overdue] },
    "/v1/recurring/payments/p2/charges": { paymentId: "p2", items: [overdue] },
    "/v1/categories": { groups: [] },
    "/v1/accounts": { items: [], nextCursor: null },
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
  };
  await page.clock.setFixedTime(new Date("2026-12-31T10:00:00Z"));
  await page.route("**/v1/**", (route) =>
    route.fulfill(json(answers[new URL(route.request().url()).pathname] ?? {})),
  );
  await page.goto("/#/planning/recurring");
  const rows = page.locator(".rec-table tbody tr").filter({ has: page.locator(".rec-actions button") });
  await expect(rows).toHaveCount(2);
  const button = rows.last().getByRole("button", { name: "Ще дії" });
  await button.scrollIntoViewIfNeeded();
  await button.click();
  const items = page.getByRole("menu").getByRole("menuitem");
  await expect(items).toHaveCount(3);
  await expect(items.first()).toBeFocused();
  const uncovered = () =>
    items.last().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const inside = r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
      return inside && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
  expect(await uncovered()).toBe(true);
  // The menu stands against its button, not somewhere else in the window.
  const gap = async () => {
    const b = (await button.boundingBox())!;
    const m = (await page.getByRole("menu").boundingBox())!;
    return {
      end: Math.abs(m.x + m.width - (b.x + b.width)),
      near: Math.min(Math.abs(m.y - (b.y + b.height)), Math.abs(b.y - (m.y + m.height))),
    };
  };
  expect((await gap()).end).toBeLessThanOrEqual(1);
  expect((await gap()).near).toBeLessThanOrEqual(8);
  await page.screenshot({
    path: `${process.env["WS_SHOT_DIR"] ?? "test-results"}/recurring-row-menu-1280.png`,
  });
  // The menu follows its button when the page scrolls, and Esc gives the focus back.
  await page.mouse.wheel(0, -80);
  await expect.poll(async () => (await gap()).near).toBeLessThanOrEqual(8);
  expect(await uncovered()).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(button).toBeFocused();
});

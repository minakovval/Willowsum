import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * FIN-03@main-flows FR 5 (G19 part 1) in a real browser at 1280 × 720 px: «До розбору» with the block «Можливі дублі»
 * showing one doubtful pair with «Об’єднати» and «Не дубль». The API is answered in the browser with synthetic data;
 * the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 720 } });

const ACC = "00000000-0000-4000-8000-000000000011";
const eur = (amount: string) => ({ amount, currency: "EUR" });
const none = { items: [], count: 0, more: false, nextCursor: null };

async function answerApi(page: Page) {
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    let body: unknown = {};
    if (url.pathname === "/v1/space")
      body = { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" };
    else if (url.pathname === "/v1/duplicate-proposals")
      body = {
        count: 1,
        more: false,
        items: [
          {
            first: {
              transactionId: "00000000-0000-4000-8000-0000000000a1",
              accountId: ACC,
              amount: eur("-9.99"),
              date: "2025-10-05",
            },
            second: {
              transactionId: "00000000-0000-4000-8000-0000000000b1",
              accountId: ACC,
              amount: eur("-10.99"),
              date: "2025-10-05",
            },
            reason: "amount",
            amountDifference: eur("1.00"),
          },
        ],
      };
    else if (url.pathname === "/v1/accounts")
      body = {
        items: [{ id: ACC, name: "Поточний рахунок родини Синтетичних", number: { last4: "4417" } }],
        nextCursor: null,
      };
    else if (url.pathname === "/v1/categories") body = { groups: [] };
    else if (url.pathname === "/v1/transaction-review")
      body = {
        count: 0,
        unreviewed: {
          approximate: false,
          converted: false,
          currency: "EUR",
          nearestRateCount: 0,
          noRateCount: 0,
          partial: false,
          rateSources: [],
          total: null,
        },
      };
    else if (url.pathname === "/v1/transaction-review/ungrouped/transactions") body = none;
    else if (url.pathname === "/v1/transaction-review/merchant-groups")
      body = {
        count: 0,
        items: [],
        page: 1,
        pageSize: 100,
        transactionCount: 0,
        truncated: false,
        ungrouped: { count: 0, totals: [] },
      };
    else if (url.pathname === "/v1/transfer-proposals") body = none;
    else if (url.pathname === "/v1/import/batches") body = { items: [], nextCursor: null };
    else if (url.pathname === "/v1/transactions") body = { items: [], count: 0 };
    else if (url.pathname === "/v1/session")
      body = {
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        idleExpiresAt: new Date(Date.now() + 1_800_000).toISOString(),
      };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
}

test("FIN-03@main-flows FR 5: «До розбору» shows «Можливі дублі» with one pair, «Об’єднати» and «Не дубль» — at 1280 px", async ({
  page,
}) => {
  await answerApi(page);
  await page.goto("/#/money/transactions/review");
  const card = page.getByRole("article", { name: "Можливий дубль" });
  await expect(page.getByRole("heading", { name: "Можливі дублі · 1" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Об’єднати" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Не дубль" })).toBeVisible();
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/fin03-g19-doubtful-1280.png" });
});

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * BUD-11@PoC AC4 in a real browser at 1280 × 720 px: a manual expense with a long account name and a long category
 * saved through «Нова транзакція» while one of the same date, amount and category exists — the save goes through and
 * the dialog then says «Схожа витрата вже є» with «Відкрити транзакцію» and «Готово». Synthetic data, answered in the
 * browser; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 720 } });

const TODAY = "2026-11-02";
const money = (amount: string, currency = "EUR") => ({ amount, currency });
const account = (id: string, name: string, currency: string) => ({
  id,
  kind: "current",
  group: "cash",
  name,
  institution: null,
  number: { last4: "4417", masked: "••4417" },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: TODAY,
  inProfileCurrency: { total: money("1000.00"), approximate: false, unavailableCount: 0 },
  currencies: [
    {
      currency,
      amount: money("1000.00", currency),
      equivalent: money("1000.00"),
      rateDate: null,
      approximate: false,
      restricted: false,
    },
  ],
  creditCard: null,
  loan: null,
});
const sum = () => ({
  total: money("0.00"),
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
});
const CATEGORY = "00000000-0000-4000-8000-0000000000c4";
const LONG_CATEGORY = "Кафе, ресторани і кав’ярні біля роботи та вихідні сніданки родини Синтетичних";
const TX = "00000000-0000-4000-8000-0000000000ab";

async function answerApi(page: Page, posted: string[]) {
  await page.route("**/v1/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const name = url.pathname.split("/")[2] ?? "";
    let body: unknown = {};
    let status = 200;
    // ARC-03@PoC FR 7: the date fields wait for the space's time zone (synthetic space).
    if (url.pathname === "/v1/space")
      body = { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" };
    else if (url.pathname === "/v1/accounts")
      body = {
        items: [
          account(
            "00000000-0000-4000-8000-000000000011",
            "Гаманець готівкою для щоденних витрат родини Синтетичних",
            "EUR",
          ),
        ],
        nextCursor: null,
      };
    else if (url.pathname === "/v1/transactions/similar") body = { similar: true };
    else if (url.pathname === "/v1/transactions" && request.method() === "POST") {
      posted.push(request.postData() ?? "");
      status = 201;
      body = {
        id: TX,
        accountId: "00000000-0000-4000-8000-000000000011",
        amount: money("-25.00"),
        type: "expense",
        date: TODAY,
        counterparty: null,
        description: null,
        status: "posted",
        source: "manual",
        hidden: false,
        split: null,
        transfer: null,
        mergedInto: null,
        mergedDuplicates: [],
        note: null,
        tags: [],
        review: null,
        version: 1,
        recordedAt: `${TODAY}T09:14:00Z`,
      };
    } else if (url.pathname === "/v1/transactions")
      body = {
        items: [],
        count: 0,
        summary: { currency: "EUR", income: sum(), expense: sum(), difference: sum() },
      };
    else if (name === "merchants") body = { items: [] };
    else if (name === "categories")
      body = {
        groups: [
          {
            id: "g1",
            systemKey: null,
            kind: "expense",
            name: "Харчування",
            renamed: false,
            tone: null,
            categories: [
              {
                id: CATEGORY,
                groupId: "g1",
                systemKey: null,
                kind: "expense",
                name: LONG_CATEGORY,
                renamed: false,
                icon: "shopping-cart",
                color: null,
                iconTone: "white",
                essential: null,
                hidden: false,
                deletable: true,
              },
            ],
          },
        ],
      };
    else if (url.pathname === "/v1/session")
      body = {
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        idleExpiresAt: new Date(Date.now() + 1_800_000).toISOString(),
      };
    return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
}

test("BUD-11@PoC AC4: another 25 € in the same category today is saved, then «Схожа витрата вже є» — at 1280 × 720 with long names", async ({
  page,
}) => {
  const posted: string[] = [];
  await answerApi(page, posted);
  await page.goto("/#/money/transactions/new");
  const dialog = page.getByRole("dialog", { name: "Нова транзакція" });
  await expect(dialog.getByRole("button", { name: /^Рахунок/ })).toContainText("Гаманець");
  await dialog.getByRole("textbox", { name: /Сума/ }).fill("25,00");
  await dialog.getByRole("button", { name: "Далі" }).click();
  await dialog.getByRole("button", { name: /^Категорія/ }).click();
  await dialog.getByRole("option", { name: LONG_CATEGORY }).click();
  await dialog.getByRole("button", { name: "Додати транзакцію" }).click();
  const hint = page.getByRole("dialog", { name: "Схожа витрата вже є" });
  await expect(hint.getByText("Транзакцію додано. Перевірте, чи це не повтор.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Готово", exact: true })).toBeVisible();
  expect(posted).toHaveLength(1);
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud11-similar-1280.png" });
  await page.getByRole("button", { name: "Готово", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

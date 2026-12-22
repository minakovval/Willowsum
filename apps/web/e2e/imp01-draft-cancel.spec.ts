import { expect, test } from "./fixtures.ts";
import type { Route } from "@playwright/test";
import { v2Url } from "./a11y-v2.ts";

/**
 * «Скасувати імпорт» on the draft banner in a real browser at 1280 px, design v2 (IMP-01@main-flows FR 7,
 * IMP-08@main-flows AC23). Synthetic data, answered in the browser; the screenshots go to `WS_SHOT` (a folder) or
 * `test-results/`.
 */
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const zero = { amount: "0.00", currency: "EUR" };
const total = {
  total: zero,
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
};
const batch = {
  id: BATCH,
  name: null,
  state: "parsed",
  version: 3,
  createdAt: "2026-11-02T09:00:00Z",
  lastActionAt: "2026-11-02T09:14:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 3, rejected: 0 },
};

const shot = (name: string) => `${process.env["WS_SHOT"] ?? "test-results"}/draft-cancel-${name}-1280.png`;

test("IMP-08@main-flows AC23: the draft is cancelled from the banner by the keyboard, and the entry is active", async ({
  page,
}) => {
  let deleted = 0;
  const answers: Record<string, unknown> = {
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
    "/v1/transactions": {
      items: [],
      page: 1,
      pageSize: 25,
      count: 0,
      from: 0,
      to: 0,
      summary: { currency: "EUR", income: total, expense: total, difference: total },
    },
    "/v1/accounts": { items: [], nextCursor: null },
    "/v1/categories": { groups: [] },
    "/v1/transaction-review": { count: 0 },
    "/v1/transfer-proposals": { items: [], count: 0, more: false },
    "/v1/duplicate-proposals": { items: [], count: 0, more: false },
    "/v1/merchants": { items: [] },
    "/v1/import/batches": { items: [], nextCursor: null },
    [`/v1/import/batches/${BATCH}`]: {
      ...batch,
      fileList: [
        { id: "f1", position: 1, fileName: "synthetic-finances-2023-2025.xlsx", status: "accepted" },
      ],
    },
  };
  await page.route("**/v1/**", (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "DELETE") {
      deleted += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ deleted: true }),
      });
    }
    const body =
      path === "/v1/import/draft"
        ? {
            draft: deleted
              ? null
              : { batch, deleteAt: "2027-01-14T10:00:00Z", warnsOfDeletion: false, step: "categories" },
          }
        : answers[path];
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body ?? {}) });
  });

  await page.goto(v2Url("/money/transactions"));
  const banner = page.getByRole("status").filter({ hasText: "Незавершений імпорт" });
  await expect(banner).toContainText("synthetic-finances-2023-2025.xlsx і ще 2 файли");
  await page.screenshot({ path: shot("banner") });

  const cancel = banner.getByRole("button", { name: "Скасувати імпорт" });
  await cancel.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog", { name: "Скасувати незавершений імпорт?" });
  await expect(dialog.getByRole("button", { name: "Лишити чернетку" })).toBeFocused();
  await page.screenshot({ path: shot("dialog") });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(cancel).toBeFocused();
  expect(deleted).toBe(0);

  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Скасувати імпорт" }).click();
  const entry = page.getByRole("link", { name: "Додати дані з файлів" });
  await expect(entry).toBeFocused();
  await expect(banner).toBeHidden();
  expect(deleted).toBe(1);
  await page.screenshot({ path: shot("after") });
});

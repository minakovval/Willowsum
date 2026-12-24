import { expect, test } from "./fixtures.ts";
import type { Page, Route } from "@playwright/test";

/**
 * G13 (release-main-flows) in a real browser at 1280 px: the entry «Додати дані з файлів» on an empty «Транзакції», the
 * draft banner «Продовжити імпорт», and the step «Файли» with long names (IMP-08@main-flows AC1, AC21, AC23, AC24;
 * IMP-01@main-flows FR 9; UX-09@main-flows AC1). Synthetic data, answered in the browser; the screenshots go to `WS_SHOT`
 * (a folder) or `test-results/`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const F3 = "00000000-0000-4000-8000-0000000000f3";
const LONG =
  "export-synthetic-statement-with-a-very-long-file-name-for-the-family-of-synthetic-persons-2023-2026.xlsx";
const WORD = "ЗвітПоВсімРахункамСинтетичноїРодиниЗаТриРокиБезЖодногоПропускуІБезПробілівУНазвіФайлу.csv";

const total = {
  total: { amount: "0.00", currency: "EUR" },
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
};
const emptyList = {
  items: [],
  page: 1,
  pageSize: 25,
  count: 0,
  from: 0,
  to: 0,
  summary: { currency: "EUR", income: total, expense: total, difference: total },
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
const fileOf = (id: string, fileName: string, position: number) => ({
  id,
  position,
  fileName,
  status: "accepted",
  format: "csv",
  sizeBytes: 214_000,
  rejectionCode: null,
  createdAt: "2026-11-02T10:00:00Z",
  rejection: null,
});
const parsedOf = (fileId: string, position: number, over: Record<string, unknown>) => ({
  fileId,
  position,
  state: "parsed",
  refusal: null,
  recipe: null,
  accountId: null,
  engineVersion: "1",
  rowCount: 186,
  checks: null,
  history: null,
  previousFileId: null,
  ...over,
});
const ACCOUNT = "00000000-0000-4000-8000-000000000001";

async function answer(page: Page, draft: unknown) {
  const answers: Record<string, unknown> = {
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
    "/v1/transactions": emptyList,
    "/v1/accounts": { items: [], nextCursor: null },
    "/v1/categories": { groups: [] },
    "/v1/transaction-review": { count: 0 },
    "/v1/transfer-proposals": { items: [], count: 0, more: false },
    // IMP-04@main-flows AC12: the list reads the open «Можливий дубль» pairs for its mark.
    "/v1/duplicate-proposals": { items: [], count: 0, more: false },
    "/v1/merchants": { items: [] },
    "/v1/import/draft": { draft },
    "/v1/import/draft/open": { draft, matched: [] },
    [`/v1/import/batches/${BATCH}`]: {
      ...batch,
      fileList: [fileOf(F1, LONG, 1), fileOf(F2, WORD, 2), fileOf(F3, "later.csv", 3)],
    },
    [`/v1/import/batches/${BATCH}/parse`]: {
      batch,
      progress: { pending: 1, parsed: 2, failed: 0 },
      files: [
        parsedOf(F1, 1, {
          rowCount: 3412,
          accountId: ACCOUNT,
          historyFile: { looksLikeHistory: true, columns: [], asStatement: false },
          card: {
            kind: "table",
            encoding: null,
            delimiter: null,
            period: { from: "2023-01-03", to: "2025-12-30" },
            rows: { parsed: 3400, inTable: 3412 },
            sheets: [
              { sheet: "2024", reason: "continuation" },
              { sheet: "Зведення", reason: "no-transactions" },
            ],
            categoryQuestion: null,
          },
        }),
        parsedOf(F2, 2, {
          accountId: ACCOUNT,
          detected: { bank: "ПриватБанк", currency: "UAH", mask: "…4417", accountMatch: "picked" },
          card: {
            kind: "statement",
            encoding: "windows-1251",
            delimiter: ";",
            period: { from: "2026-10-01", to: "2026-10-31" },
            rows: { parsed: 62, inTable: 64 },
            sheets: [],
            categoryQuestion: { default: "bank", choice: "bank" },
          },
        }),
        parsedOf(F3, 3, { state: "pending", rowCount: null }),
      ],
    },
    [`/v1/import/batches/${BATCH}/readiness`]: { ready: false, refusals: [], codes: [], files: [] },
  };
  await page.route("**/v1/**", (route: Route) => {
    const body = answers[new URL(route.request().url()).pathname];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body === undefined ? {} : body),
    });
  });
}

const shot = (name: string) => `${process.env["WS_SHOT"] ?? "test-results"}/g13-${name}-1280.png`;
const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("IMP-08@main-flows AC21: an empty «Транзакції» has the one main action «Додати дані з файлів» that opens the step «Файли»", async ({
  page,
}) => {
  await answer(page, null);
  await page.goto("/#/money/transactions");
  const empty = page.getByRole("region", { name: "Транзакцій ще немає" });
  await expect(empty).toBeVisible();
  await expect(empty.getByRole("button", { name: "Додати вручну" })).toBeVisible();
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("entry"), fullPage: true });
  await empty.getByRole("link", { name: "Додати дані з файлів" }).click();
  await expect(page.getByRole("heading", { name: "Імпорт даних" })).toBeVisible();
  await expect(page.getByText("Перетягніть файли виписок сюди або оберіть їх")).toBeVisible();
});

test("IMP-08@main-flows AC24: the step «Файли» with long names wraps, counts the files by state and keeps «Далі» waiting while a file parses", async ({
  page,
}) => {
  await answer(page, null);
  await page.goto(`/#/import/${BATCH}`);
  // Scoped to the file list:
  await expect(
    page.getByRole("region", { name: "Файли імпорту" }).getByText(LONG, { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByText(
        "Готових: 2 · потребує відповіді: 0 · розбирається: 1 — «Далі» стане доступним, коли розберемо всі файли",
      )
      .or(page.getByText(/розбирається: 1/)),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Далі: / })).toHaveAttribute("aria-disabled", "true");
  expect(await noSideways(page)).toBe(0);
  // BUD-21@main-flows AC1: the table is typed on its card, nothing is asked in a dialog.
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Кодування: windows-1251, роздільник «;»")).toBeVisible();
  await page.screenshot({ path: shot("files"), fullPage: true });
});

test("UX-09@main-flows AC1: the banner «Продовжити імпорт» is reached by the keyboard and opens the draft", async ({
  page,
}) => {
  const draft = {
    batch,
    deleteAt: "2027-01-14T10:00:00Z",
    warnsOfDeletion: true,
  };
  await answer(page, draft);
  await page.goto("/#/money/transactions");
  const banner = page.getByRole("status").filter({ hasText: "Незавершений імпорт" });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Чернетку буде видалено");
  await expect(banner).toContainText(`${LONG} і ще 2 файли`);
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("draft"), fullPage: true });
  // CMP-01: the entry that is inactive while the draft exists is still reached by Tab, so its hint can be read.
  const entry = page.getByRole("button", { name: "Додати дані з файлів" });
  await expect(entry).toHaveAttribute("aria-disabled", "true");
  await entry.focus();
  await expect(entry).toBeFocused();
  const action = banner.getByRole("button", { name: "Продовжити імпорт" });
  await action.focus();
  await expect(action).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`#/import/${BATCH}`));
});

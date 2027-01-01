import type { Page } from "@playwright/test";
import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * BUD-21@poc FR 27, FR 28, FR 31 (AC32–AC35, AC40, AC42; board «S-299 Файл історії · Питання про джерела») in a real
 * browser at 1280 px: the step «Перевірка розпізнавання» asks where the date and the amount come from and what the values
 * of the operation-type column mean; the system's choice is selected, one click on another source reads the file again
 * and the result is shown, «Підтвердити» is enabled without any answer. Long column names (60+ characters and one word
 * without spaces) check that nothing overflows. The API is answered in the browser with a synthetic history file.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const BATCH = "c0000000-0000-4000-8000-000000000011";
const PARSE = "c0000000-0000-4000-8000-000000000012";
const LONG = "Датаіречасоперації з розбивкою за днем місяцем і роком у окремих колонках файлу банку";
const WORD = "Сумаувалютікартки".repeat(5);
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const decision = (value: unknown) => ({
  chosen: { value, label: String(value), score: 0.9, examples: [] },
  alternatives: [],
  evidence: [],
  flags: [],
});
const recognition = (dateChosen: number[], read: number) => ({
  table: { headerRow: 1, dataRows: 1000, evidence: [] },
  encoding: { chosen: { value: "utf-8", score: 1 }, alternatives: [] },
  delimiter: { chosen: { value: ";", score: 1 }, alternatives: [] },
  columns: ["date", "amount", "description"].map((role, i) => ({
    column: i + 1,
    header: ["Дата", "Сума", "Опис"][i],
    role: decision(role),
  })),
  dates: decision({ order: "dmy", format: "DD.MM.YYYY" }),
  numbers: decision({ decimalSeparator: ",", thousandsSeparator: " " }),
  sign: decision("as-printed"),
  examples: [],
  labels: { items: [], more: false },
  transfers: { values: [], more: false },
  accounts: { values: [], more: false },
  summary: {
    rows: 1000,
    read,
    transfers: 0,
    skipped: read < 1000 ? [{ reason: "date-unreadable", count: 1000 - read }] : [],
    tagsSkipped: 0,
  },
  missing: [],
  mapping: null,
  dateSource: {
    variants: [
      {
        columns: [5, 6, 7],
        headers: ["День", "Місяць", "Рік"],
        rows: 1000,
        examples: [{ cells: ["3", "4", "2025"], reads: "2025-04-03" }],
      },
      {
        columns: [8],
        headers: [LONG],
        rows: 700,
        examples: [{ cells: ["04.03.2025 10:15"], reads: "2025-03-04" }],
      },
    ],
    system: [5, 6, 7],
    chosen: dateChosen,
    user: dateChosen[0] !== 5,
    question: true,
  },
  amountColumn: {
    variants: [
      { column: 2, header: "Сума в гривнях", rows: 1000, currency: null },
      { column: 9, header: WORD, rows: 600, currency: "EUR" },
    ],
    system: 2,
    chosen: 2,
    user: false,
    question: true,
  },
  operationTypes: {
    column: 10,
    signed: false,
    values: [
      { value: "Витрата", count: 400, suggested: "expense", kind: "expense" },
      { value: "Дохід", count: 60, suggested: "income", kind: "income" },
      { value: "Переказ", count: 40, suggested: "transfer", kind: "transfer" },
    ],
    more: false,
  },
});
const view = (rec: unknown) => ({
  batch: {
    id: BATCH,
    state: "parsed",
    version: 1,
    createdAt: "2026-11-30T10:00:00Z",
    lastActionAt: "2026-11-30T10:00:00Z",
    deleteAfter: "2026-12-30T10:00:00Z",
    fileName: "istoriya-2025.xlsx",
    format: "xlsx",
    sizeBytes: 1000,
    confirmedAt: null,
  },
  parseId: PARSE,
  parse: { state: "parsed", refusal: null, engineVersion: "1", progress: null, retry: false },
  confirmed: null,
  recognition: rec,
  canConfirm: true,
});

async function answer(page: Page) {
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/v1/import/history-files/${BATCH}`)
      return route.fulfill(json(view(recognition([5, 6, 7], 1000))));
    if (path === `/v1/import/history-files/${BATCH}/reading`)
      return route.fulfill(json(view(recognition([8], 700))));
    if (path === "/v1/categories") return route.fulfill(json({ groups: [] }));
    if (path === "/v1/accounts") return route.fulfill(json({ items: [], nextCursor: null }));
    if (path === "/v1/category-rule-derivations") return route.fulfill(json({ items: [], pending: 0 }));
    if (path === "/v1/space")
      return route.fulfill(
        json({ name: "Дім", dataRegion: "eu", reportingCurrency: "UAH", timeZone: "Europe/Kyiv" }),
      );
    return route.fallback();
  });
}

test("BUD-21@poc AC32, AC33, AC40: the questions fit at 1280 px with long column names; another date source reads the file again, the focus stays, «Підтвердити» needs no answer", async ({
  page,
}) => {
  await answer(page);
  await page.goto(`/#/money/transactions/rules/history/${BATCH}`);
  const dates = page.getByRole("group", { name: "Звідки взято дату рядка" });
  await expect(dates.getByRole("radio", { name: /День, Місяць, Рік/ })).toBeChecked();
  await expect(page.getByRole("button", { name: "Підтвердити і вивести правила" })).toBeEnabled();
  await dates.getByRole("radio", { name: new RegExp(LONG.slice(0, 20)) }).check();
  await expect(page.getByText("Прочитано рядків: 700")).toBeVisible();
  await expect(page.getByText("300 рядків без дати, яку вдалося прочитати")).toBeVisible();
  await expect(dates.getByRole("radio", { name: new RegExp(LONG.slice(0, 20)) })).toBeFocused();
  await dates.scrollIntoViewIfNeeded();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT"] ?? "test-results/bud21-source-questions-1280.png",
    fullPage: true,
  });
});

import type { Page } from "@playwright/test";
import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * BUD-21@poc FR 30 (AC37, AC38, AC46; board «S-299 Файл історії · Невдала») in a real browser at 1280 px: the step
 * «Перевірка розпізнавання» shows the read's real progress, «Невдала» of a read stopped by an internal error with
 * «Прочитати ще раз» and «Видалити файл», and «Невдала» of a derivation in place of «оброблено X з N рядків». A long
 * file name (60+ characters and one word without spaces) checks that nothing overflows. The API is answered in the
 * browser with a synthetic history file.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const BATCH = "c0000000-0000-4000-8000-000000000001";
const PARSE = "c0000000-0000-4000-8000-000000000002";
const RUN = "c0000000-0000-4000-8000-000000000003";
const NAME =
  "Історіятранзакційродинизавесьдві тисячі двадцять п'ятий рік з розбором за категоріями і тегами.xlsx";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const batch = (state: string) => ({
  id: BATCH,
  state,
  version: 1,
  createdAt: "2026-11-30T10:00:00Z",
  lastActionAt: "2026-11-30T10:00:00Z",
  deleteAfter: "2026-12-30T10:00:00Z",
  fileName: NAME,
  format: "xlsx",
  sizeBytes: 1000,
  confirmedAt: null,
});
const decision = (value: unknown) => ({
  chosen: { value, label: String(value), score: 0.9, examples: [] },
  alternatives: [],
  evidence: [],
  flags: [],
});
/** The step as read: five columns, one example row, nothing missing — what the derivation card sits under. */
const RECOGNITION = {
  table: { headerRow: 1, dataRows: 19_999, evidence: [] },
  encoding: { chosen: { value: "utf-8", score: 1 }, alternatives: [] },
  delimiter: { chosen: { value: ";", score: 1 }, alternatives: [] },
  columns: ["date", "amount", "description", "category", "subcategory"].map((role, i) => ({
    column: i + 1,
    header: ["Дата", "Сума", "Опис", "Категорія", "Підкатегорія"][i],
    role: decision(role),
  })),
  dates: decision({ order: "dmy", format: "DD.MM.YYYY" }),
  numbers: decision({ decimalSeparator: ",", thousandsSeparator: " " }),
  sign: decision("as-printed"),
  examples: [],
  labels: { items: [], more: false },
  transfers: { values: [], more: false },
  accounts: { values: [], more: false },
  summary: { rows: 19_999, read: 19_999, transfers: 0, skipped: [], tagsSkipped: 0 },
  missing: [],
  mapping: null,
};
const view = (state: string, parse: Record<string, unknown>) => ({
  batch: batch(state),
  parseId: PARSE,
  parse: { refusal: null, engineVersion: "1", progress: null, retry: false, ...parse },
  confirmed: null,
  recognition: null,
  canConfirm: false,
});

async function answer(page: Page, file: unknown, derivations: unknown = { items: [], pending: 0 }) {
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/v1/import/history-files/${BATCH}`) return route.fulfill(json(file));
    if (path === "/v1/category-rule-derivations") return route.fulfill(json(derivations));
    if (path === "/v1/categories") return route.fulfill(json({ groups: [] }));
    if (path === "/v1/accounts") return route.fulfill(json({ items: [], nextCursor: null }));
    if (path === "/v1/space")
      return route.fulfill(
        json({ name: "Дім", dataRegion: "eu", reportingCurrency: "UAH", timeZone: "Europe/Kyiv" }),
      );
    return route.fallback();
  });
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("BUD-21@poc FR 30: the read's progress, step 2 of 3, fits at 1280 px with a long file name", async ({
  page,
}) => {
  await answer(page, view("processing", { state: "pending", progress: "reading" }));
  await page.goto(`/#/money/transactions/rules/history/${BATCH}`);
  await expect(page.getByText("Читаємо рядки файлу")).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
  expect(await overflow(page)).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT_PROGRESS"] ?? "test-results/bud21-read-progress-1280.png",
  });
});

test("BUD-21@poc AC37: «Невдала» of a read stopped by an internal error, with «Прочитати ще раз» and «Видалити файл», fits at 1280 px", async ({
  page,
}) => {
  await answer(
    page,
    view("failed", {
      state: "failed",
      refusal: { code: "READ_FAILED", message: { uk: "x", en: "x" } },
      retry: true,
    }),
  );
  await page.goto(`/#/money/transactions/rules/history/${BATCH}`);
  const card = page.getByRole("alert").filter({ hasText: "Невдала" });
  await expect(card).toContainText("Читання файлу зупинила внутрішня помилка.");
  await expect(card.getByRole("button", { name: "Прочитати ще раз" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Видалити файл" })).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  expect(await overflow(page)).toBe(0);
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud21-read-failed-1280.png" });
});

test("BUD-21@poc AC38, AC46: «Невдала» of the derivation in place of its progress when the step is opened again, at 1280 px", async ({
  page,
}) => {
  await answer(
    page,
    {
      ...view("parsed", { state: "parsed" }),
      recognition: RECOGNITION,
      confirmed: { at: "2026-11-30T10:01:00Z" },
    },
    {
      items: [
        {
          derivation: {
            id: RUN,
            batchId: BATCH,
            status: "failed",
            background: true,
            count: 19_999,
            processed: 7_000,
            createdAt: "2026-11-30T10:01:00Z",
            endedAt: "2026-11-30T10:09:00Z",
          },
          pending: 0,
        },
      ],
      pending: 0,
    },
  );
  await page.goto(`/#/money/transactions/rules/history/${BATCH}`);
  const card = page.getByRole("alert").filter({ hasText: "Невдала" });
  await expect(card).toContainText("Не вдалося вивести правила.");
  await expect(card.getByRole("button", { name: "Спробувати ще раз" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Видалити файл" })).toBeVisible();
  await expect(page.getByText(/оброблено/)).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  expect(await overflow(page)).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT_DERIVE"] ?? "test-results/bud21-derive-failed-1280.png",
  });
});

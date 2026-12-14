import { expect, test } from "./fixtures.ts";
import type { Page, Route } from "@playwright/test";

/**
 * IMP-05@main-flows FR 2, FR 4 in a real browser at 1280 px: the marks of the parse are facts on the file card of
 * «Файли», and a gap in the history is a question of «Перевірка» with «Записати так» / «Додати пропущений файл».
 * Synthetic data, answered in the browser; the screenshots go to `WS_SHOT` (a folder) or `test-results/`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const LONG =
  "export-synthetic-statement-with-a-very-long-file-name-for-the-family-of-synthetic-persons-2023-2026.xlsx";
const FILE = `/v1/import/batches/${BATCH}/files/${F1}`;
const flag = (code: string) => ({ code, severity: "review" });

const total = {
  total: { amount: "0.00", currency: "EUR" },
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
  version: 1,
  createdAt: "2026-11-02T09:00:00Z",
  lastActionAt: "2026-11-02T09:14:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
};

async function answer(page: Page, flags: unknown[]) {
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
    "/v1/accounts": {
      items: [
        {
          id: ACCOUNT,
          kind: "current",
          group: "cash",
          name: "Поточний",
          institution: null,
          number: { last4: "4417", masked: "••4417" },
          status: "active",
          closedOn: null,
          source: "manual",
          updatedOn: "2026-11-02",
          favourite: false,
          inProfileCurrency: null,
          currencies: [],
          creditCard: null,
          loan: null,
        },
      ],
      nextCursor: null,
    },
    "/v1/categories": { groups: [] },
    "/v1/transaction-review": { count: 0 },
    "/v1/transfer-proposals": { items: [], count: 0, more: false },
    "/v1/merchants": { items: [] },
    "/v1/import/draft": { draft: null },
    [`/v1/import/batches/${BATCH}`]: {
      ...batch,
      fileList: [
        {
          id: F1,
          position: 1,
          fileName: LONG,
          status: "accepted",
          format: "xlsx",
          sizeBytes: 214_000,
          rejectionCode: null,
          createdAt: "2026-11-02T10:00:00Z",
          rejection: null,
        },
      ],
    },
    [`/v1/import/batches/${BATCH}/parse`]: {
      batch,
      progress: { pending: 0, parsed: 1, failed: 0 },
      files: [
        {
          fileId: F1,
          position: 1,
          state: "parsed",
          refusal: null,
          recipe: null,
          accountId: ACCOUNT,
          engineVersion: "1",
          rowCount: 100,
          checks: { currency: "EUR", flags },
          detected: { bank: "ПриватБанк", currency: "EUR", mask: "…4417", accountMatch: "picked" },
          history: null,
          previousFileId: null,
        },
      ],
    },
    [`/v1/import/batches/${BATCH}/readiness`]: {
      ready: true,
      refusals: [],
      codes: [],
      files: [
        {
          fileId: F1,
          balance: null,
          history: { status: "gap", range: { from: "2026-09-01", to: "2026-09-30" } },
          system: {},
          openFlags: [],
        },
      ],
    },
    [`/v1/import/batches/${BATCH}/decisions`]: { decisions: [], nextCursor: null },
    [`${FILE}/review`]: {
      counts: {
        rows: 100,
        states: { ok: 100, "needs-review": 0, "needs-clarification": 0, error: 0, excluded: 0 },
        changed: 0,
        signUnconfirmed: 0,
      },
      signGroup: { rows: 0, action: null },
      analysis: {
        table: { headerRow: 1, dataRows: 100, evidence: [] },
        columns: [],
        dates: null,
        numbers: null,
        sign: null,
        currency: { mode: "file", code: "EUR", evidence: [] },
      },
      encoding: null,
      delimiter: null,
    },
    [`${FILE}/review/rows`]: { items: [], nextCursor: null },
    [`${FILE}/rows`]: { items: [], nextCursor: null },
    [`${FILE}/duplicates`]: { items: [], nextCursor: null, accountId: ACCOUNT, afterEarlierFile: false },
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

const shot = (name: string) => `${process.env["WS_SHOT"] ?? "test-results"}/g16-${name}-1280.png`;
const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("IMP-05@main-flows FR 4: «клітинки з формулами», «приховані аркуші» and «залишок не перевірявся» are facts on the card of «Файли»", async ({
  page,
}) => {
  await answer(page, [flag("formula-cells"), flag("hidden-sheets"), flag("balance-not-checked")]);
  await page.goto(`/#/import/${BATCH}`);
  const card = page
    .getByRole("region", { name: "Файли імпорту" })
    .getByRole("listitem")
    .filter({ hasText: LONG });
  await expect(card.getByText("Клітинки з формулами.")).toBeVisible();
  await expect(card.getByText("Приховані аркуші.")).toBeVisible();
  await expect(card.getByText("Залишок не перевірявся.")).toBeVisible();
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("files-facts"), fullPage: true });
});

test("IMP-05@main-flows FR 2: the gap in the history on «Перевірка» offers «Записати так» and «Додати пропущений файл»", async ({
  page,
}) => {
  await answer(page, [flag("formula-cells"), flag("hidden-sheets"), flag("balance-not-checked")]);
  await page.goto(`/#/import/${BATCH}/review`);
  const group = page.getByRole("radiogroup", { name: "Розрив в історії." });
  await expect(group).toBeVisible();
  await expect(group.getByRole("radio", { name: /Записати так/ })).toHaveAttribute("aria-checked", "true");
  await expect(group.getByRole("radio", { name: /Додати пропущений файл/ })).toBeVisible();
  await expect(page.getByText("Клітинки з формулами.")).toHaveCount(0);
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("review-history"), fullPage: true });
});

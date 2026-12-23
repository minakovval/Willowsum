import { expect, test } from "./fixtures.ts";

/**
 * CMP-19@poc AC3, AC4 in a real browser at 1280 px: the banner of the rule editor «Формат змінився.» is the Banner
 * component (polite status, «!» marker, heading and wrapped text, no coloured edge). Synthetic data, answered in the
 * browser; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const TPL = "00000000-0000-4000-8000-000000000101";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const LONG = "export-synthetic-statement-with-a-very-long-file-name-for-the-family-of-synthetic-persons.xlsx";

test("CMP-19@poc AC4: «Формат змінився.» in the rule editor is a Banner at 1280 px with a long file name", async ({
  page,
}) => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    row: i + 1,
    cells: ["Дата", "Опис", "Сума"].map((h, c) =>
      i === 0 ? h : [`0${i}.10.2026`, `SILPO ${i}`, `-${i},50`][c]!,
    ),
  }));
  const answers: Record<string, unknown> = {
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
    [`/v1/import/batches/${BATCH}`]: {
      id: BATCH,
      name: null,
      state: "parsed",
      version: 1,
      createdAt: "2026-11-02T10:00:00Z",
      lastActionAt: "2026-11-02T10:00:00Z",
      applying: false,
      files: { accepted: 1, rejected: 0 },
      fileList: [
        {
          id: F1,
          position: 1,
          fileName: LONG,
          status: "accepted",
          format: "xlsx",
          sizeBytes: 1000,
          rejectionCode: null,
          createdAt: "2026-11-02T10:00:00Z",
          rejection: null,
        },
      ],
    },
    [`/v1/import/batches/${BATCH}/parse`]: {
      batch: { id: BATCH, state: "parsed" },
      progress: { pending: 0, parsed: 1, failed: 0 },
      files: [
        {
          fileId: F1,
          position: 1,
          state: "parsed",
          refusal: null,
          recipe: { id: TPL, format: "changed" },
          accountId: ACCOUNT,
          engineVersion: "1",
          rowCount: 4,
          checks: null,
          history: null,
          previousFileId: null,
        },
      ],
    },
    [`/v1/import/recipes/${TPL}`]: {
      id: TPL,
      name: "Шаблон",
      accountId: null,
      accountValueLast4: null,
      fingerprint: "fp",
      createdAt: "2026-10-01T09:00:00Z",
      lastUsedAt: null,
      recipe: { schemaVersion: 1, columns: [{ column: 1, role: "date" }] },
    },
    [`/v1/import/batches/${BATCH}/files/${F1}/review/table`]: {
      columns: 3,
      width: 3,
      from: 1,
      sheet: "Виписка",
      sheets: ["Виписка"],
      totalRows: 5,
      rows,
    },
    // The live preview, asked 300 ms after the editor opens: an empty answer would break the page under the checks below.
    [`/v1/import/batches/${BATCH}/files/${F1}/reparse/rows`]: {
      from: 1,
      more: false,
      rowCount: 4,
      rows: [],
      states: { ok: 4, "needs-review": 0, "needs-clarification": 0, error: 0, excluded: 0 },
      columns: ["Дата", "Опис", "Сума"].map((header, i) => ({
        column: i + 1,
        header,
        role: ["date", "description", "amount"][i],
        part: null,
      })),
      unread: { count: 0, examples: [] },
    },
  };
  await page.route("**/v1/**", (route) => {
    const body = answers[new URL(route.request().url()).pathname];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body === undefined ? {} : body),
    });
  });
  await page.goto(`/#/import/${BATCH}/rules/${F1}/${TPL}`);
  const banner = page.locator(".ws-banner", { hasText: "Формат змінився." });
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute("role", "status");
  await expect(banner).toHaveAttribute("data-tone", "warning");
  // The page is whole once the preview has answered.
  await expect(page.getByRole("heading", { name: "Як система прочитала колонки" })).toBeVisible();
  const box = (await banner.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT"] ?? "test-results/cmp19-banners-1280.png",
    fullPage: true,
  });
});

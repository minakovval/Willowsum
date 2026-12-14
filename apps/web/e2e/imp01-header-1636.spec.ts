import { expect, test } from "./fixtures.ts";
import type { Page, Route } from "@playwright/test";

/**
 * IMP-01 defect #1636: on the import page the title «Імпорт даних» must not overlap the row of step chips (the
 * stepper) at 1280 px and on narrower screens. The boxes of the title and of the chip row must not intersect. Synthetic
 * data, answered in the browser; the screenshots go to `WS_SHOT` (a folder) or `test-results/`.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const batch = {
  id: BATCH,
  name: null,
  state: "parsed",
  version: 3,
  createdAt: "2026-11-02T09:00:00Z",
  lastActionAt: "2026-11-02T09:14:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 0, rejected: 0 },
};

async function answer(page: Page) {
  const answers: Record<string, unknown> = {
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
    "/v1/accounts": { items: [], nextCursor: null },
    "/v1/categories": { groups: [] },
    "/v1/import/draft": { draft: null },
    [`/v1/import/batches/${BATCH}`]: { ...batch, fileList: [] },
    [`/v1/import/batches/${BATCH}/parse`]: {
      batch,
      progress: { pending: 0, parsed: 0, failed: 0 },
      files: [],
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

for (const width of [1280, 768, 390]) {
  test(`IMP-01 defect №1636: the title «Імпорт даних» and the row of step chips do not intersect at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await answer(page);
    await page.goto(`/#/import/${BATCH}`);
    const title = page.getByRole("heading", { level: 1, name: "Імпорт даних" });
    const chips = page.getByRole("list", { name: "Кроки імпорту" }).first();
    await expect(title).toBeVisible();
    await expect(chips).toBeVisible();
    const a = (await title.boundingBox())!;
    const b = (await chips.boundingBox())!;
    // Not only disjoint boxes: the chips keep a gap of at least 8 px under the title (before the fix they touched it).
    const gap = 8;
    const apart =
      a.y + a.height + gap <= b.y ||
      b.y + b.height + gap <= a.y ||
      a.x + a.width + gap <= b.x ||
      b.x + b.width + gap <= a.x;
    expect(apart, `title ${JSON.stringify(a)} vs chips ${JSON.stringify(b)}`).toBe(true);
    await page.screenshot({
      path: `${process.env["WS_SHOT"] ?? "test-results"}/imp01-1636-${width}.png`,
      fullPage: true,
    });
  });
}

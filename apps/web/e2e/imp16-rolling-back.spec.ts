import { expect, test } from "./fixtures.ts";

/**
 * IMP-16@PoC FR 3 and IMP-04@PoC FR 8 in a real browser at 1280 px (#674, #683): the step «Результат» of a rolled-back
 * batch seen later — «Партія відкочується» with the number of reversals still written and «Оновити» beside it (the
 * longest uk string of the line), the counts of the rollback and the kept transactions with «і ще N». Synthetic data,
 * answered in the browser; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const BATCH = "b1600000-0000-4000-8000-0000000000b6";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const batch = {
  id: BATCH,
  name: "Виписка_кредитної_картки_за_жовтень_2026_року_з_дуже_довгою_назвою_без_пробілів",
  state: "rolled-back",
  version: 5,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-03T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 2, rejected: 0 },
};
const kept = Array.from(
  { length: 12 },
  (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
);

test("IMP-16@PoC FR 3, IMP-04@PoC FR 8: a batch still rolling back shows «Партія відкочується», «Оновити» and the kept list with «і ще N» at 1280 px", async ({
  page,
}) => {
  let pending = 1_234_567;
  const answers: Record<string, () => unknown> = {
    [`/v1/import/batches/${BATCH}`]: () => ({ ...batch, fileList: [] }),
    [`/v1/import/batches/${BATCH}/result`]: () => ({
      batch,
      result: { counts: { import: 1_234_580 } },
      appliedAt: "2026-11-02T11:00:00Z",
      followUp: null,
      rollback: {
        mode: "keep-changed",
        counts: { rolledBack: 1_234_567, kept: 10, transfers: 3, restored: 2 },
        kept,
        rolledBackAt: "2026-11-03T10:00:00Z",
        reversalsPending: pending,
      },
    }),
    "/v1/space": () => ({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" }),
  };
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const answer = answers[path];
    return route.fulfill(json(answer === undefined ? {} : answer()));
  });
  await page.goto(`/#/import/${BATCH}/result`);
  await expect(page.getByRole("heading", { name: "Партія відкочується" })).toBeVisible();
  const note = page.locator("section.imp-result-follow");
  await expect(note).toContainText("Сторнування в журналі ще записуються для транзакцій: 1");
  await expect(note.getByRole("link", { name: /Змінена транзакція/ })).toHaveCount(12);
  await expect(note).toContainText("і ще 1");
  const box = (await note.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT"] ?? "test-results/imp16-rolling-back-1280.png",
    fullPage: true,
  });
  pending = 0;
  await note.getByRole("button", { name: "Оновити" }).click();
  await expect(page.getByRole("heading", { name: "Партію відкочено" })).toBeVisible();
  await expect(note.getByRole("button", { name: "Оновити" })).toHaveCount(0);
});

import { expect, test } from "./fixtures.ts";

/**
 * IMP-03@PoC AC12 (FR 16) in a real browser at 1280 px: the step «Результат» of a batch whose pairing after the apply
 * failed — the apply's counts, the notice with «Шукати пари знову» beside it, and the reason under it after the search
 * failed again (the longest uk string of the notice). Synthetic data, answered in the browser; the screenshot goes to
 * `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const BATCH = "b3000000-0000-4000-8000-0000000000b3";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const batch = {
  id: BATCH,
  name: "Виписка_кредитної_картки_за_жовтень_2026_року_з_дуже_довгою_назвою_без_пробілів",
  state: "applied",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: "2099-01-01T00:00:00Z",
  files: { accepted: 2, rejected: 0 },
};

test("IMP-03@PoC AC12: after a failed pairing the result shows the apply kept and offers «Шукати пари знову» at 1280 px", async ({
  page,
}) => {
  const answers: Record<string, unknown> = {
    [`/v1/import/batches/${BATCH}`]: { ...batch, fileList: [] },
    [`/v1/import/batches/${BATCH}/result`]: {
      batch,
      result: { counts: { import: 1_234_567, replace: 3, duplicate: 12, "already-imported": 4 } },
      appliedAt: "2026-11-02T11:00:00Z",
      followUp: {
        cardPaymentTransfers: 0,
        transferProposals: { count: 0, more: false },
        uncategorized: 98_765,
        pairingFailed: true,
      },
    },
    [`/v1/import/batches/${BATCH}/rollback`]: { batch, rollback: null },
    [`/v1/import/batches/${BATCH}/pairing`]: { pairingFailed: true },
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
  };
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = answers[path];
    return route.fulfill(json(body === undefined ? {} : body));
  });
  await page.goto(`/#/import/${BATCH}/result`);
  const notice = page.locator("section.imp-result-pairing");
  await expect(notice).toContainText("Пошук пар переказів після імпорту не вдався.");
  await notice.getByRole("button", { name: "Шукати пари знову" }).click();
  await expect(notice.getByRole("alert")).toHaveText(
    "Пошук пар знову не вдався. Транзакції збережено, спробуйте пізніше.",
  );
  const box = (await notice.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT"] ?? "test-results/imp03-pairing-failed-1280.png",
    fullPage: true,
  });
});

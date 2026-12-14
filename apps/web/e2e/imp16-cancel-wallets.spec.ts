import { expect, test } from "./fixtures.ts";

/**
 * IMP-16@main-flows FR 6 (#1782) in a real browser at 1280 px: the dialog «Скасувати імпорт» lists the currencies the
 * import added to existing accounts — «Що зникне» (the empty one) and «Що лишиться» (the one with another record, with
 * the reason). Synthetic data, answered in the browser; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const BATCH = "b1600000-0000-4000-8000-0000000000b7";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const batch = {
  id: BATCH,
  name: null,
  state: "applied",
  version: 3,
  createdAt: "2026-12-10T10:00:00Z",
  lastActionAt: "2026-12-10T10:00:00Z",
  applying: false,
  rollbackUntil: new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString(),
  files: { accepted: 1, rejected: 0 },
};
const side = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: {
    remove: [{ accountId: A1, currency: "GBP" }],
    keep: [{ accountId: A1, currency: "USD", reasons: ["elsewhere"] }],
  },
};

test("IMP-16@main-flows FR 6: the cancel dialog lists the added currencies under «Що зникне» and «Що лишиться» at 1280 px", async ({
  page,
}) => {
  const answers: Record<string, unknown> = {
    [`/v1/import/batches/${BATCH}`]: { ...batch, fileList: [] },
    [`/v1/import/batches/${BATCH}/result`]: {
      batch,
      result: { counts: { import: 170 } },
      appliedAt: "2026-12-10T11:00:00Z",
      followUp: {
        cardPaymentTransfers: 0,
        transferProposals: { count: 0, more: false },
        uncategorized: 0,
      },
    },
    [`/v1/import/batches/${BATCH}/rollback`]: {
      batch,
      rollback: {
        transactions: 170,
        changed: 0,
        transfers: 0,
        skippedLater: 0,
        pairs: 0,
        removal: { keepChanged: side, all: side },
      },
    },
    [`/v1/import/batches/${BATCH}/created-accounts`]: { accounts: [] },
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
  };
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill(json(answers[path] ?? {}));
  });
  await page.goto(`/#/import/${BATCH}/result`);
  await page.getByRole("button", { name: "Скасувати імпорт" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Валют, доданих імпортом до наявних рахунків: 1");
  await expect(dialog).toContainText("Вжитих доданих валют: 1");
  const box = (await dialog.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp16-cancel-wallets-1280.png" });
});

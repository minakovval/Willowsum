import { expect, test } from "@playwright/test";
import { World } from "./world.ts";

/**
 * main-flows PR 11 (IMP-01@main-flows FR 5, FLW-10@main-flows AC4, AC5, BUD-21@main-flows AC2) at 1280 px with long
 * texts: «Історія імпорту» with an import that can still be cancelled («Скасувати імпорт», «Імпорт можна скасувати до …»,
 * «Транзакцій в імпорті»), one past the 30 days («Строк скасування минув.») and a cancelled one («Імпорт скасовано»);
 * then the dialog «Скасувати імпорт від …?» opened from the history. The history and the counts are answered by the
 * test; the screenshots go to `WS_SHOT` (history) and `WS_SHOT_DIALOG` (dialog); the page must not scroll sideways.
 */
const LONG_FILE =
  "moia-tablytsia-rozboru-vytrat-za-try-roky-z-katehoriiamy-pidkatehoriiamy-i-tehamy-final-v3-ostatochna.xlsx";
const DAY = 24 * 60 * 60 * 1000;
const ID = (n: number) => `00000000-0000-4000-8000-00000000021${n}`;
const SIDE = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: { keep: [], remove: [] },
};

test("main-flows PR 11: the history offers «Скасувати імпорт» with the last day and the count, «Строк скасування минув.», «Імпорт скасовано» and the dialog, at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const now = Date.now();
  const at = (days: number) => new Date(now + days * DAY).toISOString();
  const world = await World.create(browser);
  try {
    const p = world.page;
    const record = (n: number, batch: Record<string, unknown>, appliedAt: string) => ({
      batch: { id: ID(n), name: null, ...batch },
      appliedAt,
      author: "you",
      counts: { import: 1_234_567, duplicate: 3, "already-imported": 2, excluded: 4, failed: 0 },
      createdAccounts: [],
      createdCategories: [],
      transactions: 1_234_567,
      files: [
        {
          fileId: `00000000-0000-4000-8000-00000000031${n}`,
          fileName: LONG_FILE,
          accountId: null,
          recipe: null,
          engineVersion: "2",
          profileSetVersion: "7",
          reconciliation: "agrees",
          errorRows: 0,
        },
      ],
    });
    await p.route("**/v1/import/history?*", (route) =>
      route.fulfill({
        json: {
          items: [
            record(1, { state: "applied", rollbackUntil: at(5) }, at(-2)),
            record(2, { state: "applied", rollbackUntil: at(-1) }, at(-8)),
            record(3, { state: "rolled-back", rollbackUntil: null }, at(-9)),
          ],
          nextCursor: null,
        },
      }),
    );
    await p.route(`**/v1/import/batches/${ID(1)}/rollback*`, (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              batch: { id: ID(1) },
              rollback: {
                transactions: 1_234_567,
                changed: 0,
                transfers: 0,
                skippedLater: 0,
                pairs: 0,
                removal: { keepChanged: SIDE, all: SIDE },
              },
            },
          })
        : route.abort(),
    );
    await p.goto("/#/money/transactions/import");
    const table = p.getByRole("table", { name: "Історія імпорту" });
    await expect(table).toBeVisible();
    await expect(table).toContainText("Імпорт скасовано");
    const toggles = table.getByRole("button", { name: /^Подробиці імпорту від / });
    await toggles.nth(0).click();
    await toggles.nth(1).click();
    await expect(table.getByRole("button", { name: "Скасувати імпорт" })).toHaveCount(1);
    await expect(table).toContainText("Імпорт можна скасувати до");
    await expect(table).toContainText("Строк скасування минув.");
    await expect(table).toContainText("Транзакцій в імпорті");
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/mf11-history-1280.png",
      fullPage: true,
    });
    await table.getByRole("button", { name: "Скасувати імпорт" }).click();
    const dialog = p.getByRole("dialog");
    await expect(dialog).toContainText(/Скасувати імпорт від /);
    await expect(dialog).toContainText("Що зникне");
    await expect(dialog).toContainText("Що лишиться");
    await expect(dialog.getByRole("button", { name: "Не скасовувати" })).toBeVisible();
    await p.screenshot({
      path: process.env["WS_SHOT_DIALOG"] ?? "test-results/mf11-history-dialog-1280.png",
      fullPage: true,
    });
  } finally {
    await world.close();
  }
});

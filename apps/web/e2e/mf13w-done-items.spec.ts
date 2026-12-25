import { expect, test } from "./fixtures.ts";

/**
 * main-flows PR 13w (IMP-14@main-flows AC1, BUD-12@main-flows AC1) at 1280 px: «Лишилось вирішити» of the step «Готово»
 * with «Рядки, які не імпортовано · 12» and «Без категорії: 164» (long file names), and the list of transactions that
 * «Без категорії» opens (the filter chip). Synthetic data, answered in the browser; the screenshots go to `WS_SHOT`
 * (done) and `WS_SHOT_LIST` (list).
 */
test.use({ viewport: { width: 1280, height: 900 } });

const BATCH = "b4000000-0000-4000-8000-0000000000b4";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const batch = {
  id: BATCH,
  name: "tablytsia_vytrat_za_try_roky_z_katehoriiamy_pidkatehoriiamy_i_tehamy_ostatochna_versiia_final.xlsx",
  state: "applied",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: "2099-01-01T00:00:00Z",
  files: { accepted: 1, rejected: 0 },
};

test("main-flows PR 13w: «Готово» lists «Рядки, які не імпортовано · 12» and «Без категорії: 164», the latter opens the list with the filter, at 1280 px", async ({
  page,
}) => {
  const seen: string[] = [];
  const answers: Record<string, unknown> = {
    [`/v1/import/batches/${BATCH}`]: { ...batch, fileList: [] },
    [`/v1/import/batches/${BATCH}/result`]: {
      batch,
      result: { counts: { import: 2900, replace: 164, failed: 0 } },
      appliedAt: "2026-11-02T11:00:00Z",
      followUp: { cardPaymentTransfers: 0, transferProposals: { count: 0, more: false }, uncategorized: 164 },
    },
    [`/v1/import/batches/${BATCH}/rollback`]: { batch, rollback: null },
    [`/v1/import/batches/${BATCH}/created-accounts`]: { accounts: [] },
    [`/v1/import/batches/${BATCH}/created-categories`]: { categories: [] },
    [`/v1/import/batches/${BATCH}/transactions`]: {
      items: [],
      nextCursor: null,
      count: 3064,
      from: "2023-01-02",
      to: "2026-10-30",
      accounts: [],
      categories: [],
    },
    [`/v1/import/batches/${BATCH}/pairs`]: { items: [], more: false },
    "/v1/duplicate-proposals": { count: 0, items: [] },
    "/v1/category-rule-derivations": { items: [] },
    "/v1/accounts": { items: [], nextCursor: null },
    "/v1/transactions": {
      items: [],
      page: 1,
      pageSize: 25,
      count: 0,
      from: 0,
      to: 0,
      summary: {
        currency: "EUR",
        income: {
          total: { amount: "0.00", currency: "EUR" },
          converted: false,
          approximate: false,
          nearestRateCount: 0,
          partial: false,
          noRateCount: 0,
        },
        expense: {
          total: { amount: "0.00", currency: "EUR" },
          converted: false,
          approximate: false,
          nearestRateCount: 0,
          partial: false,
          noRateCount: 0,
        },
        difference: {
          total: { amount: "0.00", currency: "EUR" },
          converted: false,
          approximate: false,
          nearestRateCount: 0,
          partial: false,
          noRateCount: 0,
        },
      },
    },
    "/v1/import/history": {
      items: [
        {
          batch: { id: BATCH, name: null, state: "applied", rollbackUntil: null },
          appliedAt: "2026-11-02T11:00:00Z",
          author: "you",
          counts: { import: 3064, failed: 0 },
          createdAccounts: [],
          createdCategories: [],
          transactions: 3064,
          files: [
            {
              fileId: "b4000000-0000-4000-8000-0000000000f1",
              fileName: batch.name,
              accountId: null,
              recipe: null,
              engineVersion: "2",
              profileSetVersion: "7",
              reconciliation: "agrees",
              errorRows: 5,
            },
            {
              fileId: "b4000000-0000-4000-8000-0000000000f2",
              fileName:
                "vypysky_z_rakhunku_kredytnoi_kartky_za_chotyry_roky_z_pomylkamy_formatu_dat_ostatochna_versiia.csv",
              accountId: null,
              recipe: null,
              engineVersion: "2",
              profileSetVersion: "7",
              reconciliation: "agrees",
              errorRows: 7,
            },
          ],
        },
      ],
      nextCursor: null,
    },
    "/v1/transaction-tags": { items: [] },
    "/v1/categories": { groups: [] },
    "/v1/transaction-review": { count: 0 },
    "/v1/transfer-proposals": { items: [], count: 0, more: false },
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
  };
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/v1/transactions") seen.push(url.searchParams.getAll("filter").join("|"));
    const body = answers[url.pathname];
    return route.fulfill(json(body === undefined ? {} : body));
  });
  await page.goto(`/#/import/${BATCH}/result`);
  const list = page.getByRole("region", { name: /^Лишилось вирішити/ });
  await expect(list).toContainText("Рядки, які не імпортовано");
  await expect(list).toContainText("Без категорії");
  await expect(list).toContainText("164 транзакції");
  await expect(list).toContainText("12 рядків");
  await expect(page.getByRole("button", { name: /^Далі:/ })).toHaveText("Далі: без категорії · 164");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT"] ?? "test-results/mf13w-done-1280.png",
    fullPage: true,
  });
  await list.getByRole("button", { name: "Показати: Без категорії" }).click();
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  await expect.poll(() => seen.at(-1)).toBe("category.eq:none");
  await expect(page.locator(".ws-filter-chip")).toContainText("Стан: без категорії");
  await page.screenshot({
    path: process.env["WS_SHOT_LIST"] ?? "test-results/mf13w-list-1280.png",
    fullPage: true,
  });
});

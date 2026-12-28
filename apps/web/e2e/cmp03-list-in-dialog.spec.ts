import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * CMP-03@PoC in a real browser: the open list of «Категорія» in a dialog is a layer over the dialog, not cut by its
 * scrolling body. The real S-036 «Змінити категорію» and the dialog of one transaction over answers given in the
 * browser (synthetic data only). jsdom has no layout, so the geometry is checked here.
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
const ACC = "c0000000-0000-4000-8000-000000000001";
const txId = (n: number) => `c0000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const tx = (n: number) => ({
  id: txId(n),
  accountId: ACC,
  amount: eur(`-${n}.50`),
  type: "expense",
  date: "2026-10-30",
  counterparty: `Крамниця ${n}`,
  description: null,
  status: "posted",
  source: "manual",
  hidden: false,
  split: null,
  categoryId: "c0000000-0000-4000-8000-000000000200",
  transfer: null,
  mergedInto: null,
  mergedDuplicates: [],
  note: null,
  tags: [],
  review: null,
  version: 1,
  recordedAt: "2026-10-30T09:14:00Z",
});
const NAMES = [
  "Насіння",
  "Інструменти",
  "Добрива",
  "Горщики",
  "Саджанці",
  "Полив",
  "Теплиця",
  "Ґрунт",
  "Декор",
  "Освітлення",
  "Паркани",
  "Компост",
  "Ремонт інвентарю",
  "Вивезення гілля",
];
const LAST = NAMES.at(-1)!;
const category = (name: string, i: number) => ({
  id: `c0000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}`,
  groupId: "g1",
  systemKey: null,
  kind: "expense",
  name,
  renamed: false,
  icon: "budget",
  color: "var(--ws-chart-cat-1)",
  iconTone: "white",
  essential: null,
  hidden: false,
  deletable: true,
});
const GROUPS = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Город і сад",
    renamed: false,
    tone: "var(--ws-chart-cat-1)",
    categories: NAMES.map(category),
  },
];
const total = (amount: string) => ({
  total: eur(amount),
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
});

function answer(path: string): unknown {
  if (path === "/v1/transactions") {
    const items = [1, 2, 3, 4].map(tx);
    const summary = {
      currency: "EUR",
      income: total("0.00"),
      expense: total("-12.00"),
      difference: total("-12.00"),
    };
    return { items, page: 1, pageSize: 25, count: 4, from: 1, to: 4, summary };
  }
  if (/^\/v1\/transactions\/[^/]+\/category$/.test(path))
    return { transactionId: txId(1), categoryId: category(NAMES[0]!, 0).id, source: "manual" };
  if (/^\/v1\/transactions\/[^/]+\/merchant$/.test(path))
    return {
      transactionId: txId(1),
      channel: null,
      joinedFrom: null,
      originalDescription: null,
      merchant: null,
    };
  if (/^\/v1\/transactions\/[^/]+\/history$/.test(path)) return { items: [] };
  if (/^\/v1\/transactions\/[^/]+$/.test(path)) return tx(1);
  if (path === `/v1/accounts/${ACC}`)
    return { id: ACC, name: "Гаманець", kind: "cash", status: "active", number: null, currencies: [] };
  if (path === "/v1/accounts") return { items: [], nextCursor: null };
  if (path === "/v1/categories") return { groups: GROUPS };
  if (path === "/v1/me/features") return { features: [] };
  if (path === "/v1/space")
    return { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "UTC" };
  if (path === "/v1/transaction-review") return { count: 0 };
  if (path === "/v1/transfer-proposals") return { items: [], count: 0, more: false };
  if (path === "/v1/transactions/selection-summary")
    return {
      count: 2,
      currency: "EUR",
      sum: eur("-3.00"),
      approximate: false,
      nearestRateCount: 0,
      noRateCount: 0,
      convertedCount: 0,
    };
  if (path === "/v1/bulk-actions/preview")
    return {
      action: "transactions.set-category",
      count: 2,
      changes: 2,
      skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 0 },
      examples: [],
      background: false,
      undoable: true,
    };
  return { items: [], nextCursor: null };
}

async function stub(page: Page) {
  await page.route(
    (url) => url.pathname.startsWith("/v1/"),
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(answer(new URL(route.request().url()).pathname)),
      }),
  );
}

async function openBulk(page: Page) {
  await stub(page);
  await page.goto("/#/money/transactions");
  for (const n of [1, 2]) await page.getByRole("checkbox", { name: `Вибрати Крамниця ${n}` }).check();
  await page.getByRole("button", { name: "Дії з вибраними" }).click();
  await page.getByRole("menuitem", { name: "Змінити категорію" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /^Нова категорія/ })).toBeVisible();
  return dialog;
}

async function openSingle(page: Page) {
  await stub(page);
  await page.goto(`/#/money/transactions/${txId(1)}`);
  await page.getByRole("button", { name: "Змінити категорію" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".ws-select-trigger")).toBeVisible();
  return dialog;
}

const box = async (l: Locator) => (await l.boundingBox())!;

/** Opens the list and checks that it is whole in the window, as wide as the field, and nothing under it moved. */
async function openList(page: Page, dialog: Locator) {
  const field = dialog.locator(".ws-select-trigger");
  const before = await box(field);
  await field.click();
  const panel = dialog.locator(".ws-dropdown-panel");
  const search = panel.getByRole("combobox");
  await expect(search).toBeFocused();
  const p = await box(panel);
  const size = page.viewportSize()!;
  expect(p.x).toBeGreaterThanOrEqual(0);
  expect(p.y).toBeGreaterThanOrEqual(0);
  expect(p.x + p.width).toBeLessThanOrEqual(size.width);
  expect(p.y + p.height).toBeLessThanOrEqual(size.height);
  expect(Math.round(p.width)).toBe(Math.round(before.width));
  expect(await box(field)).toEqual(before);
  expect(await dialog.locator(".ws-dialog-body").evaluate((el) => el.scrollTop)).toBe(0);
  // Nothing covers or clips the panel: its corners and middle are the panel itself.
  const uncovered = await panel.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [
      [r.left + 8, r.top + 8],
      [r.right - 8, r.bottom - 8],
      [r.left + r.width / 2, r.top + r.height / 2],
    ].every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)));
  });
  expect(uncovered).toBe(true);
  return { panel, search, field };
}

/** The list alone scrolls, down to the last item; the search field stays in place. */
async function chooseLast(panel: Locator, search: Locator, name: string) {
  const top = (await box(search)).y;
  const last = panel.getByRole("option", { name });
  await last.scrollIntoViewIfNeeded();
  // Half a pixel of rounding at the edge of the scrolled list is not a cut row.
  await expect(last).toBeInViewport({ ratio: 0.95 });
  expect((await box(search)).y).toBe(top);
  await last.click();
}

for (const height of [720, 500]) {
  test.describe(`at 1280 × ${height}`, () => {
    test.use({ viewport: { width: 1280, height } });

    test(`CMP-03@poc: «Змінити категорію» of the selection shows the whole open list over the dialog (${height})`, async ({
      page,
    }) => {
      const dialog = await openBulk(page);
      const { panel, search, field } = await openList(page, dialog);
      await chooseLast(panel, search, LAST);
      await expect(field).toContainText(LAST);
      for (const name of ["Скасувати", "Змінити категорію"]) {
        const button = dialog.getByRole("button", { name, exact: true });
        await expect(button).toBeInViewport({ ratio: 1 });
        await button.click({ trial: true });
      }
    });

    test(`CMP-03@poc: the dialog of one transaction keeps no empty room and its list reaches «Нова категорія» (${height})`, async ({
      page,
    }) => {
      const dialog = await openSingle(page);
      // No room is reserved under the field: the last block of the body is only as tall as the field with its label.
      const last = await dialog
        .locator(".ws-dialog-body")
        .evaluate((el) => el.lastElementChild!.clientHeight);
      expect(last).toBeLessThan(100);
      const { panel, search } = await openList(page, dialog);
      await panel.getByRole("option", { name: "Нова категорія" }).scrollIntoViewIfNeeded();
      await expect(panel.getByRole("option", { name: "Нова категорія" })).toBeInViewport({ ratio: 0.95 });
      // The keyboard scrolls the list, not the dialog.
      for (let i = 0; i < NAMES.length + 1; i++) await search.press("ArrowDown");
      expect(await dialog.locator(".ws-dialog-body").evaluate((el) => el.scrollTop)).toBe(0);
      await search.press("Escape");
      await expect(panel).toBeHidden();
      await expect(dialog).toBeVisible();
    });
  });
}

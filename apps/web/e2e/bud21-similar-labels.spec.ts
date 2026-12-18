import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";

/**
 * BUD-21@poc FR 7, FR 8, AC 49, AC 52 in a real browser at 1280 px: the block «Категорії файлу» of S-299 for a synthetic
 * history file whose labels are written in another language or with a typo («Cafe», «Subscriptions», «Продукти» with a
 * mistake) and whose rows marked «Transfer» carry the label «Savings» (a few rows of it are expenses, so the label is listed and the person marks it «Це переказ»). A similar label shows «Схоже на …» and creates
 * nothing; a transfer row says its label becomes a tag. The real API, worker and PostgreSQL; the file is synthetic.
 */
const ROWS = 300;
const LONG_CATEGORY = "Комунальні послуги та обслуговування будинку і території";
const LONG_TRANSFER = "Дуже довга мітка переказу з файлу банку для перевірки перенесення";
const LABELS = [
  "Cafe",
  "Subscriptions",
  "Продуткти",
  "Savings",
  LONG_TRANSFER,
  "Віно",
  "Комунальні послуги та обслуговування будинку і територі",
] as const;

function historyFile(): Buffer {
  const rows: string[][] = [["Дата", "Сума", "Опис", "Категорія", "Тип"]];
  for (let i = 0; i < ROWS; i++) {
    const day = String((i % 28) + 1).padStart(2, "0");
    const month = String((i % 12) + 1).padStart(2, "0");
    const label = LABELS[i % LABELS.length]!;
    rows.push([
      `2025-${month}-${day}`,
      `-${(10 + (i % 90)).toString()}.50`,
      `Синтетична покупка ${i % 40}`,
      label,
      (label === "Savings" || label === LONG_TRANSFER) && i % 8 !== 3 ? "Transfer" : "Expence",
    ]);
  }
  return csv(rows);
}

test("BUD-21@poc FR 7, FR 8 e2e: «Категорії файлу» shows «Схоже на …» for a similar label and the tag of a transfer row at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const tree0 = await world.api<{ groups: { id: string; kind: string }[] }>("GET", "/v1/categories");
    const expenseGroup = tree0.groups.find((g) => g.kind === "expense")!;
    await world.api("POST", "/v1/categories", { name: LONG_CATEGORY, groupId: expenseGroup.id });
    for (const name of ["Кіно", "Вино"])
      await world.api("POST", "/v1/categories", { name, groupId: expenseGroup.id });
    await page.goto("/#/money/transactions/rules/suggestions");
    await page.getByRole("button", { name: "Завантажити файл історії" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Завантажити файл історії" });
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "istoriya-banku.csv",
      mimeType: "text/csv",
      buffer: historyFile(),
    });
    const tree = page.getByRole("region", { name: "Категорії файлу" });
    await expect(tree).toBeVisible({ timeout: 40_000 });
    await expect(tree.getByText(/^Схоже на «/).first()).toBeVisible();
    await tree
      .getByRole("combobox", { name: "Змінити зіставлення мітки «Savings»" })
      .selectOption({ label: "Це переказ" });
    await expect(tree.getByText(/стане тегом «Savings»/)).toBeVisible();
    await tree
      .getByRole("combobox", { name: `Змінити зіставлення мітки «${LONG_TRANSFER}»` })
      .selectOption({ label: "Це переказ" });
    await expect(tree.getByText(/стане тегом «Дуже довга/)).toBeVisible();
    await expect(tree.getByText(/^Також схоже на: /).first()).toBeVisible();
    await tree.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud21-similar-labels-1280.png" });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});

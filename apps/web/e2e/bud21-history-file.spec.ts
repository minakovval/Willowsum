import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";

/**
 * BUD-21@poc h) (wave 2, row 240), the path of the first acceptance criterion in a real browser: a history file with the columns «Дата», «Сума»,
 * «Опис», «Категорія», «Підкатегорія» and 600 rows, uploaded with the action of the page «Правила категорій», reaches the
 * step «Перевірка розпізнавання» without any answer of the person; the step shows the roles of all five columns and
 * «Прочитано рядків: 600». The real API, the real worker role and PostgreSQL; the file is synthetic. It is CSV, not
 * XLSX as that criterion says: the server does not read Excel books yet (`FORMAT_NOT_PARSED`, import-sessions `PARSE_REFUSALS`), so
 * its XLSX form cannot pass until that reader exists (follow-up in the PR body).
 */
const ROWS = 600;
const CATEGORIES = ["Продукти", "Транспорт", "Кафе"] as const;

function historyFile(): Buffer {
  const rows: string[][] = [["Дата", "Сума", "Опис", "Категорія", "Підкатегорія"]];
  for (let i = 0; i < ROWS; i++) {
    const day = String((i % 28) + 1).padStart(2, "0");
    const month = String((i % 12) + 1).padStart(2, "0");
    rows.push([
      `2025-${month}-${day}`,
      `-${(10 + (i % 90)).toString()}.50`,
      `Синтетична покупка ${i % 40}`,
      CATEGORIES[i % CATEGORIES.length]!,
      `Підкатегорія ${i % 5}`,
    ]);
  }
  return csv(rows);
}

test("BUD-21@poc h) e2e: a 600-row history file (CSV) goes through to the step «Перевірка розпізнавання» with no answers", async ({
  browser,
}) => {
  const world = await World.create(browser);
  try {
    const { page } = world;
    await page.goto("/#/money/transactions/rules/suggestions");
    await page.getByRole("button", { name: "Завантажити файл історії" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Завантажити файл історії" });
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "istoriya-2025.csv",
      mimeType: "text/csv",
      buffer: historyFile(),
    });
    await expect(page).toHaveURL(/#\/money\/transactions\/rules\/history\/[0-9a-f-]{36}$/, {
      timeout: 25_000,
    });
    await expect(page.getByText("Прочитано рядків: 600")).toBeVisible({ timeout: 25_000 });
    for (const role of ["Дата", "Сума", "Опис", "Категорія", "Підкатегорія"])
      await expect(page.getByText(role, { exact: true }).first()).toBeVisible();
  } finally {
    await world.close();
  }
});

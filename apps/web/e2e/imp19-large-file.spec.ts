import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { largeStatementCsv } from "../../../tools/synthetic/src/large-statement.ts";
import { passAccounts } from "./acc-poc-support.ts";

/**
 * IMP-19@main-flows AC1 in a real browser: a table of more than 20 000 rows is read in the background, the step
 * «Файли» keeps «Далі» closed until it is read, and «Перевірка» offers only the rows with questions — no tab «Усі рядки»
 * and no filter, and it says why. The real API, worker role and PostgreSQL; the file is synthetic. Chromium at 1280 px.
 */
/** A long name, to see the wrapping against the board. */
const FILE_NAME = "velyka-vypyska-za-try-roky-po-vsikh-rakhunkakh-rodyny-iz-dovhoiu-nazvoiu-2023-2025.csv";

test.use({ viewport: { width: 1280, height: 800 } });

test("IMP-19@main-flows AC1: a large file is read in the background and «Перевірка» lists only the rows with questions", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Синтетичний поточний",
      balance: eur("100.00"),
      balanceDate: "2000-01-01",
    });
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles({
      name: FILE_NAME,
      mimeType: "text/csv",
      buffer: largeStatementCsv({ rows: 25_000, seed: "imp19-e2e" }),
    });
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await page.getByLabel(`Рахунок для файлу ${FILE_NAME}`).selectOption({ index: 1 });
    await expect(next.first()).toBeEnabled({ timeout: 120_000 });
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    await expect(page.getByRole("note").filter({ hasText: "Великий файл" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("radio", { name: "Усі рядки" })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Показати" })).toHaveCount(0);
    // The list has loaded: no «Ще завантажується…» and no skeleton rows, so the questions under the note are visible.
    await expect(page.getByText("Ще завантажується")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 60_000 });
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp19-large-file-1280.png" });
  } finally {
    await world.close();
  }
});

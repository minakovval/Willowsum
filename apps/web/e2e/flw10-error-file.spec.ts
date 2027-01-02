import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { answerQuestions, chooseExisting, passAccounts, questionsLoaded } from "./acc-poc-support.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { BRAND_NAME } from "../../../packages/i18n/src/brand.generated.ts";

/**
 * FLW-10@poc AC2 in a real browser: a statement with rows that cannot be read shows them at the review step without
 * an error file; after «Застосувати» the step «Результат» offers «Завантажити файл помилок». A 60+ character file name
 * and a long description, at 1280 px (the screenshot of the PR). The real API, worker role and PostgreSQL; synthetic.
 */
const FILE = "vypyska-za-zhovten-2026-synthetychnyi-potochnyi-rakhunok-dovga-nazva-fajlu-bez-probiliv.csv";

test("FLW-10@poc AC2: rows with errors are shown at the review step and the error file is offered only after «Застосувати»", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Синтетичний поточний рахунок для перевірки довгих назв у майстрі імпорту",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles({
      name: FILE,
      mimeType: "text/csv",
      buffer: csv([
        ["Дата", "Сума", "Опис", "Статус"],
        [
          "2026-10-01",
          "-120.50",
          "Кав'ярня «Синтетика» на розі вулиці з дуже довгою вигаданою назвою",
          "виконано",
        ],
        ["2026-10-02", "2500.00", "Зарплата ТОВ «Вигадка»", "виконано"],
        ["2026-13-45", "-45.00", "Рядок з помилкою дати", "виконано"],
      ]),
    });
    await expect(page.getByText(FILE).first()).toBeVisible({ timeout: 25_000 });
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await expect(next.first()).toBeEnabled({ timeout: 25_000 });
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await chooseExisting(page, "Синтетичний поточний рахунок для перевірки довгих назв у майстрі імпорту");
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    await questionsLoaded(page);
    await expect(page.getByText("Завантажити файл помилок")).toHaveCount(0);
    // The row with the wrong date is a question: it is skipped, the file's balance mark is confirmed.
    await expect(page.getByRole("heading", { name: "1 рядок: немає дати" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Рядок з помилкою дати" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Пропустити ці рядки" })).toBeVisible();
    await answerQuestions(page);
    await page.getByRole("button", { name: "Застосувати", exact: true }).click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` })).toBeVisible({
      timeout: 25_000,
    });
    const errors = page.getByRole("region", { name: "Файли помилок" });
    await expect(errors.getByRole("button", { name: "Завантажити файл помилок" })).toBeVisible({
      timeout: 25_000,
    });
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/flw10-result-error-file-1280.png",
      fullPage: true,
    });
  } finally {
    await world.close();
  }
});

import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { USER_TABLE_DMY_LINES } from "../../api/src/modules/file-parsers/application/user-table-dmy.fixture.ts";

/**
 * IMP-06@main-flows FR 1, IMP-08@main-flows FR 3 in a real browser at 1280 px: «Правила розбору» of a table of the bank
 * shape (Day/Month/Year, Operation amount, Валюта операції, SUM in EUR, Source; invented rows) shows the role the system
 * gave each column without any choice of the person, says the date is made of three columns, says what the rows that
 * were not read mean and shows examples with their reasons; a changed role is the person's choice and re-reads the file.
 * The real API and PostgreSQL. The screenshot goes to `WS_SHOT` (docs/design/imp08-main-flows/).
 */
test.use({ viewport: { width: 1280, height: 900 } });

const FILE = "synthetic-bank-shaped-table-with-day-month-year-columns-and-a-long-name.csv";
const table = Buffer.from("\uFEFF" + USER_TABLE_DMY_LINES.join("\r\n") + "\r\n", "utf8");

test("IMP-06@main-flows FR 1, IMP-08@main-flows FR 3: the editor shows the detected roles and the unread rows with their reasons", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await page.goto("/#/import");
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: FILE, mimeType: "text/csv", buffer: table });
    await expect(page.getByText(FILE).first()).toBeVisible({ timeout: 25_000 });
    await page.getByRole("link", { name: "Змінити, як читати файл" }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: "Правила розбору" })).toBeVisible();

    const reading = page.getByRole("region", { name: "Як система прочитала колонки" });
    await expect(reading).toBeVisible({ timeout: 25_000 });
    await expect(reading.getByText("Частина дати: день")).toBeVisible();
    await expect(reading.getByTestId("date-from-parts")).toHaveText(
      "Дату складено з трьох колонок: Day, Month, Year.",
    );
    await expect(reading.getByText("Operation amount")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Роль колонки P" })).toHaveValue("amount");
    await expect(page.getByRole("combobox", { name: "Роль колонки L" })).toHaveValue("account");

    const unread = page.getByTestId("unread-rows");
    await expect(unread).toContainText(
      "Інші 2 рядки не схожі на транзакції (немає дати або суми), їх не буде імпортовано.",
    );
    await expect(unread.getByText(/Рядок \d+ — немає суми/).first()).toBeVisible();

    // A change of a role is the person's choice and reads the file again.
    await page.getByRole("combobox", { name: "Роль колонки G" }).selectOption("note");
    const itemG = reading.locator("li", { has: page.getByText("G", { exact: true }) });
    await expect(itemG.getByText("Нотатка")).toBeVisible({ timeout: 25_000 });
    await expect(itemG.getByText("ваш вибір")).toBeVisible();
    await expect(reading.getByText("ваш вибір")).toHaveCount(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/imp08-rules-reading-1280.png",
      fullPage: true,
    });
  } finally {
    await world.close();
  }
});

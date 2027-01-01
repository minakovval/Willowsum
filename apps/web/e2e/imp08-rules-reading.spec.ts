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
      "Дату беруть з колонки E; де її немає — складають з Day, Month, Year.",
    );
    // IMP-06@main-flows FR 1, IMP-09@main-flows FR 2: above every column the select says what the block says.
    const agree = async () => {
      const items = reading.locator("li");
      const count = await items.count();
      expect(count).toBe(21);
      for (let i = 0; i < count; i++) {
        const item = items.nth(i);
        const letter = (await item.locator(".imr-reading-letter").innerText()).trim();
        const text = (await item.locator(".imr-reading-role").innerText()).trim();
        const select = page.getByRole("button", { name: new RegExp(`^Роль колонки ${letter} `) });
        const label = await select.locator(".ws-select-value").innerText();
        expect(label, `column ${letter}`).toBe(
          text.startsWith("Частина дати") ? `${text} (визначила система)` : text,
        );
      }
    };
    await agree();
    await expect(page.getByRole("button", { name: "Роль колонки E Дата", exact: true })).toBeVisible();
    await expect(reading.getByText("Operation amount")).toBeVisible();
    // «Сума в валюті картки» is the amount, «Operation amount» — the amount of the purchase beside it.
    await expect(page.getByRole("button", { name: "Роль колонки N Сума", exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Роль колонки P Оригінальна сума", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Роль колонки L Рахунок", exact: true })).toBeVisible();

    const unread = page.getByTestId("unread-rows");
    await expect(unread).toContainText(
      "Інші 2 рядки не схожі на транзакції (немає дати або суми), їх не буде імпортовано.",
    );
    await expect(unread.getByText(/Рядок \d+ — немає суми/).first()).toBeVisible();

    // A change of a role is the person's choice and reads the file again.
    await page.getByRole("button", { name: /^Роль колонки G / }).click();
    await page.getByRole("option", { name: "Нотатка", exact: true }).click();
    const itemG = reading.locator("li", { has: page.getByText("G", { exact: true }) });
    await expect(itemG.getByText("Нотатка")).toBeVisible({ timeout: 25_000 });
    await expect(itemG.getByText("ваш вибір")).toBeVisible();
    await expect(reading.getByText("ваш вибір")).toHaveCount(1);
    await agree();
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

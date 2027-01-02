import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { apply } from "./acc-poc-support.ts";
import { uploadBytes } from "./main-flows-support.ts";

/**
 * IMP-08@main-flows FR 7: the person sets the currency of an account on «Рахунки» — the real API and worker read the
 * file again. An invented card statement whose only currency column is by its header the operation's. Chromium, 1280 px.
 */
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: "light" });

const CARD = [
  "Дата;Опис;Сума;Валюта операції",
  "17.03.2026;Кавʼярня Тест;-210.00;EUR",
  "18.03.2026;Крамниця Тест;-320.00;EUR",
  "19.03.2026;Повернення Тест;45.50;EUR",
].join("\r\n");
const shot = (name: string) => `${process.env.WS_SHOT ?? "test-results"}/currency-live-${name}.png`;

test("IMP-08@main-flows AC44, AC46, AC47: a file read by the purchase currency is shown, previewed and read again as the person says, and the import writes that currency", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await uploadBytes(page, "card.csv", Buffer.from(`${CARD}\r\n`, "utf8"));
    // IMP-08@main-flows FR 6: one account of a read currency and an empty space — «Рахунки» is «не потрібен», and
    // «Перевірка» shows the account with «Змінити», which opens the step.
    const toCheck = page.getByRole("button", { name: /^Далі: перевірка/ });
    await expect(toCheck).toBeEnabled({ timeout: 25_000 });
    await toCheck.click();
    await expect(page.getByRole("heading", { name: "Імпорт можна застосувати" })).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.getByText(/^Євро \(EUR\) · у просторі ще немає рахунків/)).toBeVisible();
    await page.getByRole("link", { name: "Змінити: рахунок" }).click();
    await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
    await expect(page.getByText("EUR · одна валюта")).toBeVisible();
    await expect(page.getByText("За колонкою «Валюта операції»")).toBeVisible();
    await page.screenshot({ path: shot("rows"), fullPage: true });
    await page.getByRole("button", { name: /^(Змінити|Вказати) валюту рахунку/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: /В одній валюті/ }).click();
    await dialog.getByRole("button", { name: /^Валюта рахунку/ }).click();
    await page.getByRole("option", { name: /· UAH ·/ }).click();
    const reread = dialog.getByRole("button", { name: "Перечитати файл з цим вибором" });
    await expect(reread).toBeEnabled();
    await expect(dialog.getByText("Зміниться транзакцій: 3")).toBeVisible();
    await dialog.screenshot({ path: shot("preview") });
    await reread.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("UAH · одна валюта")).toBeVisible();
    await expect(page.getByText("Вказали ви")).toBeVisible();
    await page.screenshot({ path: shot("applied"), fullPage: true });

    await page.getByRole("button", { name: /^Далі: перевірка/ }).click();
    await apply(page);
    const written = await world.api<{ items: { amount: { amount: string; currency: string } }[] }>(
      "GET",
      "/v1/transactions",
    );
    expect(written.items.map((t) => t.amount.currency)).toEqual(["UAH", "UAH", "UAH"]);
  } finally {
    await world.close();
  }
});

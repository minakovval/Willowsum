import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { chooseExisting, passAccounts, questionsLoaded, answerQuestions } from "./acc-poc-support.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { BRAND_NAME } from "../../../packages/i18n/src/brand.generated.ts";

/**
 * IMP-05@main-flows FR 7 in a real browser: a person types the amount of a row without one on «Перевірка», applies and
 * finds it in «Транзакції»; a typed description is returned to the read one. The real API, worker and PostgreSQL;
 * invented data only.
 */
const ACCOUNT = "Синтетичний поточний рахунок";
const SHOTS = process.env["WS_SHOT_DIR"];

async function toReview(world: World) {
  const { page } = world;
  await world.account({ kind: "current", name: ACCOUNT, balance: eur("500.00"), balanceDate: "2026-09-01" });
  await page.goto("/#/import");
  await page.locator('input[type="file"]').setInputFiles({
    name: "vypyska-synthetychna.csv",
    mimeType: "text/csv",
    buffer: csv([
      ["Дата", "Сума", "Опис", "Статус"],
      ["2026-10-01", "-12.40", "Пекарня «Вигадка»", "виконано"],
      ["2026-10-02", "", "Майстерня «Приклад»", "виконано"],
      ["2026-10-03", "-7.90", "Книгарня «Зразок»", "виконано"],
    ]),
  });
  const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
  await expect(next.first()).toBeEnabled({ timeout: 25_000 });
  await next.first().click();
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
  await chooseExisting(page, ACCOUNT);
  await passAccounts(page);
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
  await questionsLoaded(page);
}

const shot = async (world: World, name: string) => {
  if (SHOTS) await world.page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

test("IMP-05@main-flows FR 7: an amount typed for a row without one is applied and found in the transactions", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await toReview(world);
    await shot(world, "1-list");
    const type = page.getByRole("button", { name: /^Вписати, рядок / });
    await expect(type).toHaveCount(1);
    await type.click();
    const dialog = page.getByRole("dialog");
    const amount = dialog.getByRole("textbox", { name: "Сума" });
    // The field reformats on focus, so the whole value is selected by hand before typing over it.
    const typeAmount = async (value: string) => {
      await amount.click();
      await amount.press("Control+a");
      await amount.pressSequentially(value);
      await amount.blur();
    };
    await typeAmount("33,15");
    await shot(world, "2-dialog");
    // The server refuses a counterparty of more than 200 characters; what was typed stays.
    const counterparty = dialog.getByRole("textbox", { name: "Отримувач / платник" });
    await counterparty.fill("Майстерня Приклад ".repeat(12));
    await dialog.getByRole("button", { name: "Зберегти" }).click();
    await expect(dialog.getByText("Одне зі значень не прийнято", { exact: false })).toBeVisible();
    await shot(world, "3-refusal");
    await counterparty.fill("");
    await dialog.getByRole("button", { name: "Зберегти" }).click();
    await expect(dialog).toBeHidden({ timeout: 25_000 });
    await expect(page.getByRole("heading", { name: "Ви вписали вручну: 1" })).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.getByRole("table", { name: /^Рядки з помилкою/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Змінити, рядок / })).toBeFocused();
    await expect(page.getByText("2 рядки прочитано без сумнівів, 1 вписано вами.")).toBeVisible();
    await shot(world, "4-typed");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(world, "5-narrow");
    await page.setViewportSize({ width: 1280, height: 800 });
    await answerQuestions(page);
    await page.getByRole("button", { name: "Застосувати", exact: true }).click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` })).toBeVisible({
      timeout: 25_000,
    });
    await page.goto("/#/money/transactions");
    await expect(page.getByText(/33,15/).filter({ visible: true }).first()).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText("Майстерня Приклад").filter({ visible: true }).first()).toBeVisible();
  } finally {
    await world.close();
  }
});

test("IMP-05@main-flows FR 7: a typed field is returned to the read value", async ({ browser }) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await toReview(world);
    await page.getByRole("button", { name: "Відкрити файл" }).first().click();
    const original = page.getByRole("complementary", { name: "Оригінал файлу" });
    await original.getByRole("button", { name: "Вписати, рядок 2" }).click();
    const dialog = page.getByRole("dialog");
    const description = dialog.getByRole("textbox", { name: "Опис" });
    await expect(description).toHaveValue("Пекарня «Вигадка»");
    await description.fill("Сніданок");
    await dialog.getByRole("button", { name: "Зберегти" }).click();
    await expect(dialog).toBeHidden({ timeout: 25_000 });
    const list = page.getByRole("list", { name: /^Рядки, вписані вручну/ });
    await expect(list).toContainText("Сніданок", { timeout: 25_000 });
    await page.getByRole("button", { name: /^Повернути прочитане/ }).click();
    await expect(list).toHaveCount(0, { timeout: 25_000 });
    await original.getByRole("button", { name: "Вписати, рядок 2" }).click();
    await expect(description).toHaveValue("Пекарня «Вигадка»");
  } finally {
    await world.close();
  }
});

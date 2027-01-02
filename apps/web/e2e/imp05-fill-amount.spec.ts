import type { Browser } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { answerQuestions, chooseExisting, passAccounts, questionsLoaded } from "./acc-poc-support.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { BRAND_NAME } from "../../../packages/i18n/src/brand.generated.ts";

/**
 * IMP-05@main-flows FR 10–12 in a real browser: empty amounts are filled from another column in a chosen currency,
 * applied and found in «Транзакції»; a filled choice is returned to the empty amounts. The real API, worker and
 * PostgreSQL; invented data only.
 */
const ACCOUNT = "Синтетичний поточний рахунок";
const SHOTS = process.env["WS_SHOT_DIR"];
const COLUMN = "Разом за випискою";

/** The pictures are taken at twice the pixels. */
const sharp = (browser: Browser): Browser =>
  SHOTS
    ? ({
        newContext: (o: Parameters<Browser["newContext"]>[0]) =>
          browser.newContext({ ...o, deviceScaleFactor: 2 }),
      } as Browser)
    : browser;

async function toReview(world: World) {
  await world.account({ kind: "current", name: ACCOUNT, balance: eur("500.00"), balanceDate: "2026-09-01" });
  await upload(world);
}

/** The statement uploaded and taken to «Перевірка». */
async function upload(world: World) {
  const { page } = world;
  await page.goto("/#/import");
  await page.locator('input[type="file"]').setInputFiles({
    name: "vypyska-synthetychna.csv",
    mimeType: "text/csv",
    // «Курс» and «Залишок» take their roles, so the column of converted amounts has none and may be chosen.
    buffer: csv([
      ["Дата", "Сума", "Опис", COLUMN, "Курс", "Залишок"],
      ["2026-10-01", "-12.40", "Пекарня «Вигадка»", "-530.70", "42.80", "487.60"],
      ["2026-10-02", "", "Майстерня «Приклад»", "-905.20", "", "487.60"],
      ["2026-10-03", "-7.90", "Книгарня «Зразок»", "-338.10", "42.80", "479.70"],
      ["2026-10-04", "", "Кавʼярня «Умовна»", "-207.55", "", "479.70"],
      ["2026-10-05", "-33.00", "Аптека «Пробна»", "-1412.40", "42.80", "446.70"],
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
  if (SHOTS) await world.page.screenshot({ path: `${SHOTS}/${name}.png` });
};

/** The column and the currency, both chosen by the person; waits for the preview. */
async function choose(world: World, code: string) {
  const { page } = world;
  const dialog = page.getByRole("dialog");
  const column = dialog.getByRole("radio", { name: new RegExp(COLUMN) });
  if (!(await column.isChecked())) await column.click();
  await dialog.getByRole("button", { name: /^Валюта сум у колонці/ }).click();
  await page.getByRole("option", { name: new RegExp(`· ${code} ·`) }).click();
  await expect(dialog.getByText("Заповниться рядків: 2")).toBeVisible({ timeout: 25_000 });
  return dialog;
}

test("IMP-05@main-flows FR 10: empty amounts filled from another column are applied in the chosen currency", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(sharp(browser));
  try {
    const { page } = world;
    await toReview(world);
    const action = page.getByRole("button", { name: "Заповнити з іншої колонки" });
    await expect(action).toBeVisible({ timeout: 25_000 });
    await shot(world, "1-question");
    await action.click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Заповнити" });
    await expect(dialog.getByRole("radio", { name: new RegExp(COLUMN) })).not.toBeChecked();
    await expect(confirm).toHaveAttribute("aria-disabled", "true");
    await choose(world, "EUR");
    await expect(dialog.getByRole("list", { name: "Приклади заповнених рядків" })).toContainText("905,20");
    await shot(world, "2-dialog");
    await choose(world, "UAH");
    await expect(dialog.getByRole("list", { name: "Приклади заповнених рядків" })).toContainText("₴");

    // The account holds euros only: the hryvnia is added by the person's own tick.
    const add = dialog.getByRole("checkbox", { name: "+ додати ще валюту UAH" });
    await expect(add).not.toBeChecked();
    await expect(confirm).toHaveAttribute("aria-disabled", "true");
    await expect(dialog.getByText(`На рахунку «${ACCOUNT}» немає валюти UAH.`)).toBeVisible();
    await shot(world, "3-no-currency");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(world, "5-narrow");
    await page.setViewportSize({ width: 1280, height: 800 });
    await add.check();
    await confirm.click();
    await expect(dialog).toBeHidden({ timeout: 25_000 });

    const heading = page.getByRole("heading", { name: "Заповнено з іншої колонки: 2" });
    await expect(heading).toBeFocused({ timeout: 25_000 });
    const list = page.getByRole("list", { name: /^Заповнені рядки/ });
    await expect(list).toContainText(`з колонки «${COLUMN}»`);
    await expect(list).toContainText("Майстерня «Приклад»");
    await expect(page.getByRole("table", { name: /^Рядки з помилкою/ })).toHaveCount(0);
    // The column prints no direction, so the step asks about the sign of the filled rows.
    await expect(page.getByRole("radio", { name: /Перевернути знак/ })).toBeVisible();
    // Tall enough for the whole step: a full-page picture would lay the step's own bottom bar over the rows.
    await page.setViewportSize({ width: 1280, height: 1100 });
    await shot(world, "4-filled");
    await answerQuestions(page);
    await page.getByRole("button", { name: "Застосувати", exact: true }).click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` })).toBeVisible({
      timeout: 25_000,
    });
    await page.goto("/#/money/transactions");
    await expect(
      page
        .getByText(/905,20\s*₴/)
        .filter({ visible: true })
        .first(),
    ).toBeVisible({ timeout: 25_000 });
  } finally {
    await world.close();
  }
});

test("IMP-05@main-flows FR 12: the empty amounts are returned", async ({ browser }) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await toReview(world);
    const action = page.getByRole("button", { name: "Заповнити з іншої колонки" });
    await action.click();
    const dialog = await choose(world, "EUR");
    await dialog.getByRole("button", { name: "Заповнити" }).click();
    await expect(dialog).toBeHidden({ timeout: 25_000 });
    await expect(page.getByRole("heading", { name: "Заповнено з іншої колонки: 2" })).toBeVisible({
      timeout: 25_000,
    });
    await page.getByRole("button", { name: "Повернути порожні суми" }).click();
    await expect(page.getByRole("heading", { name: /^Заповнено з іншої колонки/ })).toHaveCount(0, {
      timeout: 25_000,
    });
    await expect(page.getByRole("button", { name: /^Вписати, рядок / })).toHaveCount(2);
    await expect(action).toBeVisible({ timeout: 25_000 });
  } finally {
    await world.close();
  }
});

/** Fills the empty amounts in `code`, adding the currency to the account when it lacks it. */
async function fill(world: World, code: string) {
  const { page } = world;
  await page.getByRole("button", { name: "Заповнити з іншої колонки" }).click();
  const dialog = await choose(world, code);
  const add = dialog.getByRole("checkbox", { name: `+ додати ще валюту ${code}` });
  if (await add.isVisible()) await add.check();
  await dialog.getByRole("button", { name: "Заповнити" }).click();
  await expect(dialog).toBeHidden({ timeout: 25_000 });
  await expect(page.getByRole("heading", { name: "Заповнено з іншої колонки: 2" })).toBeVisible({
    timeout: 25_000,
  });
}

async function apply(world: World) {
  const { page } = world;
  await answerQuestions(page);
  await page.getByRole("button", { name: "Застосувати", exact: true }).click();
  await expect(page.getByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` })).toBeVisible({
    timeout: 25_000,
  });
}

test("IMP-05@main-flows FR 12, AC13: the same file in another currency — one held row is imported anyway", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(sharp(browser));
  try {
    const { page } = world;
    await toReview(world);
    await fill(world, "UAH");
    await apply(world);

    await upload(world);
    await fill(world, "EUR");
    // Tall enough for the whole step: the step's own bottom bar must not lie over the card.
    await page.setViewportSize({ width: 1280, height: 1600 });
    const list = page.getByRole("list", { name: /^Заповнені рядки/ });
    const anyway = page.getByRole("button", { name: "Імпортувати все одно: рядок 5" });
    await expect(anyway).toBeVisible({ timeout: 25_000 });
    await expect(list).toContainText("Можливий повтор");
    await expect(list.getByText(/Уже записано: .*207,55/)).toBeVisible();
    await expect(page.getByText(/Рядки із заповненою сумою можна імпортувати окремо/)).toBeVisible();
    const card = page.locator("section", { has: list });
    await card.scrollIntoViewIfNeeded();
    await shot(world, "held");
    await page.getByRole("button", { name: "Порівняти пари" }).click();
    const compare = page.getByRole("region", { name: "Порівняння пар" });
    await expect(compare.locator('[data-diff="true"]').first()).toBeVisible({ timeout: 25_000 });
    // The row's amount is the filled one, marked beside the recorded one in another currency.
    await expect(compare.locator('[data-diff="true"]', { hasText: /207,55\s*€/ })).toHaveCount(1);
    await compare.scrollIntoViewIfNeeded();
    await shot(world, "compare");
    await compare.getByRole("button", { name: "Закрити" }).click();

    await anyway.click();
    const skip = page.getByRole("button", { name: "Пропустити: рядок 5" });
    await expect(skip).toBeFocused({ timeout: 25_000 });
    await expect(list).toContainText("Буде записано");
    await card.scrollIntoViewIfNeeded();
    await shot(world, "consented");
    await apply(world);

    await page.goto("/#/money/transactions");
    const shown = (re: RegExp) => page.getByText(re).filter({ visible: true });
    await expect(shown(/207,55\s*€/)).toHaveCount(1, { timeout: 25_000 });
    await expect(shown(/207,55\s*₴/)).toHaveCount(1);
    await expect(shown(/905,20\s*₴/)).toHaveCount(1);
    await expect(shown(/905,20\s*€/)).toHaveCount(0);
  } finally {
    await world.close();
  }
});

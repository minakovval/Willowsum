import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { answerQuestions, chooseExisting, passAccounts, questionsLoaded } from "./acc-poc-support.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { BRAND_NAME } from "../../../packages/i18n/src/brand.generated.ts";

/**
 * IMP-08@poc AC11 in a real browser: a person uploads a statement, reads the recognition and applies it, and the
 * transactions of the file are in the account. The real API, worker role and PostgreSQL; the file is synthetic.
 */
test("IMP-08@poc AC11: a file is uploaded, its recognition reviewed and applied — its transactions are in the account (FLW-10@poc FR 1, FR 3, FR 4)", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const accountId = await world.account({
      kind: "current",
      name: "Синтетичний поточний",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles({
      name: "vypyska.csv",
      mimeType: "text/csv",
      buffer: csv(),
    });
    await expect(page.getByText("vypyska.csv").first()).toBeVisible({ timeout: 25_000 });
    // IMP-08@main-flows FR 3, FR 7: «Файли» asks no account; the file that names none is bound on «Рахунки».
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await expect(next.first()).toBeEnabled({ timeout: 25_000 });
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await chooseExisting(page, "Синтетичний поточний");
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    // The file has no totals to check the rows against: the person confirms that mark before applying.
    await answerQuestions(page);
    await page.getByRole("button", { name: "Застосувати", exact: true }).click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` })).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.getByRole("button", { name: /^Транзакцій записано: / })).toBeVisible({
      timeout: 25_000,
    });
    const list = await world.api<{ items: { description: string | null }[] }>(
      "GET",
      `/v1/transactions?filter=accountId.eq:${accountId}`,
    );
    expect(list.items).toHaveLength(2);
    const names = list.items.map((t) => t.description ?? "");
    expect(names.some((n) => n.includes("Синтетика"))).toBe(true);
    expect(names.some((n) => n.includes("Вигадка"))).toBe(true);
  } finally {
    await world.close();
  }
});

/**
 * IMP-08@poc AC10 in a real browser: a statement row the bank marked «Невдала» creates no transaction and the result
 * counts it apart, not in «Створено»; the row with «В обробці» is applied. The real API and PostgreSQL; synthetic file.
 */
test("IMP-08@poc AC10: a row the bank marked «Невдала» creates no transaction and is counted apart in the result", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const accountId = await world.account({
      kind: "current",
      name: "Синтетичний поточний",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles({
      name: "vypyska-status.csv",
      mimeType: "text/csv",
      buffer: csv([
        ["Дата", "Сума", "Опис", "Статус"],
        ["2026-10-01", "-120.50", "Кав'ярня «Синтетика»", "виконано"],
        ["2026-10-02", "2500.00", "Зарплата ТОВ «Вигадка»", "в обробці"],
        ["2026-10-03", "-45.00", "Невдалий платіж «Вигадка-2»", "невдала"],
      ]),
    });
    await expect(page.getByText("vypyska-status.csv").first()).toBeVisible({ timeout: 25_000 });
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await expect(next.first()).toBeEnabled({ timeout: 25_000 });
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await chooseExisting(page, "Синтетичний поточний");
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    // The file has no totals to check the rows against: the person confirms that mark before applying.
    await answerQuestions(page);
    await page.getByRole("button", { name: "Застосувати", exact: true }).click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` })).toBeVisible({
      timeout: 25_000,
    });
    const tiles = page.getByRole("list", { name: "Підсумок імпорту" });
    const tile = (label: string) => tiles.getByText(label, { exact: true }).locator("xpath=..");
    await expect(page.getByRole("button", { name: /^Транзакцій записано: 2(,|$)/ })).toBeVisible();
    await expect(tile("Невдалих, не створено")).toContainText("1");
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp08-result-failed-1280.png" });
    const list = await world.api<{ items: { description: string | null }[] }>(
      "GET",
      `/v1/transactions?filter=accountId.eq:${accountId}`,
    );
    expect(list.items).toHaveLength(2);
    expect(list.items.some((t) => (t.description ?? "").includes("Невдалий"))).toBe(false);
  } finally {
    await world.close();
  }
});

/** Tab until `target` has the focus (at most 60 presses), and the focus is drawn: an outline or a shadow. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(target).toBeFocused();
  const drawn = await target.evaluate((el) => {
    const s = getComputedStyle(el);
    return (s.outlineStyle !== "none" && !/^0(px)?$/.test(s.outlineWidth)) || s.boxShadow !== "none";
  });
  expect(drawn, "the focus is visible").toBe(true);
}

test("IMP-08@poc AC9: upload, review and apply are done with the keyboard alone, the focus always visible", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Синтетичний поточний",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await page.goto("/#/import");
    // The file chooser of the system cannot be driven by keys in a test; the choice of the file is the one scripted step.
    await page.locator('input[type="file"]').setInputFiles({
      name: "vypyska.csv",
      mimeType: "text/csv",
      // IMP-05@main-flows FR 4: the file has no balance question any more («залишок не перевірявся» is a fact on the
      // card), so the one question of the review is the row with a wrong date.
      buffer: csv([
        ["Дата", "Сума", "Опис"],
        ["2026-10-01", "-120.50", "Кав'ярня «Синтетика»"],
        ["2026-10-02", "2500.00", "Зарплата ТОВ «Вигадка»"],
        ["2026-13-45", "-45.00", "Рядок з помилкою дати"],
      ]),
    });
    await expect(page.getByText("vypyska.csv").first()).toBeVisible({ timeout: 25_000 });
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await expect(next).not.toHaveAttribute("aria-disabled", "true", { timeout: 25_000 });
    await tabTo(page, next);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    // IMP-08@main-flows FR 7: the file names no account; «Це мій наявний» and the account, each by keyboard.
    const decision = page.getByRole("combobox", { name: /Що зробити з рахунком/ });
    await expect(decision).toHaveValue("create", { timeout: 25_000 });
    await tabTo(page, decision);
    await page.keyboard.press("ArrowDown");
    await expect(decision).toHaveValue("existing", { timeout: 25_000 });
    const existing = page.getByRole("combobox", { name: /Наявний рахунок для/ });
    await tabTo(page, existing);
    await page.keyboard.press("ArrowDown");
    await expect(existing).not.toHaveValue("", { timeout: 25_000 });
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    // The row with the wrong date: «Пропустити ці рядки» (a button), then «Застосувати», each reached by Tab.
    await questionsLoaded(page);
    await tabTo(page, page.getByRole("button", { name: "Пропустити ці рядки" }));
    await page.keyboard.press("Enter");
    // The confirmation, reached and pressed by keyboard too.
    const confirm = page.getByRole("dialog").getByRole("button", { name: "Пропустити" });
    await tabTo(page, confirm);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 25_000 });
    const apply = page.getByRole("button", { name: "Застосувати", exact: true });
    await expect(apply).toBeEnabled({ timeout: 25_000 });
    await tabTo(page, apply);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` })).toBeVisible({
      timeout: 25_000,
    });
  } finally {
    await world.close();
  }
});

test("IMP-08@poc FR 4, AC2, AC15 (the pane in a real browser): at 1280 px the original takes all but the right panel of 400 px, at 100 % on «1 / N», and the open row is marked in it", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Синтетичний поточний з довгою назвою для перевірки переносу тексту",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    const long = "Дуже довгий опис операції без пробілів і з пробілами ".repeat(3);
    const rows = [
      ["Дата", "Сума", "Опис"],
      ...Array.from({ length: 60 }, (_, i) => [
        `2026-10-${String((i % 28) + 1).padStart(2, "0")}`,
        `-${(i + 1).toFixed(2)}`,
        i === 1 ? long : `Кав'ярня «Синтетика» ${i + 1}`,
      ]).map((r, i) => (i === 4 ? ["2026-13-45", r[1]!, r[2]!] : r)), // IMP-05@main-flows FR 4: a wrong date is the question the original opens from
    ];
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles({
      name: "vypyska-z-dovhoiu-nazvoiu-faylu-dlia-perevirky-perenosu.csv",
      mimeType: "text/csv",
      buffer: csv(rows),
    });
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await expect(next.first()).toBeEnabled({ timeout: 25_000 });
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await chooseExisting(page, "Синтетичний поточний з довгою назвою для перевірки переносу тексту");
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    // G16: the original opens from a question, in the place beside the questions.
    await questionsLoaded(page);
    await page
      .getByRole("button", { name: /^Відкрити файл/ })
      .first()
      .click();
    const pane = page.locator(".imp-orig");
    await expect(pane).toBeVisible({ timeout: 25_000 });
    await expect(pane.getByText("100 %")).toBeVisible();
    await expect(pane.getByRole("table").getByText("Кав'ярня «Синтетика» 5", { exact: true })).toBeVisible();
    const [aside, o] = await Promise.all([
      page.getByLabel("Оригінал файлу").boundingBox(),
      pane.boundingBox(),
    ]);
    expect(o!.x + o!.width).toBeLessThanOrEqual(aside!.x + aside!.width + 1);
    expect(o!.width).toBeGreaterThan(400);
    // No sideways scroll of the page, the long cell wraps inside the grid.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp08-original-1280.png" });
  } finally {
    await world.close();
  }
});

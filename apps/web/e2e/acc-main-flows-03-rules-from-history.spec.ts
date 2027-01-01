import { expect, test } from "./fixtures.ts";
import { ownerQuery } from "../../api/test/e2e-support.ts";
import { World, eur } from "./world.ts";
import { mainFlowsFiles, type MainFlowsFiles } from "./main-flows-files.ts";

/**
 * Acceptance scenario 3 of the release card `main-flows` (G20 part 3): «Правила з вашої історії» (BUD-21@main-flows
 * FR 8–13): the confident rules are ticked and «Прийняти N правил» saves them, the past transactions without a category
 * are sorted by the accepted rules, «Відмінити» takes it back, and an unsure rule the person did not accept asks in
 * «До розбору» about the category the person chose (FR 13, AC18). The invented file `category-breakdown.csv`
 * (`tools/synthetic/main-flows.ts`) reaches the screen through «Завантажити файл історії» of «Правила категорій»: that
 * is the only way the product starts a derivation today (the import of a table does not, see the PR body). Chromium
 * at 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const FILE = "category-breakdown.csv";
const MERCHANT = "Synthetic Employer payroll";
/** The unsure merchant of FR 13: 12 of 26 past purchases «Розваги», 9 «Дім», 5 «Подарунки» (AC18 in synthetic names). */
const UNSURE = "Synthetic Electronics Store";
const UNSURE_HISTORY: readonly [string, number][] = [
  ["Розваги", 12],
  ["Дім", 9],
  ["Подарунки", 5],
];

/**
 * The past purchases of `UNSURE` with the category source «з файлу», the categories alternating in time (a run of one
 * category at the end would be a change of habit, FR 5), and one new purchase waiting in «До розбору». Set as the owner:
 * what the import of a table with categories and of a later statement do (the history file of «Правила категорій» makes
 * no transactions).
 */
async function unsureMerchant(world: World, account: string): Promise<string> {
  const household = await world.householdId();
  const total = UNSURE_HISTORY.reduce((n, [, c]) => n + c, 0);
  const turns = UNSURE_HISTORY.flatMap(([name, n]) =>
    Array.from({ length: n }, (_, k) => ({ name, at: ((k + 0.5) * total) / n })),
  )
    .sort((x, y) => x.at - y.at || (x.name < y.name ? -1 : 1))
    .map((t) => t.name);
  for (const [k, name] of turns.entries()) {
    const id = await world.transaction(
      account,
      `-${20 + k}.00`,
      `2026-${String(1 + Math.floor(k / 28)).padStart(2, "0")}-${String(1 + (k % 28)).padStart(2, "0")}`,
      null,
      UNSURE,
    );
    await ownerQuery(
      world.databaseUrl,
      `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
       VALUES ($1, $2, $3, 'file')
       ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = $3, source = 'file'`,
      [household, id, await world.categoryId(name)],
    );
  }
  const fresh = await world.transaction(account, "-2499.00", "2026-12-01", null, UNSURE);
  await ownerQuery(
    world.databaseUrl,
    `INSERT INTO categorization.transaction_categories (household_id, transaction_id, category_id, source)
     VALUES ($1, $2, $3, 'dictionary')
     ON CONFLICT (household_id, transaction_id) DO UPDATE SET category_id = $3, source = 'dictionary'`,
    [household, fresh, await world.categoryId("Розваги")],
  );
  await ownerQuery(
    world.databaseUrl,
    `UPDATE transactions.transactions SET review = 'queued' WHERE household_id = $1 AND id = $2`,
    [household, fresh],
  );
  return fresh;
}

/** «Правила категорій» → «Завантажити файл історії» → «Підтвердити і вивести правила» → «Правила з вашої історії». */
async function openRulesFromHistory(world: World, data: MainFlowsFiles): Promise<void> {
  const { page } = world;
  await page.goto("/#/money/transactions/rules/suggestions");
  await page.getByRole("button", { name: "Завантажити файл історії" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Завантажити файл історії" });
  await dialog
    .locator('input[type="file"]')
    .setInputFiles({ name: FILE, mimeType: "text/csv", buffer: data.read(FILE) });
  await page.getByRole("button", { name: "Підтвердити і вивести правила" }).click();
  await page.getByRole("link", { name: "Правила з вашої історії" }).click();
  await expect(page.getByRole("heading", { name: "Правила з вашої історії" })).toBeVisible({
    timeout: 40_000,
  });
}

test("BUD-21@main-flows scenario 3: «Правила з вашої історії» has the confident rules ticked and «Прийняти N правил» saves them", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const { page } = world;
    await openRulesFromHistory(world, data);
    await expect(page.getByText("Позначено 1 з 1", { exact: true })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /^Вибрати пропозицію/ })).toBeChecked();
    const accept = page.getByRole("button", { name: /^Прийняти \d+ правил/ });
    await expect(accept).toBeVisible();
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/acc-main-flows-03-rules-from-history-1280.png",
    });
  } finally {
    await world.close();
    data.remove();
  }
});

test("BUD-21@main-flows scenario 3: after the rules are accepted the past transactions without a category are sorted, «Відмінити» takes it back, an unsure rule asks in «До розбору»", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const { page } = world;
    const account = await world.account({
      kind: "current",
      name: "Мій рахунок",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    for (const day of ["10", "11", "12"])
      await world.transaction(account, "-15.00", `2026-11-${day}`, null, MERCHANT);
    await openRulesFromHistory(world, data);
    await expect(page.getByText(/Транзакцій без категорії:\s3;.*до\s3\sз\sних/)).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole("button", { name: /^Прийняти \d+ правил/ }).click();
    const accepted = page.getByRole("status").filter({ hasText: /Прийнято правил:\s1\./ });
    await expect(accepted).toContainText(/Категорію отримали транзакції:\s3\./, { timeout: 40_000 });
    const salary = await world.categoryId("Зарплата");
    await expect
      .poll(
        async () =>
          (await world.api<{ count: number }>("GET", `/v1/transactions?filter=category.eq:${salary}`)).count,
      )
      .toBe(3);
    await accepted.getByRole("button", { name: "Відмінити" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: /Прийняття відмінено, правил прибрано:\s1\./ }),
    ).toBeVisible({
      timeout: 40_000,
    });
    await expect
      .poll(
        async () =>
          (await world.api<{ count: number }>("GET", `/v1/transactions?filter=category.eq:${salary}`)).count,
      )
      .toBe(0);

    // FR 13, AC18: the unsure rule was not accepted, so it is no rule; a new purchase of its merchant waits in «До розбору»
    // with «Розваги». Another category put on it makes the rule by itself and no question is asked; «Відмінити» takes
    // both back, and after «Підтвердити» of the proposal the question under the row asks about it with «в 12 з 26».
    await unsureMerchant(world, account);
    await page.goto("/#/money/transactions/review");
    await page.getByText("По одній").click();
    await expect(page.getByRole("region", { name: UNSURE })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Змінити категорію" }).click();
    const dialog = page.getByRole("dialog", { name: "Змінити категорію" });
    await dialog.locator("button[aria-haspopup]").first().click();
    await page
      .getByRole("option", { name: /^Дім(\s|$)/ })
      .first()
      .click();
    const question = page.getByRole("region", { name: "Питання про правило" });
    const toast = page.locator(".ws-toast").filter({ hasText: "Створено правило" });
    await expect(toast).toContainText(`Створено правило: ${UNSURE} → Дім`);
    await expect(question).toHaveCount(0);
    await toast.getByRole("button", { name: "Відмінити" }).click();
    const unsureRules = async () =>
      (
        await world.api<{ items: { conditions: { value?: string }[] }[] }>("GET", "/v1/category-rules")
      ).items.filter((r) => r.conditions.some((c) => c.value === UNSURE)).length;
    await expect.poll(unsureRules).toBe(0);
    await page.getByRole("button", { name: "Підтвердити", exact: true }).click();
    await expect(question).toBeVisible({ timeout: 10_000 });
    await expect(question).toContainText(`Ставити «Розваги» для ${UNSURE} завжди?`);
    await expect(question).toContainText(/в\s12\sз\s26\sминулих покупок/);
    await question.getByRole("button", { name: "Створити правило" }).click();
    await expect(question.getByRole("status")).toHaveText(`Правило створено: ${UNSURE} → Розваги.`);
    const rules = await world.api<{ items: { categoryId: string; conditions: { value?: string }[] }[] }>(
      "GET",
      "/v1/category-rules",
    );
    const fun = await world.categoryId("Розваги");
    expect(rules.items.filter((r) => r.conditions.some((c) => c.value === UNSURE))).toEqual([
      expect.objectContaining({ categoryId: fun }),
    ]);
    // Only «До розбору» asks: the list «Транзакції» has no such question.
    await page.goto("/#/money/transactions");
    await expect(page.getByText(UNSURE).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("region", { name: "Питання про правило" })).toHaveCount(0);
  } finally {
    await world.close();
    data.remove();
  }
});

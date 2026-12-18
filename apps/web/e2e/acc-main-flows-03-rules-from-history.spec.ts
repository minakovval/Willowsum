import { expect, test } from "./fixtures.ts";
import { World, eur } from "./world.ts";
import { mainFlowsFiles, type MainFlowsFiles } from "./main-flows-files.ts";

/**
 * Acceptance scenario 3 of the release card `main-flows` (G20 part 3): «Правила з вашої історії» (BUD-21@main-flows
 * FR 8–13): the confident rules are ticked and «Прийняти N правил» saves them, the past transactions without a category
 * are sorted by the accepted rules, «Відмінити» takes it back. The invented file `category-breakdown.csv`
 * (`tools/synthetic/main-flows.ts`) reaches the screen through «Завантажити файл історії» of «Правила категорій»: that
 * is the only way the product starts a derivation today (the import of a table does not, see the PR body). Chromium
 * at 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const FILE = "category-breakdown.csv";
const MERCHANT = "Synthetic Employer payroll";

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

test("BUD-21@main-flows scenario 3: after the rules are accepted the past transactions without a category are sorted, «Відмінити» takes it back", async ({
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
  } finally {
    await world.close();
    data.remove();
  }
});

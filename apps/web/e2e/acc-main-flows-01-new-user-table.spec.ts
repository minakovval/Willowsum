import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { answerQuestions, questionsLoaded } from "./acc-poc-support.ts";
import { mainFlowsFiles, type MainFlowsFiles } from "./main-flows-files.ts";
import { addFiles, createAccounts, toAccountsStep } from "./main-flows-support.ts";

/**
 * Acceptance scenario 1 of the release card `main-flows` (G20 part 3): «Новий користувач, таблиця з розбором (С1)» —
 * a space with no accounts: «Додати дані з файлів» → «Файли» → «Рахунки» (created) → «Категорії» → «Перевірка» →
 * «Застосувати» → «Готово» with the numbers, no precondition (FLW-10@main-flows FR 1–6, IMP-08@main-flows AC20). The
 * invented file `account-column.csv` (`tools/synthetic/main-flows.ts`; its `truth.json` gives the expected numbers).
 * «Категорії» needs a table with the person's categories (`category-breakdown.csv`): FR 3 is its own test.
 * One space for the walk, the tests run in order. Chromium at 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const FILE = "account-column.csv";
const CATEGORY_FILE = "category-breakdown.csv";

test.describe.serial("scenario 1: a new person, a table with the account column", () => {
  let data: MainFlowsFiles;
  let world: World;

  test.beforeAll(async ({ browser }) => {
    data = mainFlowsFiles();
    world = await World.create(browser);
  });
  test.afterAll(async () => {
    await world?.close();
    data?.remove();
  });

  const count = async (): Promise<number> =>
    (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
  const accounts = async () =>
    (await world.api<{ items: { id: string; name: string }[] }>("GET", "/v1/accounts")).items;

  test("FLW-10@main-flows FR 1: «Файли» takes a table in a space without accounts, reads it and lets «Далі» go on — nothing is asked first", async () => {
    test.setTimeout(90_000);
    const { page } = world;
    expect(await accounts()).toHaveLength(0);
    await addFiles(page, data, [FILE]);
    await expect(page.getByText(new RegExp(`${data.entry(FILE).rowCount}\\s+транзакцій`))).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.getByText(/Готових: 1 · потребує відповіді: 0/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Далі: рахунки/ })).toBeEnabled();
    expect(await count()).toBe(0);
  });

  test("FLW-10@main-flows FR 2: «Рахунки» lists the accounts of the file with a decision each, «Створити рахунок» creates them", async () => {
    test.setTimeout(90_000);
    const { page } = world;
    const truth = data.entry(FILE);
    await toAccountsStep(page);
    for (const a of truth.accounts) await expect(page.getByText(a.name).first()).toBeVisible();
    await createAccounts(page, truth.accounts.length);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
  });

  test("FLW-10@main-flows FR 4: «Перевірка» shows only the questions and writes nothing until «Застосувати»", async () => {
    test.setTimeout(90_000);
    const { page } = world;
    await questionsLoaded(page);
    await expect(page.getByRole("button", { name: "Застосувати", exact: true })).toBeVisible();
    expect(await count()).toBe(0);
    expect(await accounts()).toHaveLength(0);
  });

  test("FLW-10@main-flows FR 5, IMP-08@main-flows AC20: «Застосувати» writes the accounts and the transactions in one go, and the transactions are in their accounts", async () => {
    test.setTimeout(120_000);
    const { page } = world;
    const truth = data.entry(FILE);
    await answerQuestions(page);
    const apply = page.getByRole("button", { name: "Застосувати", exact: true });
    await expect(apply).toBeEnabled({ timeout: 25_000 });
    await apply.click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
    await expect(page.getByRole("region", { name: /^Транзакцій записано: / })).toBeVisible({
      timeout: 40_000,
    });
    expect(await count()).toBe(truth.rowCount);
    const byName = new Map((await accounts()).map((a) => [a.name, a.id]));
    for (const a of truth.accounts) {
      const id = byName.get(a.name);
      expect(id, `the account ${a.name} is created`).toBeDefined();
      const rows = await world.api<{ count: number }>("GET", `/v1/transactions?filter=accountId.eq:${id}`);
      expect(rows.count).toBe(a.rows);
    }
  });

  test("FLW-10@main-flows FR 6: «Готово» opens by itself with the tiles, «Лишилось вирішити» and «Скасувати імпорт»", async () => {
    test.setTimeout(60_000);
    const { page } = world;
    const truth = data.entry(FILE);
    const written = page.getByRole("region", { name: /^Транзакцій записано: / });
    expect(((await written.getAttribute("aria-label")) ?? "").replace(/\s/g, "")).toBe(
      `Транзакційзаписано:${truth.rowCount}`,
    );
    await expect(page.getByRole("button", { name: /^Рахунків створено/ })).toContainText(
      String(truth.accounts.length),
    );
    await expect(page.getByText(/Лишилось вирішити/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Скасувати імпорт" })).toBeVisible();
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/acc-main-flows-01-done-1280.png" });
  });

  test("FLW-10@main-flows FR 3: a table with the person's categories gets the step «Категорії» between «Рахунки» and «Перевірка»", async ({
    browser,
  }) => {
    test.fixme(
      true,
      "FLW-10@main-flows FR 3: the step «Категорії» has no screen yet (G15: only the server part is on main); «Файли» asks the history question instead",
    );
    test.setTimeout(90_000);
    const own = await World.create(browser);
    try {
      await addFiles(own.page, data, [CATEGORY_FILE]);
      await expect(own.page.getByRole("listitem").filter({ hasText: "Категорії" })).toBeVisible();
    } finally {
      await own.close();
    }
  });
});

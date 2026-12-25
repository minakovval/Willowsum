import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { answerQuestions, questionsLoaded } from "./acc-poc-support.ts";
import { mainFlowsFiles, type MainFlowsFiles } from "./main-flows-files.ts";
import { addFiles, chooseCurrencies, createAccounts, toAccountsStep } from "./main-flows-support.ts";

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
    await expect(page.getByRole("button", { name: /^Транзакцій записано: / })).toBeVisible({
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
    const written = page.getByRole("button", { name: /^Транзакцій записано: / });
    // The tile name also carries the period after the number; only the number is compared here.
    expect(((await written.getAttribute("aria-label")) ?? "").replace(/\s/g, "").replace(/,\d.*$/, "")).toBe(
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

/**
 * The owner's defect of scenario 1 (IMP-08@main-flows FR 3, FR 8, AC29, AC30): a table with categories and no account
 * column, in a space that already has an account. «Файли» asks no account — the file is «Готовий» and «Далі: рахунки»
 * is open; «Рахунки» has the file's one row with «Створити рахунок» (no account fits it); «Застосувати» writes it.
 */
test("IMP-08@main-flows FR 3, AC30: a table without an account column is ready on «Файли» in a space with an account, and «Рахунки» creates its account", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Синтетичний наявний",
      balance: eur("0.00"),
      balanceDate: "2024-01-01",
    });
    const truth = data.entry(CATEGORY_FILE);
    await addFiles(page, data, [CATEGORY_FILE]);
    await expect(page.getByText("Готовий", { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText(/Готових: 1 · потребує відповіді: 0 · розбирається: 0/)).toBeVisible();
    await expect(page.getByText("Потрібна відповідь")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: /Рахунок для файлу/ })).toHaveCount(0);
    await expect(page.getByText(/Оберіть рахунок/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Далі: рахунки/ })).toBeEnabled();
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/acc-main-flows-01-files-1280.png",
    });

    await toAccountsStep(page);
    const decisions = page.getByRole("combobox", { name: /Що зробити з рахунком/ });
    await expect(decisions).toHaveCount(1);
    await expect(decisions).toHaveValue("create");
    await chooseCurrencies(page, 1);
    await expect(page.getByText("Буде створено рахунків: 1")).toBeVisible({ timeout: 25_000 });
    const before = (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
    await page.getByRole("button", { name: /^Далі: (категорії|перевірка)/ }).click();
    // FLW-10@main-flows FR 3: a table with categories passes «Категорії»; with no question left its button is «Застосувати».
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/categories$/, { timeout: 25_000 });
    const onward = page.getByRole("button", { name: /^(Далі: перевірка|Застосувати)$/ });
    await expect(onward).toBeEnabled({ timeout: 25_000 });
    await onward.click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/(review|result)$/, { timeout: 25_000 });
    if (page.url().endsWith("/review")) {
      await answerQuestions(page);
      const apply = page.getByRole("button", { name: "Застосувати", exact: true });
      await expect(apply).toBeEnabled({ timeout: 25_000 });
      await apply.click();
    }
    await expect(page.getByRole("button", { name: /^Транзакцій записано: / })).toBeVisible({
      timeout: 40_000,
    });
    expect((await world.api<{ count: number }>("GET", "/v1/transactions")).count).toBe(
      before + truth.rowCount,
    );
    const items = (await world.api<{ items: { name: string }[] }>("GET", "/v1/accounts")).items;
    expect(items).toHaveLength(2);
  } finally {
    await world.close();
    data.remove();
  }
});

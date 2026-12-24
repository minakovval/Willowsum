import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { apply } from "./acc-poc-support.ts";
import { mainFlowsFiles, type MainFlowsFiles } from "./main-flows-files.ts";
import { addFiles, chooseCurrencies, createAccounts, toAccountsStep } from "./main-flows-support.ts";

/**
 * Acceptance scenario 2 of the release card `main-flows` (G20 part 3): «Один файл з усіма рахунками (С2)» — the account
 * column, the sheets and the accounts as columns: the step «Рахунки» has a row per account of the file, one batch, and
 * each account has its own numbers (IMP-15@main-flows, IMP-08@main-flows). The invented files of
 * `tools/synthetic/main-flows.ts`; its `truth.json` gives the expected numbers, never what the product shows. A new
 * space for every test. Chromium at 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

interface Batch {
  readonly id: string;
}
const batches = (world: World) =>
  world.api<{ items: Batch[] }>("GET", "/v1/import/history").then((r) => r.items);

async function walk(world: World, data: MainFlowsFiles, file: string): Promise<void> {
  const { page } = world;
  const truth = data.entry(file);
  await addFiles(page, data, [file]);
  await toAccountsStep(page);
  for (const a of truth.accounts) await expect(page.getByText(a.name).first()).toBeVisible();
}

async function applied(world: World, data: MainFlowsFiles, file: string): Promise<void> {
  const truth = data.entry(file);
  const { page } = world;
  await createAccounts(page, truth.accounts.length);
  await apply(page);
  const all = await world.api<{ items: { id: string; name: string }[] }>("GET", "/v1/accounts");
  expect((await world.api<{ count: number }>("GET", "/v1/transactions")).count).toBe(truth.rowCount);
  for (const a of truth.accounts) {
    const id = all.items.find((x) => x.name === a.name)?.id;
    expect(id, `the account ${a.name} is created`).toBeDefined();
    const own = await world.api<{ count: number }>("GET", `/v1/transactions?filter=accountId.eq:${id}`);
    expect(own.count, `rows of ${a.name}`).toBe(a.rows);
  }
}

test("IMP-15@main-flows scenario 2, the account column: «Рахунки» has a row per account of the file with its rows, one batch writes each account's own transactions", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "account-column.csv";
    await walk(world, data, file);
    for (const a of data.entry(file).accounts)
      await expect(world.page.getByRole("row").filter({ hasText: a.name })).toContainText(String(a.rows));
    await applied(world, data, file);
    expect(await batches(world)).toHaveLength(1);
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows scenario 2, the sheets: a sheet per account gives a row per sheet on «Рахунки» with its rows", async ({
  browser,
}) => {
  test.setTimeout(100_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "sheets-by-account.xlsx";
    await walk(world, data, file);
    for (const a of data.entry(file).accounts)
      await expect(world.page.getByRole("row").filter({ hasText: a.name })).toContainText(String(a.rows));
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows scenario 2, the sheets: «Застосувати» writes one batch, each account has its own transactions", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "sheets-by-account.xlsx";
    await walk(world, data, file);
    await chooseCurrencies(world.page, data.entry(file).accounts.length);
    await applied(world, data, file);
    expect(await batches(world)).toHaveLength(1);
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows AC7, AC8: a wide table gives a row per account column, nothing is created and «Далі» stays closed until «Підтвердити рахунки»", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "accounts-as-columns.csv";
    await walk(world, data, file);
    const { page } = world;
    // AC8: before the confirmation no account exists and the way to «Перевірка» is closed.
    const accounts = async () => (await world.api<{ items: unknown[] }>("GET", "/v1/accounts")).items;
    expect(await accounts()).toHaveLength(0);
    // The currencies are said first, so only the missing confirmation still keeps «Далі» closed.
    await chooseCurrencies(page, data.entry(file).accounts.length);
    await expect(page.getByRole("button", { name: /^Далі: перевірка/ })).toBeDisabled();
    expect(await accounts()).toHaveLength(0);
    await page.getByRole("button", { name: "Підтвердити рахунки" }).click();
    await expect(page.getByRole("button", { name: /^Далі: перевірка/ })).toBeEnabled();
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows AC9: removing the column «Synthetic Cash» from the accounts leaves two rows and imports none of its rows", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "accounts-as-columns.csv";
    const removed = "Synthetic Cash";
    const { page } = world;
    await walk(world, data, file);
    await page.getByRole("button", { name: `Прибрати колонку ${removed} з рахунків` }).click();
    await expect(
      page.getByRole("button", { name: `Повернути колонку ${removed} до рахунків` }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Підтвердити рахунки" }).click();
    const kept = data.entry(file).accounts.filter((a) => a.name !== removed);
    expect(kept).toHaveLength(2);
    await chooseCurrencies(page, kept.length);
    await createAccounts(page, kept.length);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    await apply(page);
    const all = await world.api<{ items: { id: string; name: string }[] }>("GET", "/v1/accounts");
    expect(all.items.map((a) => a.name)).not.toContain(removed);
    const total = (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
    expect(total).toBe(kept.reduce((n, a) => n + a.rows, 0));
    for (const a of kept) {
      const id = all.items.find((x) => x.name === a.name)?.id;
      expect(id, `the account ${a.name} is created`).toBeDefined();
      const own = await world.api<{ count: number }>("GET", `/v1/transactions?filter=accountId.eq:${id}`);
      expect(own.count, `rows of ${a.name}`).toBe(a.rows);
    }
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows AC10: a workbook with a sheet per year reads as one table: the file card counts the rows of every sheet together", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "sheets-by-year.xlsx";
    await addFiles(world.page, data, [file]);
    await expect(world.page.getByText(new RegExp(`${data.entry(file).rowCount}\\s+транзакцій`))).toBeVisible({
      timeout: 25_000,
    });
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows scenario 2, accounts as columns: after «Підтвердити рахунки» the review reads the rows of every account column and «Застосувати» writes them", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "accounts-as-columns.csv";
    await walk(world, data, file);
    await world.page.getByRole("button", { name: "Підтвердити рахунки" }).click();
    await chooseCurrencies(world.page, data.entry(file).accounts.length);
    await applied(world, data, file);
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows scenario 2, the sheets: the step «Рахунки» of a workbook with a sheet per account shows no error", async ({
  browser,
}) => {
  test.setTimeout(100_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    await walk(world, data, "sheets-by-account.xlsx");
    await expect(world.page.getByRole("alert")).toHaveCount(0);
  } finally {
    await world.close();
    data.remove();
  }
});

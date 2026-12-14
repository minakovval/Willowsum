import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { apply } from "./acc-poc-support.ts";
import { mainFlowsFiles, type MainFlowsFiles } from "./main-flows-files.ts";
import { addFiles, createAccounts, toAccountsStep } from "./main-flows-support.ts";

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
  test.fixme(
    true,
    "IMP-15@main-flows: sheets-by-account.xlsx reaches «Перевірка» with 0 rows and «Застосувати» closed («Визначте рахунки файлу»)",
  );
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "sheets-by-account.xlsx";
    await walk(world, data, file);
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
    await expect(page.getByRole("button", { name: /^Далі: перевірка/ })).toBeDisabled();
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
  test.fixme(
    true,
    "IMP-15@main-flows AC9: the step «Рахунки» has no way to remove an account column (only «Пропустити» per row)",
  );
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    await walk(world, data, "accounts-as-columns.csv");
    await expect(world.page.getByRole("button", { name: /Прибрати колонку/ })).toBeVisible();
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows AC10: a workbook with a sheet per year reads as one table and the step «Рахунки» has no row per sheet", async ({
  browser,
}) => {
  test.fixme(
    true,
    "IMP-15@main-flows AC10: only the first sheet of sheets-by-year.xlsx is read (20 of 69 rows) and the card asks for an account instead of explaining the three sheets",
  );
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "sheets-by-year.xlsx";
    await addFiles(world.page, data, [file]);
    await expect(
      world.page.getByText(new RegExp(`${data.entry(file).rowCount}\\s+транзакцій`)),
    ).toBeVisible();
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows scenario 2, accounts as columns: after «Підтвердити рахунки» the review reads the rows of every account column and «Застосувати» writes them", async ({
  browser,
}) => {
  test.fixme(
    true,
    "IMP-15@main-flows AC7: the wide table reaches «Перевірка» with 0 rows and «Застосувати» closed («Визначте рахунки файлу»)",
  );
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const file = "accounts-as-columns.csv";
    await walk(world, data, file);
    await world.page.getByRole("button", { name: "Підтвердити рахунки" }).click();
    await applied(world, data, file);
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-15@main-flows scenario 2, the sheets: the step «Рахунки» of a workbook with a sheet per account shows no error", async ({
  browser,
}) => {
  test.fixme(
    true,
    "IMP-08@main-flows FR 8: «Помилка: не вдалося зберегти рішення» shows on «Рахунки» as soon as sheets-by-account.xlsx is opened, with every row still unanswered",
  );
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

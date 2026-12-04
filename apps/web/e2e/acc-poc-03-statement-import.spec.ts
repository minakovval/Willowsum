import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";
import { apply, family, upload } from "./acc-poc-support.ts";
import { World } from "./world.ts";

/**
 * Acceptance scenario 3 of the release card `poc` (wave 4, row 3): «Рахунки й імпорт виписки» — a manual account,
 * «Імпортувати виписку» with a file of the synthetic family (`tools/synthetic/family.ts`, the Raiffeisen Україна CSV of
 * 2024), «Перевірка розпізнавання», «Результат», the same file again. The expected numbers come from the generator's
 * `truth.json`, never from what the product shows. Chromium at 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const FILE = "raif-uah-2024.csv";
const PATH = `raiffeisen-ua/${FILE}`;

async function setUp(browser: Parameters<typeof World.create>[0], opening: string): Promise<World> {
  const world = await World.create(browser);
  await world.account({
    kind: "current",
    name: "Raiffeisen UAH",
    balance: { amount: opening, currency: "UAH" },
    balanceDate: "2023-12-31",
    number: "0003",
  });
  return world;
}

const balance = async (world: World): Promise<string> =>
  (await world.api<{ items: { currencies: { amount: { amount: string } }[] }[] }>("GET", "/v1/accounts"))
    .items[0]!.currencies[0]!.amount.amount;

test("ACC-POC-03: the account is found from the file, the batch creates the file's transactions, the balance reaches the statement's, the same file again creates nothing", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const data = family();
  const file = data.read(PATH);
  const entry = data.entry(PATH);
  const transactions = data.transactions(PATH);
  const world = await setUp(browser, entry.openingBalance);
  try {
    const { page } = world;
    await upload(page, FILE, file);
    await apply(page);
    await expect(
      page.getByText("Створено", { exact: true }).locator("xpath=following-sibling::*[1]"),
    ).toHaveText(String(transactions));
    const count = async (): Promise<number> =>
      (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
    expect(await count()).toBe(transactions);
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/acc-poc-03-result-1280.png" });
    // The balance follows the ledger a moment after the batch (the balance cache is refreshed in the background).
    await expect.poll(() => balance(world), { timeout: 30_000 }).toBe(entry.closingBalance);

    // The same file again: every row is a duplicate and nothing is created.
    await upload(page, FILE, file);
    await expect(page.getByText(`Вже імпортовано: ${transactions}`)).toBeVisible();
    await apply(page);
    expect(await count()).toBe(transactions);
    await expect.poll(() => balance(world), { timeout: 30_000 }).toBe(entry.closingBalance);
  } finally {
    await world.close();
    data.remove();
  }
});

test("ACC-POC-03: the counters of «Перевірка розпізнавання» match the file — the summary rows «Обороти» and «Вихідний залишок» are not rejected", async ({
  browser,
}) => {
  test.fail(
    true,
    "defect: the summary row «Обороти» is read as a transaction and rejected (report of wave-4 row 3)",
  );
  test.setTimeout(120_000);
  const data = family();
  const file = data.read(PATH);
  const entry = data.entry(PATH);
  const transactions = data.transactions(PATH);
  const world = await setUp(browser, entry.openingBalance);
  try {
    await upload(world.page, FILE, file);
    expect(entry.rows.filter((r) => r.skip === "summary")).toHaveLength(2);
    await expect(world.page.getByText(`${transactions} розібрано`)).toBeVisible();
    await expect(world.page.getByText("0 відхилено")).toBeVisible();
    await expect(world.page.getByText("Підсумки не збігаються")).toHaveCount(0);
  } finally {
    await world.close();
    data.remove();
  }
});

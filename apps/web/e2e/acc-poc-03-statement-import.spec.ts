import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";
import { apply, family, upload } from "./acc-poc-support.ts";
import { World } from "./world.ts";

/**
 * Acceptance scenario 3 of the release card `poc` (wave 4, row 3): «Рахунки й імпорт виписки» — a manual account,
 * «Додати дані з файлів» with a file of the synthetic family (`tools/synthetic/family.ts`, the Raiffeisen Україна CSV of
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
    // IMP-08@main-flows FR 14: the tile «Транзакцій записано» (its name carries the number, without the thousands gap; the period after it is left out).
    const written = page.getByRole("button", { name: /^Транзакцій записано: / });
    await expect(written).toBeVisible();
    expect(((await written.getAttribute("aria-label")) ?? "").replace(/\s/g, "").replace(/,\d.*$/, "")).toBe(
      `Транзакційзаписано:${transactions}`,
    );
    const count = async (): Promise<number> =>
      (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
    expect(await count()).toBe(transactions);
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/acc-poc-03-result-1280.png" });
    // The balance follows the ledger a moment after the batch (the balance cache is refreshed in the background).
    // TEMPORARY (lead decision 2026-12-05; docs/decisions/log/2026-12-05-lead-acc-poc-03-poll.md): the worker's
    // hand-off of the imported rows to the balance is starved by the categorization queue in CI (#1158). With 30 s
    // this poll failed in e2e jobs 145703403498, 145709805951 and 145706837760 (the test ends at 41-44 s; the balance
    // had not reached the statement's); green runs finish the whole test in 25-41 s. The end of the wait is not
    // measured. 120 s matches the wait the owner approved for acc-poc-09 (decision 1а). The wait returns to 30 s
    // when #1191 (a faster worker queue) lands.
    await expect.poll(() => balance(world), { timeout: 120_000 }).toBe(entry.closingBalance);

    // The same file again: every row is a duplicate and nothing is created.
    await upload(page, FILE, file);
    // G16: the review step asks about the duplicates: «N дублів» (every row of the file matches a transaction).
    await expect(page.getByRole("heading", { name: `Дублів: ${transactions}` })).toBeVisible();
    await apply(page);
    expect(await count()).toBe(transactions);
    // TEMPORARY, as above (#1158, #1191): back to 30 s when #1191 lands.
    await expect.poll(() => balance(world), { timeout: 120_000 }).toBe(entry.closingBalance);
  } finally {
    await world.close();
    data.remove();
  }
});

test("ACC-POC-03: the counters of «Перевірка розпізнавання» match the file — the summary rows «Обороти» and «Вихідний залишок» are not rejected", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const data = family();
  const file = data.read(PATH);
  const entry = data.entry(PATH);
  const transactions = data.transactions(PATH);
  const world = await setUp(browser, entry.openingBalance);
  try {
    await upload(world.page, FILE, file);
    expect(entry.rows.filter((r) => r.skip === "summary")).toHaveLength(2);
    // G16: the step shows only questions; all the file's rows are read (the count in the summary) and none is
    // rejected (no question about rows with an error for the summary rows).
    await expect(world.page.getByText(new RegExp(`Усі ${transactions}\\s+рядк`))).toBeVisible();
    await expect(world.page.getByRole("button", { name: "Пропустити ці рядки" })).toHaveCount(0);
    await expect(world.page.getByText("Підсумки не збігаються")).toHaveCount(0);
  } finally {
    await world.close();
    data.remove();
  }
});

import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { apply } from "./acc-poc-support.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { mainFlowsFiles, type MainFlowsFiles } from "./main-flows-files.ts";
import { addFiles, createAccounts, toAccountsStep, uploadBytes } from "./main-flows-support.ts";

/**
 * Acceptance scenario 4 of the release card `main-flows` (G20 part 3): «Виписка банку після таблиці» (IMP-04@main-flows,
 * IMP-18@main-flows, FIN-03@main-flows): the table `account-column.csv` is imported first; then a bank statement of the
 * account «Synthetic Cash» (made here from the generator's `truth.json`: the same date and amount for five rows with
 * the bank's own descriptions, one row with an amount one unit off, one new row). Unambiguous pairs are merged, the
 * doubtful one waits in the duplicate queue (one proposal, its card on the review page), «Роз’єднати» gives two records
 * back. Chromium at
 * 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const TABLE = "account-column.csv";
const ACCOUNT = "Synthetic Cash";
const SAME = 5;

function cash(data: MainFlowsFiles) {
  return (
    JSON.parse(data.read("truth.json").toString("utf8")) as {
      files: {
        path: string;
        transactions: { date: string; account: string; amount: string; description: string }[];
      }[];
    }
  ).files
    .find((f) => f.path === TABLE)!
    .transactions.filter((t) => t.account === ACCOUNT);
}

function statement(data: MainFlowsFiles): Buffer {
  const own = cash(data);
  const off = own[SAME]!;
  // One unit off, in whole cents (BigInt: no float for money).
  const cents = BigInt(off.amount.replace(".", "")) - 100n;
  const off1 = `${cents < 0n ? "-" : ""}${(cents < 0n ? -cents : cents) / 100n}.${String((cents < 0n ? -cents : cents) % 100n).padStart(2, "0")}`;
  return csv([
    ["Дата", "Сума", "Опис", "Статус"],
    ...own.slice(0, SAME).map((t) => [t.date, t.amount, `Bank ${t.description}`, "виконано"]),
    [off.date, off1, `Bank ${off.description}`, "виконано"],
    ["2025-06-02", "-55.55", "Bank Synthetic New row", "виконано"],
  ]);
}

test("IMP-04@main-flows scenario 4: a bank statement after the table merges the unambiguous pairs, queues the doubtful one and «Роз’єднати» returns two records", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const { page } = world;
    await addFiles(page, data, [TABLE]);
    await toAccountsStep(page);
    await createAccounts(page, data.entry(TABLE).accounts.length);
    await apply(page);
    const count = async () => (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
    const before = await count();
    await uploadBytes(page, "bank-cash.csv", statement(data));
    await page.getByLabel("Рахунок для файлу bank-cash.csv").selectOption({ label: ACCOUNT });
    await toAccountsStep(page);
    await page
      .getByRole("combobox", { name: /Що зробити з рахунком/ })
      .selectOption({ label: "Це мій наявний" });
    await page.getByRole("combobox", { name: /Наявний рахунок для/ }).selectOption({ label: ACCOUNT });
    await page.getByRole("button", { name: /^Далі: перевірка/ }).click();
    await apply(page);
    // Five pairs merge into one record each, the off-by-one row and the new row are written: 7 - 5 = 2 new records.
    expect(await count()).toBe(before + 2);
    const proposals = await world.api<{ count: number }>("GET", "/v1/duplicate-proposals");
    expect(proposals.count).toBe(1);
    await page.goto("/#/money/transactions/review");
    await expect(page.getByRole("article", { name: "Можливий дубль" })).toBeVisible();
    // «Роз’єднати» on a merged record gives the table's transaction back: two records again.
    const search = encodeURIComponent(`search.has:${cash(data)[0]!.description}`);
    const merged = (
      await world.api<{ items: { id: string; mergedDuplicates: string[] }[] }>(
        "GET",
        `/v1/transactions?filter=${search}`,
      )
    ).items.find((t) => t.mergedDuplicates.length > 0);
    expect(merged).toBeDefined();
    await page.goto(`/#/money/transactions/${merged!.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Ще дії" }).click();
    await page.getByRole("menu").getByRole("menuitem", { name: "Роз’єднати" }).click();
    await expect.poll(count).toBe(before + 3);
  } finally {
    await world.close();
    data.remove();
  }
});

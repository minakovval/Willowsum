import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { apply } from "./acc-poc-support.ts";
import { mainFlowsFiles } from "./main-flows-files.ts";
import { addFiles, createAccounts, toAccountsStep, uploadBytes } from "./main-flows-support.ts";

/**
 * Acceptance scenario 5 of the release card `main-flows` (G20 part 3): «Оновлена таблиця через місяць» (IMP-04@main-flows,
 * IMP-18@main-flows): the table `account-column.csv` is imported, then the same table with one amount changed, two rows
 * gone and two rows new. This part checks the accounts (IMP-04@main-flows FR 3): every account column of the updated
 * table is «Це мій наявний», nothing would be created. The comparison of «Перевірка» («Змінені», «Нові», «Зниклі з
 * таблиці») and the counts after the apply are the scenario's next part (#1761). Chromium at 1280 px, the real API and
 * worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const TABLE = "account-column.csv";

test("IMP-18@main-flows scenario 5: the updated table skips the rows that are there, adds the new ones, shows the changed one and keeps the vanished", async ({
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
    const accounts = async () => (await world.api<{ items: unknown[] }>("GET", "/v1/accounts")).items.length;
    const before = await count();
    const made = await accounts();
    expect(made).toBe(data.entry(TABLE).accounts.length);
    const lines = data.read(TABLE).toString("utf8").trimEnd().split("\n");
    const changed = lines[1]!.split(",");
    changed[3] = "1.11";
    const updated = [
      lines[0]!,
      changed.join(","),
      ...lines.slice(4),
      "2025-06-10,Synthetic Cash,Synthetic New A,-10.00,UAH",
      "2025-06-11,Synthetic Cash,Synthetic New B,-20.00,UAH",
    ].join("\n");
    await uploadBytes(page, TABLE, Buffer.from(`${updated}\n`));
    await toAccountsStep(page);
    const choices = page.getByRole("combobox", { name: /Що зробити з рахунком/ });
    await expect(choices).toHaveCount(made);
    for (const choice of await choices.all()) await expect(choice).toHaveValue(/existing|наявний/);
    await expect(page.getByText(/^Буде створено рахунків/)).toHaveCount(0);
    await page.getByRole("button", { name: /^Далі: перевірка/ }).click();
    await expect(page.getByText(/Змінені/)).toBeVisible();
    await apply(page);
    expect(await count()).toBe(before + 2);
    expect(await accounts()).toBe(made);
  } finally {
    await world.close();
    data.remove();
  }
});

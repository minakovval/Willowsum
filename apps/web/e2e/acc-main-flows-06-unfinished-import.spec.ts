import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { World, eur } from "./world.ts";
import { apply } from "./acc-poc-support.ts";
import { mainFlowsFiles, type MainFlowsFiles } from "./main-flows-files.ts";

/**
 * Acceptance scenario 6 of the release card `main-flows` (G20 part 2): «Незавершений імпорт і «Скасувати імпорт»» —
 * «×» keeps the draft and the banner «Продовжити імпорт» opens it again (IMP-01@main-flows FR 9, IMP-08@main-flows
 * AC22/AC23); «Скасувати імпорт» within 30 days removes the transactions and the accounts the import created and still
 * unused, and the dialog says what remains (IMP-16@main-flows FR 6). The invented file `account-column.csv`
 * (`tools/synthetic/main-flows.ts`; its `truth.json` gives the expected numbers). Chromium at 1280 px, real API and worker.
 * «Файли» asks for no account (the file names its own: IMP-08@main-flows FR 3, #1728); the decisions of «Рахунки» create
 * the three accounts of the file.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const FILE = "account-column.csv";

async function toAccounts(page: Page, data: MainFlowsFiles): Promise<void> {
  await page.goto("/#/money/transactions");
  await page.getByRole("link", { name: "Додати дані з файлів" }).click();
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: FILE, mimeType: "text/csv", buffer: data.read(FILE) });
  await expect(page.getByText(/Готових: \d/)).toBeVisible({ timeout: 25_000 });
  const next = page.getByRole("button", { name: /^Далі: рахунки/ });
  await expect(next).toBeEnabled({ timeout: 25_000 });
  await next.click();
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
}

async function createAccounts(page: Page, count: number): Promise<void> {
  const decisions = page.getByRole("combobox", { name: /Що зробити з рахунком/ });
  await expect(decisions).toHaveCount(count);
  for (let i = 0; i < count; i++) await decisions.nth(i).selectOption({ label: "Створити рахунок" });
  await expect(page.getByText(`Буде створено рахунків: ${count}`)).toBeVisible();
  const go = page.getByRole("button", { name: /^Далі: перевірка/ });
  await expect(go).toBeEnabled({ timeout: 25_000 });
  await go.click();
}

test("IMP-01@main-flows FR 9: «×» keeps the draft without a dialog, and on «Транзакції» the banner «Продовжити імпорт» opens that draft", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const data = mainFlowsFiles();
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Мій рахунок",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await toAccounts(page, data);
    const batchId = /#\/import\/([0-9a-f-]{36})/.exec(page.url())![1];
    await page.getByRole("button", { name: "Закрити" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Where «×» lands is covered by the unit test of IMP-08@main-flows FR 2 (#1727); here the person opens «Транзакції».
    await page.goto("/#/money/transactions");
    const banner = page.getByRole("status").filter({ hasText: "Незавершений імпорт" });
    await expect(banner).toContainText(/Незавершений імпорт · крок «[^»]+»/);
    await expect(banner).toContainText(FILE);
    await expect(banner).toContainText("Нічого ще не записано");
    // The draft wrote nothing.
    expect((await world.api<{ count: number }>("GET", "/v1/transactions")).count).toBe(0);
    await banner.getByRole("button", { name: "Продовжити імпорт" }).click();
    await expect(page).toHaveURL(new RegExp(`#/import/${batchId}`));
    await expect(page.getByRole("heading", { name: "Імпорт даних" })).toBeVisible();
    // The draft keeps the step it was left on (IMP-01@main-flows FR 9): «Рахунки», not the first step. The file is
    // kept too: the step «Файли» shows it.
    await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "Крок 2: Рахунки — поточний" })).toBeVisible();
    await page.getByRole("button", { name: /^Крок 1: Файли/ }).click();
    await expect(page.getByText(FILE).first()).toBeVisible();
  } finally {
    await world.close();
    data.remove();
  }
});

test("IMP-16@main-flows FR 6: «Скасувати імпорт» removes the import's transactions and unused accounts, and the dialog says what remains", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = mainFlowsFiles();
  const truth = data.entry(FILE);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Мій рахунок",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await toAccounts(page, data);
    await createAccounts(page, truth.accounts.length);
    await apply(page);
    const accounts = async () =>
      (await world.api<{ items: { id: string; name: string }[] }>("GET", "/v1/accounts")).items;
    const count = async () => (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
    expect(await count()).toBe(truth.rowCount);
    expect((await accounts()).length).toBe(1 + truth.accounts.length);
    // A transaction of the person's own in one of the created accounts: that account stays, with the reason.
    const kept = truth.accounts[0]!;
    const keptId = (await accounts()).find((a) => a.name === kept.name)!.id;
    await world.api("POST", "/v1/transactions", {
      accountId: keptId,
      amount: { amount: "-10.00", currency: "UAH" },
      date: "2025-06-01",
      counterparty: "Синтетичний продавець",
    });
    await page.reload();
    await page.getByRole("button", { name: "Скасувати імпорт" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Що зникне")).toBeVisible();
    await expect(dialog).toContainText(`Транзакцій з цих файлів: ${truth.rowCount}`);
    await expect(dialog).toContainText(`Рахунків, створених імпортом: ${truth.accounts.length - 1}`);
    await expect(dialog.getByText("Що лишиться")).toBeVisible();
    await expect(dialog).toContainText("Вжитих рахунків: 1 (є транзакції не з цього імпорту)");
    await page.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/acc-main-flows-06-cancel-1280.png",
    });
    await dialog.getByRole("button", { name: "Скасувати імпорт" }).click();
    await expect(page.getByRole("heading", { name: "Імпорт скасовано" })).toBeVisible({ timeout: 40_000 });
    // Only the person's own transaction is left, in the account the dialog said stays; the two unused accounts are gone.
    await expect.poll(count, { timeout: 40_000 }).toBe(1);
    const left = (await accounts()).map((a) => a.name).sort();
    expect(left).toEqual(["Мій рахунок", kept.name].sort());
  } finally {
    await world.close();
    data.remove();
  }
});

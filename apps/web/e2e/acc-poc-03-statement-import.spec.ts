import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures.ts";
import { World } from "./world.ts";

/**
 * Acceptance scenario 3 of the release card `poc` (wave 4, row 3): «Рахунки й імпорт виписки» — a manual account,
 * «Імпортувати виписку» with a file of the synthetic family (`tools/synthetic/family.ts`, the Raiffeisen Україна CSV of
 * 2024), «Перевірка розпізнавання», «Результат», the same file again. The expected numbers come from the generator's
 * `truth.json`, never from what the product shows. Chromium at 1280 px, the real API and worker.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const FILE = "raif-uah-2024.csv";
const root = fileURLToPath(new URL("../../..", import.meta.url));

interface Truth {
  readonly files: readonly {
    path: string;
    openingBalance: string;
    closingBalance: string;
    rows: { transaction?: string; skip?: string }[];
  }[];
}

/** The generator's files and `truth.json` in a folder of their own; `remove` drops it. */
function family(): {
  file: Buffer;
  transactions: number;
  summaryRows: number;
  closing: string;
  opening: string;
  remove: () => void;
} {
  const dir = mkdtempSync(path.join(tmpdir(), "ws-family-"));
  execFileSync(process.execPath, [path.join(root, "tools/synthetic/family.ts"), "--out", dir], {
    stdio: "ignore",
  });
  const truth = JSON.parse(readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth;
  const entry = truth.files.find((f) => f.path === `raiffeisen-ua/${FILE}`)!;
  return {
    file: readFileSync(path.join(dir, entry.path)),
    transactions: entry.rows.filter((r) => r.transaction !== undefined).length,
    summaryRows: entry.rows.filter((r) => r.skip === "summary").length,
    closing: entry.closingBalance,
    opening: entry.openingBalance,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const next = (page: Page) =>
  page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));

/** Uploads the file; the account is expected to be found from the file (the IBAN's last four characters). */
async function upload(page: Page, file: Buffer): Promise<void> {
  await page.goto("/#/import");
  await page.locator('input[type="file"]').setInputFiles({ name: FILE, mimeType: "text/csv", buffer: file });
  await expect(page.getByText("визначено автоматично")).toBeVisible({ timeout: 25_000 });
  await expect(next(page).first()).toBeEnabled({ timeout: 25_000 });
  await next(page).first().click();
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
  await expect(page.getByText("Як ми прочитали")).toBeVisible({ timeout: 25_000 });
}

/** The review's way to «Результат»: rows the product cannot read are excluded, the balance question is answered. */
async function apply(page: Page): Promise<void> {
  await expect(page.getByText(/^\d+ розібрано/)).toBeVisible({ timeout: 25_000 });
  // The counter «відхилено» is there with the counters; rows rejected need a decision before «Застосувати».
  const rejected = page
    .getByRole("list", { name: "Рядки виписки" })
    .getByRole("button", { name: /^Рядок \d+/ });
  if (await page.getByText(/^[1-9]\d* відхилено/).isVisible()) {
    await expect(rejected.first()).toBeVisible();
    if ((await rejected.first().getAttribute("aria-expanded")) !== "true") await rejected.first().click();
    await page.getByRole("button", { name: "Виключити" }).click();
    await expect(page.getByText(/^[1-9]\d* виключено/)).toBeVisible();
  }
  const update = page.getByRole("button", { name: "Застосувати й оновити залишок до виписки" });
  // Either the question about the balance comes first, or «Застосувати» (a link once enabled) is there at once.
  const applyLink = page.getByRole("link", { name: "Застосувати", exact: true });
  await expect(update.or(applyLink)).toBeVisible();
  if (await update.isVisible()) await update.click();
  await applyLink.click();
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
  await expect(page.getByRole("heading", { name: "Імпорт завершено" })).toBeVisible({ timeout: 40_000 });
}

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
  const world = await setUp(browser, data.opening);
  try {
    const { page } = world;
    await upload(page, data.file);
    await apply(page);
    await expect(
      page.getByText("Створено", { exact: true }).locator("xpath=following-sibling::*[1]"),
    ).toHaveText(String(data.transactions));
    const count = async (): Promise<number> =>
      (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
    expect(await count()).toBe(data.transactions);
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/acc-poc-03-result-1280.png" });
    // The balance follows the ledger a moment after the batch (the balance cache is refreshed in the background).
    await expect.poll(() => balance(world), { timeout: 30_000 }).toBe(data.closing);

    // The same file again: every row is a duplicate and nothing is created.
    await upload(page, data.file);
    await expect(page.getByText(`Вже імпортовано: ${data.transactions}`)).toBeVisible();
    await apply(page);
    expect(await count()).toBe(data.transactions);
    await expect.poll(() => balance(world), { timeout: 30_000 }).toBe(data.closing);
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
  const world = await setUp(browser, data.opening);
  try {
    await upload(world.page, data.file);
    expect(data.summaryRows).toBe(2);
    await expect(world.page.getByText(`${data.transactions} розібрано`)).toBeVisible();
    await expect(world.page.getByText("0 відхилено")).toBeVisible();
    await expect(world.page.getByText("Підсумки не збігаються")).toHaveCount(0);
  } finally {
    await world.close();
    data.remove();
  }
});

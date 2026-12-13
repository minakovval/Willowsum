import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";

/**
 * Steps shared by the acceptance specs of the release card `poc` (wave 4, row 3, `acc-poc-*.spec.ts`): the files of the
 * synthetic family (`tools/synthetic/family.ts`, with the generator's `truth.json` as the expected numbers) and the
 * import wizard driven to «Результат». Synthetic data only.
 */
const root = fileURLToPath(new URL("../../..", import.meta.url));

export interface TruthFile {
  readonly path: string;
  readonly account: string;
  readonly from: string;
  readonly openingBalance: string;
  readonly closingBalance: string;
  readonly rows: readonly { transaction?: string; skip?: string }[];
}
export interface Family {
  readonly files: readonly TruthFile[];
  /** The bytes of the file `relative` (for example `raiffeisen-ua/raif-uah-2024.csv`). */
  read(relative: string): Buffer;
  /** The generator's entry of the file. */
  entry(relative: string): TruthFile;
  /** Transactions the file must give (rows that are not summary rows). */
  transactions(relative: string): number;
  remove(): void;
}

/** The generator's files and `truth.json` in a folder of their own; `remove` drops it. */
export function family(): Family {
  const dir = mkdtempSync(path.join(tmpdir(), "ws-family-"));
  execFileSync(process.execPath, [path.join(root, "tools/synthetic/family.ts"), "--out", dir], {
    stdio: "ignore",
  });
  const truth = JSON.parse(readFileSync(path.join(dir, "truth.json"), "utf8")) as { files: TruthFile[] };
  const entry = (relative: string): TruthFile => truth.files.find((f) => f.path === relative)!;
  return {
    files: truth.files,
    read: (relative) => readFileSync(path.join(dir, relative)),
    entry,
    transactions: (relative) => entry(relative).rows.filter((r) => r.transaction !== undefined).length,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** G14: «Рахунки» between «Файли» and «Перевірка»: the file's account is already chosen, «Далі» goes on (keyboard). */
export async function passAccounts(page: Page): Promise<void> {
  // Named by its target: «Файли» has «Далі: рахунки», and for a few ms after the address changes that page is still
  // on screen. A negated check on a missing button passes at once, so the button must be seen and enabled first.
  const go = page.getByRole("button", { name: /^Далі: перевірка/i });
  await expect(go).toBeVisible({ timeout: 25_000 });
  await expect(go).toBeEnabled({ timeout: 25_000 });
  await go.focus();
  await page.keyboard.press("Enter");
}

const next = (page: Page) =>
  page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));

/**
 * Uploads one file and goes to «Перевірка розпізнавання». The account is expected to be found from the file; when
 * `account` is given (a file that names no account), it is chosen by hand.
 */
export async function upload(page: Page, name: string, file: Buffer, account?: string): Promise<void> {
  await page.goto("/#/import");
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/csv", buffer: file });
  if (account === undefined)
    await expect(page.getByText("визначено автоматично")).toBeVisible({ timeout: 25_000 });
  else await page.getByLabel(`Рахунок для файлу ${name}`).selectOption({ label: account });
  await expect(next(page).first()).toBeEnabled({ timeout: 25_000 });
  await next(page).first().click();
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
  await passAccounts(page);
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
  await expect(page.getByText("Як ми прочитали")).toBeVisible({ timeout: 25_000 });
}

/** The review's way to «Результат»: rows the product cannot read are excluded, the balance question is answered. */
export async function apply(page: Page): Promise<void> {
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
  // A file with no balance column asks to confirm that the balance was not checked.
  const unchecked = page
    .getByRole("region", { name: "Залишок не перевірявся." })
    .getByRole("button", { name: "Підтвердити" });
  // IMP-05@main-flows FR 6: an unchecked balance no longer blocks, so «Підтвердити» and «Застосувати» can show
  // together; wait for any of them.
  await expect(update.or(applyLink).or(unchecked).first()).toBeVisible();
  if (await update.isVisible()) await update.click();
  else if (await unchecked.isVisible()) await unchecked.click();
  await applyLink.click();
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
  await expect(page.getByRole("heading", { name: "Записано · Ваші дані в Willowsum" })).toBeVisible({
    timeout: 40_000,
  });
  // The heading is also the title of the «Завантажуємо результат…» view, which shows before the apply is even sent; a
  // caller that navigates away then (reload) aborts the apply (CI run 49005160777: «Нічого ще не записано»). The
  // counters are the finished view: wait for them, so the transactions exist.
  await expect(page.getByRole("region", { name: /^Транзакцій записано: / })).toBeVisible({ timeout: 40_000 });
}

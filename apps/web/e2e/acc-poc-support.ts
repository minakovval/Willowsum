import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page } from "@playwright/test";
import { BRAND_NAME } from "../../../packages/i18n/src/brand.generated.ts";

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

/** IMP-08@main-flows FR 7: on «Рахунки» the file's own row is bound to the named open account. */
export async function chooseExisting(page: Page, account: string): Promise<void> {
  await page
    .getByRole("combobox", { name: /Що зробити з рахунком/ })
    .selectOption({ label: "Це мій наявний" });
  await page.getByRole("combobox", { name: /Наявний рахунок для/ }).selectOption({ label: account });
}

const next = (page: Page) =>
  page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));

const leaveFiles = async (page: Page): Promise<void> => {
  await expect(next(page).first()).toBeEnabled({ timeout: 25_000 });
  await next(page).first().click();
};

/**
 * Uploads one file and goes to «Перевірка розпізнавання». The account is expected to be found from the file; when
 * `account` is given (a file that names no account), it is chosen by hand.
 */
export async function upload(page: Page, name: string, file: Buffer, account?: string): Promise<void> {
  await page.goto("/#/import");
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/csv", buffer: file });
  if (account === undefined)
    await expect(page.getByText("визначено автоматично")).toBeVisible({ timeout: 25_000 });
  await leaveFiles(page);
  // IMP-08@main-flows FR 6: one account with a known currency and no similar account skips «Рахунки»; a person whose
  // account it is opens the step from «Перевірка» with «Змінити».
  if (account !== undefined) {
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/(accounts|review)$/, { timeout: 25_000 });
    if (page.url().endsWith("/review")) {
      await questionsLoaded(page);
      await page.getByRole("link", { name: "Змінити: рахунок" }).click();
    }
  }
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
  // IMP-08@main-flows FR 3, FR 7: «Файли» asks no account; a file that names none is bound on «Рахунки».
  if (account !== undefined) await chooseExisting(page, account);
  await passAccounts(page);
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
  await questionsLoaded(page);
}

/**
 * Uploads a file whose operations are already in an account: that account is offered as sure, so «Рахунки» is passed at
 * once (IMP-08@main-flows FR 7, FR 8, AC 29) and «Далі» on «Файли» opens «Перевірка» without a choice by hand.
 */
export async function uploadKnown(page: Page, name: string, file: Buffer): Promise<void> {
  await page.goto("/#/import");
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/csv", buffer: file });
  // The step is passed a moment after the file is read: wait for its mark, or «Далі» would still open «Рахунки».
  await expect(page.getByRole("button", { name: "Крок 2: Рахунки — заповнено" })).toBeVisible({
    timeout: 25_000,
  });
  await leaveFiles(page);
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
  await questionsLoaded(page);
}

/**
 * G16: the step «Перевірка» is loaded when its heading («N питань перед застосуванням», «Питань немає», or «Імпорт можна
 * застосувати» when «Рахунки» is skipped) shows.
 */
export async function questionsLoaded(page: Page): Promise<void> {
  await expect(
    page.getByRole("heading", {
      level: 2,
      name: /перед застосуванням|Питань немає|Імпорт можна застосувати/,
    }),
  ).toBeVisible({
    timeout: 25_000,
  });
}

/** A choice card is a radio button: press it and wait until the answer is saved and the card is the chosen one. */
async function choose(card: Locator): Promise<void> {
  if ((await card.getAttribute("aria-checked")) === "true") return;
  await card.click();
  await expect(card).toHaveAttribute("aria-checked", "true", { timeout: 25_000 });
}

/**
 * G16: answers every question the step «Перевірка» asks, each with the answer that lets the apply go on: rows the
 * product cannot read are skipped, the balance question and the marks are confirmed.
 */
export async function answerQuestions(page: Page): Promise<void> {
  await questionsLoaded(page);
  const skip = page.getByRole("button", { name: "Пропустити ці рядки" });
  if (await skip.count()) {
    // The action asks first: the rows are skipped once confirmed.
    await skip.first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Пропустити" }).click();
    await expect(skip).toHaveCount(0, { timeout: 25_000 });
  }
  for (const name of ["Застосувати й оновити залишок до виписки", "Підтвердити"]) {
    const options = page.getByRole("radio", { name });
    for (let i = 0; i < (await options.count()); i++) await choose(options.nth(i));
  }
}

/** The review's way to «Результат»: rows the product cannot read are skipped, the questions are answered. */
export async function apply(page: Page): Promise<void> {
  await answerQuestions(page);
  const applyButton = page.getByRole("button", { name: "Застосувати", exact: true });
  await expect(applyButton).toBeEnabled({ timeout: 25_000 });
  await applyButton.click();
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
  await expect(page.getByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` })).toBeVisible({
    timeout: 40_000,
  });
  // The heading is also the title of the «Завантажуємо результат…» view, which shows before the apply is even sent; a
  // caller that navigates away then (reload) aborts the apply (CI run 49005160777: «Нічого ще не записано»). The
  // counters are the finished view: wait for them, so the transactions exist.
  // The tile is a button that opens its table, and a plain region when nothing was written («… : 0»).
  const written = { name: /^Транзакцій записано: / };
  await expect(page.getByRole("button", written).or(page.getByRole("region", written))).toBeVisible({
    timeout: 40_000,
  });
}

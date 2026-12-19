import { expect, type Page } from "@playwright/test";
import type { MainFlowsFiles } from "./main-flows-files.ts";

/**
 * Steps shared by the acceptance scenarios of the release card `main-flows` (G20 part 3, `acc-main-flows-*.spec.ts`):
 * the wizard «Додати дані з файлів» driven with the invented files of `main-flows-files.ts`. Synthetic data only.
 */

export type FileSpec = { readonly name: string; readonly mime?: string };

export const MIME = {
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;

export const mimeOf = (name: string): string => (name.endsWith(".xlsx") ? MIME.xlsx : MIME.csv);

/** From the empty «Транзакції» (or any page) to the step «Файли» with the files parsed; stops before «Далі». */
export async function addFiles(page: Page, data: MainFlowsFiles, names: readonly string[]): Promise<void> {
  await page.goto("/#/money/transactions");
  await page.getByRole("link", { name: "Додати дані з файлів" }).click();
  await page
    .locator('input[type="file"]')
    .setInputFiles(names.map((name) => ({ name, mimeType: mimeOf(name), buffer: data.read(name) })));
  await expect(page.getByText(/Готових: \d/)).toBeVisible({ timeout: 25_000 });
}

/** «Далі: рахунки» once every file is read; waits for the step «Рахунки». */
export async function toAccountsStep(page: Page): Promise<void> {
  const next = page.getByRole("button", { name: /^Далі: рахунки/ });
  await expect(next).toBeEnabled({ timeout: 25_000 });
  await next.click();
  await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
}

/** Every row of «Рахунки» gets «Створити рахунок»; `count` rows are expected; goes on to «Перевірка». */
export async function createAccounts(page: Page, count: number): Promise<void> {
  const decisions = page.getByRole("combobox", { name: /Що зробити з рахунком/ });
  await expect(decisions).toHaveCount(count);
  for (let i = 0; i < count; i++) await decisions.nth(i).selectOption({ label: "Створити рахунок" });
  await expect(page.getByText(`Буде створено рахунків: ${count}`)).toBeVisible();
  const go = page.getByRole("button", { name: /^Далі: перевірка/ });
  await expect(go).toBeEnabled({ timeout: 25_000 });
  await go.click();
}

/** Opens «Додати дані з файлів» from «Транзакції» (a button in a space that already has data, a link in an empty one). */
export async function openWizard(page: Page): Promise<void> {
  await page.goto("/#/money/transactions");
  await page
    .getByRole("link", { name: "Додати дані з файлів" })
    .or(page.getByRole("button", { name: "Додати дані з файлів" }))
    .first()
    .click();
}

/** Uploads one file by its bytes and waits until «Готових» shows (the file may still ask for an account). */
export async function uploadBytes(page: Page, name: string, buffer: Buffer): Promise<void> {
  await openWizard(page);
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: mimeOf(name), buffer });
  await expect(page.getByText(/Готових: \d/)).toBeVisible({ timeout: 25_000 });
}

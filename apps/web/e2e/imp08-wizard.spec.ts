import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";

/**
 * IMP-08@PoC AC11 in a real browser: a person uploads a statement, reads the recognition and applies it, and the
 * transactions of the file are in the account. The real API, worker role and PostgreSQL; the file is synthetic.
 */
test("IMP-08@PoC AC11: a file is uploaded, its recognition reviewed and applied — its transactions are in the account", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const accountId = await world.account({
      kind: "current",
      name: "Синтетичний поточний",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles({
      name: "vypyska.csv",
      mimeType: "text/csv",
      buffer: csv(),
    });
    await expect(page.getByText("vypyska.csv").first()).toBeVisible({ timeout: 25_000 });
    // A single account of the space is the file's account when the file names none.
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await page.getByLabel("Рахунок для файлу vypyska.csv").selectOption({ index: 1 });
    await expect(next.first()).toBeEnabled({ timeout: 25_000 });
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    await expect(page.getByText("Як ми прочитали")).toBeVisible({ timeout: 25_000 });
    // The file has no totals to check the rows against: the person confirms that mark before applying.
    await page.getByRole("button", { name: "Підтвердити" }).click();
    await page
      .getByRole("link", { name: "Застосувати" })
      .or(page.getByRole("button", { name: "Застосувати" }))
      .first()
      .click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: "Імпорт завершено" })).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText("Створено", { exact: true })).toBeVisible({ timeout: 25_000 });
    const list = await world.api<{ items: { description: string | null }[] }>(
      "GET",
      `/v1/transactions?filter=accountId.eq:${accountId}`,
    );
    expect(list.items).toHaveLength(2);
    const names = list.items.map((t) => t.description ?? "");
    expect(names.some((n) => n.includes("Синтетика"))).toBe(true);
    expect(names.some((n) => n.includes("Вигадка"))).toBe(true);
  } finally {
    await world.close();
  }
});

/** Tab until `target` has the focus (at most 60 presses), and the focus is drawn: an outline or a shadow. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(target).toBeFocused();
  const drawn = await target.evaluate((el) => {
    const s = getComputedStyle(el);
    return (s.outlineStyle !== "none" && !/^0(px)?$/.test(s.outlineWidth)) || s.boxShadow !== "none";
  });
  expect(drawn, "the focus is visible").toBe(true);
}

test("IMP-08@PoC AC9: upload, review and apply are done with the keyboard alone, the focus always visible", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Синтетичний поточний",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await page.goto("/#/import");
    // The file chooser of the system cannot be driven by keys in a test; the choice of the file is the one scripted step.
    await page.locator('input[type="file"]').setInputFiles({
      name: "vypyska.csv",
      mimeType: "text/csv",
      buffer: csv(),
    });
    const select = page.getByLabel("Рахунок для файлу vypyska.csv");
    await expect(select).toBeVisible({ timeout: 25_000 });
    await tabTo(page, select);
    await page.keyboard.press("ArrowDown");
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await expect(next).not.toHaveAttribute("aria-disabled", "true", { timeout: 25_000 });
    await tabTo(page, next);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    // The balance mark: «Підтвердити», then «Застосувати», each reached by Tab and pressed with Enter.
    await tabTo(page, page.getByRole("button", { name: "Підтвердити" }));
    await page.keyboard.press("Enter");
    // Until the mark is confirmed «Застосувати» is a visible but disabled button; only the link is the enabled one.
    const apply = page.getByRole("link", { name: "Застосувати" });
    await expect(apply).toBeVisible({ timeout: 25_000 });
    await tabTo(page, apply);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Імпорт завершено" })).toBeVisible({ timeout: 25_000 });
  } finally {
    await world.close();
  }
});

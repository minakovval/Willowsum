import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { passAccounts } from "./acc-poc-support.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";

/**
 * IMP-08@PoC AC11 in a real browser: a person uploads a statement, reads the recognition and applies it, and the
 * transactions of the file are in the account. The real API, worker role and PostgreSQL; the file is synthetic.
 */
test("IMP-08@PoC AC11: a file is uploaded, its recognition reviewed and applied — its transactions are in the account (FLW-10@PoC FR 1, FR 3, FR 4)", async ({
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
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await passAccounts(page);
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
    await expect(page.getByRole("heading", { name: "Записано · Ваші дані в Willowsum" })).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.getByRole("region", { name: /^Транзакцій записано: / })).toBeVisible({
      timeout: 25_000,
    });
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

/**
 * IMP-08@PoC AC10 in a real browser: a statement row the bank marked «Невдала» creates no transaction and the result
 * counts it apart, not in «Створено»; the row with «В обробці» is applied. The real API and PostgreSQL; synthetic file.
 */
test("IMP-08@PoC AC10: a row the bank marked «Невдала» creates no transaction and is counted apart in the result", async ({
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
      name: "vypyska-status.csv",
      mimeType: "text/csv",
      buffer: csv([
        ["Дата", "Сума", "Опис", "Статус"],
        ["2026-10-01", "-120.50", "Кав'ярня «Синтетика»", "виконано"],
        ["2026-10-02", "2500.00", "Зарплата ТОВ «Вигадка»", "в обробці"],
        ["2026-10-03", "-45.00", "Невдалий платіж «Вигадка-2»", "невдала"],
      ]),
    });
    await expect(page.getByText("vypyska-status.csv").first()).toBeVisible({ timeout: 25_000 });
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await page.getByLabel("Рахунок для файлу vypyska-status.csv").selectOption({ index: 1 });
    await expect(next.first()).toBeEnabled({ timeout: 25_000 });
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    await expect(page.getByText("Як ми прочитали")).toBeVisible({ timeout: 25_000 });
    await page.getByRole("button", { name: "Підтвердити" }).click();
    await page
      .getByRole("link", { name: "Застосувати" })
      .or(page.getByRole("button", { name: "Застосувати" }))
      .first()
      .click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/result$/, { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: "Записано · Ваші дані в Willowsum" })).toBeVisible({
      timeout: 25_000,
    });
    const tiles = page.getByRole("list", { name: "Підсумок імпорту" });
    const tile = (label: string) => tiles.getByText(label, { exact: true }).locator("xpath=..");
    await expect(page.getByRole("region", { name: "Транзакцій записано: 2" })).toBeVisible();
    await expect(tile("Невдалих, не створено")).toContainText("1");
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp08-result-failed-1280.png" });
    const list = await world.api<{ items: { description: string | null }[] }>(
      "GET",
      `/v1/transactions?filter=accountId.eq:${accountId}`,
    );
    expect(list.items).toHaveLength(2);
    expect(list.items.some((t) => (t.description ?? "").includes("Невдалий"))).toBe(false);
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
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    // The balance mark: «Підтвердити», then «Застосувати», each reached by Tab and pressed with Enter.
    await tabTo(page, page.getByRole("button", { name: "Підтвердити" }));
    await page.keyboard.press("Enter");
    // Until the mark is confirmed «Застосувати» is a visible but disabled button; only the link is the enabled one.
    const apply = page.getByRole("link", { name: "Застосувати" });
    await expect(apply).toBeVisible({ timeout: 25_000 });
    await tabTo(page, apply);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Записано · Ваші дані в Willowsum" })).toBeVisible({
      timeout: 25_000,
    });
  } finally {
    await world.close();
  }
});

test("IMP-08@PoC FR 4, AC2, AC15 (the pane in a real browser): at 1280 px the original takes all but the right panel of 400 px, at 100 % on «1 / N», and the open row is marked in it", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Синтетичний поточний з довгою назвою для перевірки переносу тексту",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    const long = "Дуже довгий опис операції без пробілів і з пробілами ".repeat(3);
    const rows = [
      ["Дата", "Сума", "Опис"],
      ...Array.from({ length: 60 }, (_, i) => [
        `2026-10-${String((i % 28) + 1).padStart(2, "0")}`,
        `-${(i + 1).toFixed(2)}`,
        i === 1 ? long : `Кав'ярня «Синтетика» ${i + 1}`,
      ]),
    ];
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles({
      name: "vypyska-z-dovhoiu-nazvoiu-faylu-dlia-perevirky-perenosu.csv",
      mimeType: "text/csv",
      buffer: csv(rows),
    });
    await page.getByLabel(/Рахунок для файлу/).selectOption({ index: 1 });
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    await expect(next.first()).toBeEnabled({ timeout: 25_000 });
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });
    const pane = page.locator(".imp-orig");
    await expect(pane).toBeVisible({ timeout: 25_000 });
    await expect(pane.getByText("1 / 2")).toBeVisible();
    await expect(pane.getByText("100 %")).toBeVisible();
    await expect(pane.getByRole("table").getByText("Кав'ярня «Синтетика» 5", { exact: true })).toBeVisible();
    const panel = page.locator(".imp-panel");
    await expect(panel.getByRole("heading", { name: "Як ми прочитали" })).toBeVisible();
    const [p, o] = await Promise.all([panel.boundingBox(), pane.boundingBox()]);
    expect(Math.round(p!.width)).toBe(400);
    expect(o!.x + o!.width).toBeLessThanOrEqual(p!.x);
    expect(o!.width).toBeGreaterThan(600);
    // No sideways scroll of the page, the long cell wraps inside the grid.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("radio", { name: "Усі рядки" }).check({ force: true });
    // CMP-78@PoC v2 FR 2: in the original the number is a radio of a radiogroup.
    // A row picked in the original opens on the right and is marked in the original.
    await pane.getByRole("radio", { name: "Рядок 3: показати у переліку" }).click();
    await expect(pane.locator("tr[aria-current='true']")).toHaveCount(1);
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp08-original-1280.png" });
  } finally {
    await world.close();
  }
});

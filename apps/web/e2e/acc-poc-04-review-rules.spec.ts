import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { apply, upload } from "./acc-poc-support.ts";
import { test } from "./fixtures.ts";
import { eur, worldToday, World } from "./world.ts";

/**
 * Acceptance scenario 4 of the release card `poc` (wave 4, row 3): «Транзакції, розбір, правила і мерчанти» — an
 * imported batch, «До розбору» («Підтвердити», «Пропустити», the split into two categories), a transfer between own
 * accounts, «Запам'ятати» (the rule) for a merchant, «Перейменувати мерчанта», «Усе розібрано». The real API, worker and
 * PostgreSQL, Chromium at 1280 px; the file is made here from synthetic rows.
 */
test.use({ viewport: { width: 1280, height: 800 } });

interface Tx {
  readonly id: string;
  readonly counterparty: string | null;
  readonly type: string;
  readonly split: unknown;
}

async function transactions(world: World): Promise<readonly Tx[]> {
  return (await world.api<{ items: Tx[] }>("GET", "/v1/transactions?limit=100")).items;
}

test("ACC-POC-04: review queue (confirm, skip, split), a transfer, a rule for a merchant, a renamed merchant, «Усе розібрано»", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const today = worldToday();
    await world.account({ kind: "current", name: "Поточний", balance: eur("1000.00"), balanceDate: today });
    const savings = await world.account({
      kind: "savings",
      name: "Накопичення",
      balance: eur("500.00"),
      balanceDate: today,
    });

    // An imported batch of six synthetic expenses: three merchants.
    await upload(
      page,
      "rozbir.csv",
      csv([
        ["Дата", "Сума", "Опис", "Статус"],
        [today, "-10.00", "Сільпо 12", "виконано"],
        [today, "-20.00", "Аптека Синтетична", "виконано"],
        [today, "-15.00", "Кавярня Синтетика", "виконано"],
        [today, "-12.00", "Кавярня Синтетика", "виконано"],
        [today, "-25.00", "Таксі Синтетичне", "виконано"],
        [today, "-8.00", "Сільпо 14", "виконано"],
      ]),
      "Поточний",
    );
    await apply(page);

    // «По одній»: «Підтвердити» takes one off the queue, «Пропустити» keeps it and moves it to the end.
    // The queue is fed asynchronously after the import: reload until it shows the six rows.
    await expect(async () => {
      await page.goto("/#/money/transactions/review");
      await page.reload();
      await expect(page.getByText("0 з 6 · лишилось 6")).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 60_000 });
    await page.getByText("По одній").click();
    // The categoriser may still touch the rows: a stale card answers «Транзакцію змінено…» and shows the fresh data.
    await expect(async () => {
      await page.getByRole("button", { name: "Підтвердити" }).click();
      await expect(page.getByText("1 з 6 · лишилось 5")).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 30_000 });
    const first = await page.getByRole("heading", { level: 2 }).first().innerText();
    await page.getByRole("button", { name: "Пропустити" }).click();
    await expect(page.getByText("1 з 6 · лишилось 5")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2 }).first()).not.toHaveText(first);

    // The split of one payment into two categories.
    const pharmacy = (await transactions(world)).find((t) => t.counterparty?.startsWith("Аптека"))!;
    await page.goto(`/#/money/transactions/${pharmacy.id}`);
    await page.getByRole("button", { name: "Розділити" }).click();
    const split = page.getByRole("dialog", { name: "Розділити транзакцію" });
    await split.getByRole("combobox", { name: "Категорія частини 1" }).selectOption({ label: "Аптека" });
    await split.getByRole("textbox", { name: "Сума частини 1" }).fill("12,00");
    await split.getByRole("combobox", { name: "Категорія частини 2" }).selectOption({ label: "Продукти" });
    await split.getByRole("textbox", { name: "Сума частини 2" }).fill("8,00");
    await split.getByRole("button", { name: "Зберегти" }).click();
    await expect(split).toBeHidden();
    expect((await transactions(world)).find((t) => t.id === pharmacy.id)!.split).not.toBeNull();

    // A transfer between own accounts is a pair, not an expense.
    const current = (
      await world.api<{ items: { id: string; name: string }[] }>("GET", "/v1/accounts")
    ).items.find((a) => a.name === "Поточний")!.id;
    const made = await page.request.post("/v1/transactions/transfers", {
      headers: { origin: world.baseUrl, "content-type": "application/json", "idempotency-key": randomUUID() },
      data: JSON.stringify({
        fromAccountId: current,
        toAccountId: savings,
        amount: eur("50.00"),
        date: today,
      }),
    });
    expect(made.status(), await made.text()).toBe(201);
    await page.goto("/#/money/transactions/pairs");
    await expect(
      page.getByRole("tab", { name: /^Підтверджені · 1/ }).or(page.getByText(/Підтверджені · 1/)),
    ).toBeVisible();

    // A merchant's group with «Запам'ятати» makes the rule: the next transaction of the merchant gets the category.
    await page.goto("/#/money/transactions/review");
    await page.getByText("Мерчанти").click();
    // «По одній» above confirmed whichever row the queue showed first: take a «Сільпо» store still in the queue (both
    // have a category, so their group offers «Запам’ятати»).
    const queue = page.getByRole("list", { name: "Мерчанти в черзі" });
    await expect(queue).toBeVisible();
    const merchant = (await queue.getByRole("button", { name: /^Сільпо 14 / }).count())
      ? "Сільпо 14"
      : "Сільпо 12";
    await queue.getByRole("button", { name: new RegExp(`^${merchant} `) }).click();
    await page.getByRole("checkbox", { name: new RegExp(`^Запам’ятати: ${merchant} →`) }).check();
    await page.getByRole("button", { name: /^Підтвердити \d+/ }).click();
    await expect
      .poll(async () => (await world.api<{ items: unknown[] }>("GET", "/v1/category-rules")).items.length)
      .toBe(1);
    const created = await world.api<{ id: string }>("POST", "/v1/transactions", {
      accountId: current,
      amount: eur("-9.00"),
      date: today,
      counterparty: merchant,
      description: merchant,
    });
    await expect
      .poll(
        async () =>
          (await world.api<{ source: string }>("GET", `/v1/transactions/${created.id}/category`)).source,
        {
          timeout: 30_000,
        },
      )
      .toBe("rule");

    // «Перейменувати мерчанта».
    await page.goto(`/#/money/transactions/${created.id}`);
    await page.getByRole("button", { name: "Перейменувати мерчанта" }).click();
    const rename = page.getByRole("dialog");
    await rename.getByRole("textbox").first().fill("Кав'ярня «Синтетика»");
    await rename
      .getByRole("button", { name: /Зберегти|Перейменувати/ })
      .last()
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Кав'ярня «Синтетика»" })).toBeVisible();

    // The rest of the queue is confirmed: «Усе розібрано».
    await page.goto("/#/money/transactions/review");
    const done = page.getByRole("heading", { name: "Усе розібрано" });
    const confirm = page.getByRole("button", { name: /^Підтвердити/ }).first();
    await expect(async () => {
      await expect(done.or(confirm)).toBeVisible();
      if (await done.isVisible()) return;
      await confirm.click();
      await expect(done).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 60_000 });
    await expect(done).toBeVisible();
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/acc-poc-04-queue-empty-1280.png" });
  } finally {
    await world.close();
  }
});

import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { apply, upload } from "./acc-poc-support.ts";
import { test } from "./fixtures.ts";
import { eur, worldToday, World } from "./world.ts";

/**
 * Acceptance scenario 4 of the release card `poc` (wave 4, row 3): «Транзакції, розбір, правила і мерчанти» — an
 * imported batch, «До розбору» («Підтвердити», «Пропустити», the split into two categories), a transfer between own
 * accounts, «Запам'ятати» (the rule) for a merchant, «Змінити отримувача» (scope «У всіх»), «Усе розібрано». The real API, worker and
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
  // The categoriser's jobs of earlier specs can hold the worker for minutes (measured: ~200 s of `categorization.*` jobs
  // after the bank statements of acc-poc-09), and two steps below wait for it: 240 s + 2 × 180 s of those waits.
  test.setTimeout(600_000);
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
    // A card without a category has «Лишити без категорії» in place of «Підтвердити» (BUD-01@poc AC 25).
    await expect(async () => {
      await page.getByRole("button", { name: /^(Підтвердити|Лишити без категорії)$/ }).click();
      await expect(page.getByText("1 з 6 · лишилось 5")).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 30_000 });
    // The card is told apart by its transaction's link, not by the title: two rows of the batch are «Кавярня
    // Синтетика», and the cards come in the order of their random ids, so the next card can carry the same title.
    const cardLink = page.getByRole("heading", { level: 2 }).first().getByRole("link");
    const first = await cardLink.getAttribute("href");
    expect(first).toMatch(/[0-9a-f-]{36}/);
    await page.getByRole("button", { name: "Пропустити" }).click();
    await expect(page.getByText("1 з 6 · лишилось 5")).toBeVisible();
    await expect(cardLink).not.toHaveAttribute("href", first!);

    // The split of one payment into two categories.
    const pharmacy = (await transactions(world)).find((t) => t.counterparty?.startsWith("Аптека"))!;
    await page.goto(`/#/money/transactions/${pharmacy.id}`);
    // «Розділити» is an item of «Ще дії» in the details (FIN-03@poc FR 27, Е-4).
    await page.getByRole("button", { name: "Ще дії" }).click();
    await page.getByRole("menuitem", { name: "Розділити" }).click();
    const split = page.getByRole("dialog", { name: "Розділити транзакцію" });
    await split.getByRole("button", { name: /^Категорія частини 1 / }).click();
    await split.getByRole("option", { name: "Аптека", exact: true }).click();
    await split.getByRole("textbox", { name: "Сума частини 1" }).fill("12,00");
    await split.getByRole("button", { name: /^Категорія частини 2 / }).click();
    await split.getByRole("option", { name: "Продукти", exact: true }).click();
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
    // The group offers «Запам’ятати» only with a category, and the categoriser sets it in the background (the worker's
    // jobs of earlier specs come first): wait until both «Сільпо» rows have one, then open the queue.
    const silpo = (await transactions(world)).filter((t) => t.counterparty?.startsWith("Сільпо"));
    expect(silpo).toHaveLength(2);
    await expect
      .poll(
        async () => {
          const found = await Promise.all(
            silpo.map((t) =>
              world.api<{ categoryId: string | null }>("GET", `/v1/transactions/${t.id}/category`),
            ),
          );
          return found.every((c) => c.categoryId !== null);
        },
        { timeout: 180_000 },
      )
      .toBe(true);
    await page.goto("/#/money/transactions/review");
    await page.getByText("Отримувачі / платники").click();
    // «По одній» above confirmed whichever row the queue showed first: take a «Сільпо» store still in the queue (both
    // have a category, so their group offers «Запам’ятати»).
    const queue = page.getByRole("list", { name: "Отримувачі / платники в черзі" });
    await expect(queue).toBeVisible();
    // BUD-12 Е-3 (#1503): a merchant is a row; its «Розгорнути групу «<мерчант>»» opens the group, and
    // «Запам’ятати й підтвердити групу» (owner 2026-12-11, 2а: no whole-group checkbox) makes the rule and confirms it.
    const merchant = (await queue.getByRole("button", { name: "Розгорнути групу «Сільпо 14»" }).count())
      ? "Сільпо 14"
      : "Сільпо 12";
    const row = queue.getByRole("listitem").filter({ hasText: merchant });
    await row.getByRole("button", { name: `Розгорнути групу «${merchant}»` }).click();
    // The opened panel loads its «Застосується до …» line above the button: until it is there the button still moves,
    // and a click at the position Playwright checked for stability lands on that line (CI, #1549 and #1599: no request
    // was sent, the trace's click point was inside the new line).
    await expect(row.getByText(/^Застосується до\s+\d+\s+так/)).toBeVisible();
    // The same for the parts below it: while «Чому …» and the group's transactions load, the panel changes its height
    // and the page may scroll under the pointer (CI of #2694).
    await expect(row.getByRole("region", { name: `Чому ${merchant}` })).toBeVisible();
    await expect(row.getByRole("list", { name: `Транзакції групи «${merchant}»` })).toBeVisible();
    await row.getByRole("button", { name: "Запам’ятати й підтвердити групу" }).click();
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
          timeout: 180_000,
        },
      )
      .toBe("rule");

    // The pencil «Змінити отримувача» (owner 2026-11-26; it replaced «Перейменувати мерчанта»), scope «У всіх».
    await page.goto(`/#/money/transactions/${created.id}`);
    await page.getByRole("button", { name: "Змінити отримувача" }).click();
    const rename = page.getByRole("dialog", { name: "Змінити отримувача" });
    await rename.getByRole("radio", { name: /^У всіх/ }).check({ force: true });
    await rename.getByRole("textbox", { name: /Назва/ }).fill("Кав'ярня «Синтетика»");
    await rename.getByRole("button", { name: "Зберегти" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Кав'ярня «Синтетика»" })).toBeVisible();

    // The rest of the queue is confirmed: «Усе розібрано».
    await page.goto("/#/money/transactions/review");
    const done = page.getByRole("heading", { name: "Усе розібрано" });
    const confirm = page.getByRole("button", { name: /^(Підтвердити|Лишити (\d+ )?без категорії)/ }).first();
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

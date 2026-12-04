import { randomBytes } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { test as base } from "@playwright/test";
import { ownerQuery } from "../../api/test/e2e-support.ts";
import { dayOf, eur, worldToday, monthOf, World } from "./world.ts";

/**
 * FLW-41@PoC «Правила і мерчанти» end to end (wave 2, row 147, the part the product has today): a person signs in, opens
 * «Гроші › Транзакції › Правила», makes a rule in the dialog «Правило категорії», looks at «Показати», applies it to the
 * existing transactions (at once and in the background), takes the application back, and sees the priority of the rules on
 * new transactions. The real API and the worker answer in a real browser at 1280 px; the state is built through the API
 * (the age of a run, which only time gives, is moved back in the database as its owner). Synthetic data only.
 * What the product does not have yet (merchant rename and merge screens, «Оригінальний опис») is not tested: PR body, «Прогалини».
 */
const test = base;
test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 800 } });

let world: World;
let p: Page;
let accountId: string;
const date = dayOf(monthOf(worldToday()), 1);

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  world = await World.create(browser);
  p = world.page;
  accountId = await world.account({
    kind: "current",
    name: "Поточний",
    balance: eur("10000.00"),
    balanceDate: dayOf(monthOf(worldToday()), 1),
  });
});
test.afterAll(async () => {
  await world?.close();
});

/** A transaction with a bank description (the merchant is cleaned from it); returns its id. */
const spend = async (description: string, amount = "5.00"): Promise<string> =>
  (
    await world.api<{ id: string }>("POST", "/v1/transactions", {
      accountId,
      amount: eur(`-${amount}`),
      date,
      counterparty: description,
      description,
    })
  ).id;
const categoryOf = (id: string) =>
  world.api<{ categoryId: string | null; source: string }>("GET", `/v1/transactions/${id}/category`);

/**
 * Waits until the worker has finished every categorization job of the space (the audit entries of the earlier tests'
 * runs and rules, the parts of a run): the job of a new transaction is queued behind them, so its category appears only
 * when they are done (#915: 58 audit jobs of the undo and the apply queued ahead of «PRIO SHOP 1»).
 */
const workerIdle = async () => {
  const household = await world.householdId();
  await expect
    .poll(
      async () =>
        (
          await ownerQuery(
            world.databaseUrl,
            `SELECT count(*) AS n FROM categorization.jobs WHERE household_id = $1 AND state IN ('queued', 'running')`,
            [household],
          )
        )[0]?.["n"],
      { message: "the worker has jobs of the space left", timeout: 60_000 },
    )
    .toBe("0");
};

/** «Нове правило»: «Опис містить <word>» → category; the checkbox is ticked when `apply`. Leaves the dialog open before «Зберегти правило». */
async function fillRule(word: string, category: string) {
  await p.goto("/#/money/transactions/rules");
  await p.getByRole("button", { name: "Нове правило" }).first().click();
  const dialog = p.getByRole("dialog", { name: "Правило категорії" });
  await dialog.getByLabel("Поле").selectOption({ label: "Опис" });
  await dialog.getByLabel("Оператор").selectOption({ label: "містить" });
  await dialog.getByLabel("Значення").fill(word);
  await dialog
    .getByRole("button", { name: /Категорія/ })
    .first()
    .click();
  await p.getByRole("option", { name: category }).click();
  return dialog;
}

test("FLW-41@PoC FR 4, FLW-41@PoC FR 5: the dialog has conditions (field, operator, value), «Категорія», «Додатково» and no action for assets", async () => {
  await p.goto("/#/money/transactions/rules");
  await p.getByRole("button", { name: "Нове правило" }).first().click();
  const dialog = p.getByRole("dialog", { name: "Правило категорії" });
  await expect(dialog.getByRole("group", { name: /Умови/ })).toBeVisible();
  await expect(dialog.getByLabel("Поле").locator("option").filter({ hasNotText: "Оберіть" })).toHaveText([
    "Мерчант",
    "Опис",
    "Сума",
    "Рахунок",
  ]);
  await expect(dialog.getByLabel("Оператор").locator("option").filter({ hasNotText: "Оберіть" })).toHaveText([
    "дорівнює",
    "містить",
  ]);
  await dialog.getByLabel("Поле").selectOption({ label: "Сума" });
  await expect(dialog.getByLabel("Оператор").locator("option").filter({ hasNotText: "Оберіть" })).toHaveText([
    "дорівнює",
    "більше за",
    "менше за",
  ]);
  await dialog.getByRole("button", { name: "+ Додати умову" }).click();
  await expect(dialog.getByLabel("Поле")).toHaveCount(2);
  await expect(dialog.getByText("Мають виконуватися всі умови")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Категорія/ }).first()).toBeVisible();
  await dialog.getByRole("button", { name: "Додатково" }).click();
  await expect(dialog.getByLabel("Теги")).toBeVisible();
  await expect(dialog.getByText("Лише для рахунків")).toBeVisible();
  await expect(dialog.getByText(/актив|зобов.язан/i)).toHaveCount(0);
  // Leave with the dialog open: the next test starts from the page's own address.
  await p.goto("/#/money/transactions");
  await p.reload();
});

const manualIds: string[] = [];
const silpoIds: string[] = [];
let groceries: string;
let cafes: string;
let runId = "";

test("FLW-41@PoC AC1, FLW-41@PoC FR 6: «Показати» lists the 34 transactions of «SILPO 1234» and changes none of them", async () => {
  test.setTimeout(120_000);
  groceries = await world.categoryId("Продукти");
  cafes = await world.categoryId("Кафе і ресторани");
  for (let i = 0; i < 34; i++) silpoIds.push(await spend("SILPO 1234"));
  // AC2's state: 3 of the 34 have a category set by hand.
  for (const id of silpoIds.slice(0, 3)) {
    await world.api("PUT", `/v1/transactions/${id}/category`, { categoryId: cafes });
    manualIds.push(id);
  }
  const dialog = await fillRule("SILPO", "Продукти");
  await expect(dialog.getByText(/Застосувати до 34\s+наявних транзакцій, що підходять/)).toBeVisible();
  await dialog.getByRole("button", { name: "Показати" }).click();
  const list = p.getByRole("dialog", { name: "Транзакції, що підходять" });
  await expect(list.getByText(/^34\s+транзакції\s+на/)).toBeVisible();
  await expect(list.getByText("Список нічого не змінює.")).toBeVisible();
  await expect(list.locator("tbody tr")).toHaveCount(34);
  await expect(list.locator("tbody tr").first()).toContainText("SILPO 1234");
  await list.locator(".ws-dialog-action").click();
  // Nothing was changed: the 31 have no category, the 3 keep the one set by hand.
  for (const id of silpoIds.slice(3)) expect((await categoryOf(id)).categoryId).toBeNull();
  for (const id of manualIds) expect((await categoryOf(id)).categoryId).toBe(cafes);
  await dialog.getByRole("button", { name: "Закрити" }).first().click();
});

test("FLW-41@PoC AC2, FLW-41@PoC FR 7: a category set by hand stays, and the result says «Пропущено: ручні зміни (3)»", async () => {
  const dialog = await fillRule("SILPO", "Продукти");
  await dialog.getByLabel(/Застосувати до 34\s+наявних транзакцій, що підходять/).check();
  const started = p.waitForResponse(
    (r) => r.request().method() === "POST" && /\/v1\/category-rules\/[^/]+\/apply$/.test(r.url()),
  );
  await dialog.getByRole("button", { name: "Зберегти правило" }).click();
  runId = ((await (await started).json()) as { id: string }).id;
  const notice = p.getByRole("status").filter({ hasText: "Правило застосовано" });
  await expect(notice.getByText("Правило застосовано: змінено 31 з 34")).toBeVisible();
  await expect(notice.getByText("Пропущено: ручні зміни (3)")).toBeVisible();
  for (const id of silpoIds.slice(3)) expect((await categoryOf(id)).categoryId).toBe(groceries);
  for (const id of manualIds) expect((await categoryOf(id)).categoryId).toBe(cafes);
});

test("FLW-41@PoC FR 8: the page lists the rule with its place and the buttons «Вище» and «Нижче»", async () => {
  await p.goto("/#/money/transactions/rules");
  const row = p.locator("tbody tr").first();
  await expect(row).toContainText("Опис містить «SILPO»");
  await expect(row.getByRole("button", { name: "Вище" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Нижче" })).toBeVisible();
});

test("FLW-41@PoC AC5: five days later «Відмінити» gives the previous values back", async () => {
  await ownerQuery(
    world.databaseUrl,
    `UPDATE categorization.rule_runs SET created_at = now() - interval '5 days', ended_at = now() - interval '5 days'
      WHERE household_id = $1 AND id = $2`,
    [await world.householdId(), runId],
  );
  await p.goto("/#/money/transactions/rules");
  const notice = p.getByRole("status").filter({ hasText: "Відмінити можна до" });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Відмінити" }).click();
  await expect(p.getByText(/Запуск відмінено: відновлено 31/)).toBeVisible();
  for (const id of silpoIds.slice(3)) expect((await categoryOf(id)).categoryId).toBeNull();
  for (const id of manualIds) expect((await categoryOf(id)).categoryId).toBe(cafes);
});

test("FLW-41@PoC AC4: of two rules that match, the one with the higher priority gives the category of a new transaction", async () => {
  // The worker first finishes the audit entries of the tests before (workerIdle), then the new transaction's job.
  test.setTimeout(120_000);
  const first = await world.api<{ id: string }>("POST", "/v1/category-rules", {
    conditions: [{ field: "description", operator: "contains", value: "PRIO" }],
    categoryId: cafes,
  });
  const second = await world.api<{ id: string }>("POST", "/v1/category-rules", {
    conditions: [{ field: "description", operator: "contains", value: "PRIO" }],
    categoryId: groceries,
  });
  await workerIdle();
  const before = await spend("PRIO SHOP 1");
  await expect.poll(async () => (await categoryOf(before)).categoryId).toBe(cafes);
  // FR 8: «Вище» on the second rule gives it the first place; the next transaction follows it.
  // The page may already stand on this address (it does after AC3), so it is reloaded to list the two new rules.
  await p.goto("/#/money/transactions/rules");
  await p.reload();
  const row = p.locator(`#rule-${second.id}`);
  await row.getByRole("button", { name: "Вище" }).click();
  // «SILPO» stands first, so the pair had the places 2 and 3: the second is now 2.
  await expect(p.locator(`#rule-${second.id} .rules-position`)).toHaveText("2");
  await expect(p.locator(`#rule-${first.id} .rules-position`)).toHaveText("3");
  await workerIdle();
  const after = await spend("PRIO SHOP 2");
  await expect.poll(async () => (await categoryOf(after)).categoryId).toBe(groceries);
});

test("FLW-41@PoC FR 9: a transaction entered by hand passes the rules by priority and shows the rule that set its category", async () => {
  test.setTimeout(90_000);
  await workerIdle();
  const id = await spend("PRIO SHOP 3");
  await expect
    .poll(async () => {
      const c = await world.api<{ source: string; rule?: { position: number } }>(
        "GET",
        `/v1/transactions/${id}/category`,
      );
      return `${c.source} ${c.rule?.position}`;
    })
    .toBe("rule 2");
});

test("FLW-41@PoC FR 3: the pencil «Змінити правило» in the details opens «Правило категорії» as a new rule filled in from the transaction (no merchant rule yet)", async () => {
  const id = await spend("PRIO SHOP 4");
  await p.goto(`/#/money/transactions/${id}`);
  await p.getByRole("button", { name: "Змінити правило" }).click();
  const dialog = p.getByRole("dialog", { name: "Правило категорії" });
  await expect(dialog).toBeVisible();
  // No rule of the merchant «Мерчант = …» yet: a new rule with the condition filled in from the transaction.
  await expect(dialog.getByLabel("Поле")).toHaveValue("merchant");
  await expect(dialog.getByLabel("Значення")).toHaveValue(/PRIO SHOP 4/i);
  await expect(dialog.getByRole("button", { name: "Зберегти правило" })).toBeVisible();
});

// Last: the rest of its 1 200 goes on in the worker after the test ends, so no other test of this space waits on it.
test("FLW-41@PoC AC3, FLW-41@PoC FR 7: 1 200 transactions are applied in the background with progress", async () => {
  test.setTimeout(150_000);
  // 1 200 requests are more than the 600 a minute of one client address (NFR-14 FR 5): every batch comes from its own address.
  let created = 0;
  for (let from = 0; from < 1200; from += 100) {
    const hex = randomBytes(4).toString("hex");
    created += (
      await Promise.all(
        Array.from({ length: 100 }, async () => {
          const res = await p.request.post("/v1/transactions", {
            headers: {
              origin: world.baseUrl,
              "X-Forwarded-For": `2001:db8:${hex.slice(0, 4)}:${hex.slice(4)}::1`,
            },
            data: {
              accountId,
              amount: eur("-1.00"),
              date,
              counterparty: "BIGSHOP 77",
              description: "BIGSHOP 77",
            },
          });
          expect(res.status()).toBe(201);
          return ((await res.json()) as { id: string }).id;
        }),
      )
    ).length;
  }
  expect(created).toBe(1200);
  const dialog = await fillRule("BIGSHOP", "Продукти");
  await dialog.getByLabel(/Застосувати до 1\s?200\s+наявних транзакцій, що підходять/).check();
  const started = p.waitForResponse(
    (r) => r.request().method() === "POST" && /\/v1\/category-rules\/[^/]+\/apply$/.test(r.url()),
  );
  await dialog.getByRole("button", { name: "Зберегти правило" }).click();
  const run = (await (await started).json()) as { id: string; status: string; count: number };
  expect(run.count).toBe(1200);
  expect(run.status).toBe("running");
  await expect(p.getByRole("progressbar", { name: /Оброблено \d+ з 1\s?200/ })).toBeVisible();
  // The first 500 went at once (FR 7); the rest runs in the worker, which the page follows once a second.
  const progress = await world.api<{ processed: number; count: number }>(
    "GET",
    `/v1/category-rule-runs/${run.id}`,
  );
  expect(progress.count).toBe(1200);
  expect(progress.processed).toBeGreaterThanOrEqual(500);
});

import { randomBytes } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { test as base } from "@playwright/test";
import { dayOf, eur, worldToday, monthOf, World } from "./world.ts";

/**
 * FLW-41@PoC AC3, FR 7 at its size: 1 200 transactions applied by a rule in the background (#1281). The test leaves its
 * space's jobs behind it (1 200 hand-offs in three modules and 1 200 categorizations), which the one worker of the stack
 * takes minutes to finish, and the foreground ones go before every background job of every space: ACC-POC-04 waited
 * 3.7 minutes for its two «Сільпо» categories behind them. A `.load.spec.ts` file runs in its own project after all
 * the others (playwright.config.ts), so nothing waits on what it leaves.
 */
const test = base;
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

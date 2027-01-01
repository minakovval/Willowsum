import { readFileSync } from "node:fs";
import { compare, measure, pageKey, settle, THEMES, v2Url, type Baseline } from "./a11y-v2.ts";
import { expect, h1, test } from "./fixtures.ts";
import { eur, World, worldToday } from "./world.ts";

/**
 * BUD-07@poc FR 23 in a real browser on the real API: the amount of a payment is changed on «Змінити платіж»; the list
 * shows the new one, and the charge already paid keeps the old one. Synthetic data.
 */
test("BUD-07@poc FR 23: the changed amount is in the list, the paid charge keeps the old one", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  const { page } = world;
  const today = worldToday();
  const account = await world.account({
    kind: "current",
    name: "Поточний",
    balance: eur("3200.00"),
    balanceDate: today,
  });
  const { id } = await world.api<{ id: string }>("POST", "/v1/recurring/payments", {
    type: "expense",
    frequency: "month",
    name: "Синтетичний спортзал",
    amount: eur("40.00"),
    anchorDate: today,
    accountId: account,
    categoryId: await world.categoryId("Продукти"),
  });
  // FR 8: a transaction of the payment's category and amount pays today's charge.
  await world.transaction(account, "-40.00", today, "Продукти");

  await page.goto("/#/planning/recurring");
  const row = page.locator(".rec-table tbody tr").filter({ hasText: "Синтетичний спортзал" });
  await expect(row).toContainText("40,00");
  await row.getByRole("button", { name: "Змінити: Синтетичний спортзал" }).click();
  await expect(h1(page)).toHaveText("Змінити платіж «Синтетичний спортзал»");
  const amount = page.getByRole("textbox", { name: /^Сума/ });
  await expect(amount).toHaveValue("40,00");
  await amount.fill("45,00");
  await page.getByRole("button", { name: "Зберегти" }).click();

  await expect(page).toHaveURL(/#\/planning\/recurring$/);
  await expect(page.getByRole("status").filter({ hasText: "змінено" })).toHaveText(
    "«Синтетичний спортзал» змінено.",
  );
  await expect(row).toContainText("45,00");
  const history = await world.api<{
    items: { dueOn: string; status: string; amount: { amount: string } | null; expectedAmount: unknown }[];
  }>("GET", `/v1/recurring/payments/${id}/charges`);
  const done = history.items.find((c) => c.dueOn === today);
  expect(done).toMatchObject({ status: "paid", expectedAmount: eur("40") });
  expect(history.items.filter((c) => c.dueOn > today).map((c) => c.expectedAmount)).toEqual([eur("45")]);
  // DS-06 (the E2 checks) on «Змінити платіж», both themes: nothing beyond what the app shell and the shared form
  // already fail on «Додати вручну» (a11y-v2-baseline.json, #2736) — the page adds no finding of its own.
  const baseline = JSON.parse(
    readFileSync(new URL("./a11y-v2-baseline.json", import.meta.url), "utf8"),
  ) as Baseline;
  for (const theme of THEMES) {
    await page.evaluate((t) => localStorage.setItem("ws-theme", t), theme);
    await page.goto("about:blank");
    await page.goto(v2Url(`/planning/recurring/${id}/edit`));
    await expect(amount).toHaveValue("45,00");
    await settle(page, theme);
    const found = await measure(page);
    const known = baseline[pageKey("з даними", theme, "/planning/recurring/new")];
    expect(compare(found.keys, known).added, found.detail).toEqual([]);
  }
  await world.close();
});

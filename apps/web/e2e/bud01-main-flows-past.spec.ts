import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * BUD-01@main-flows FR 3 (AC6, the box in the details) on the real stack at 1280 px: in «Змінити категорію» of a
 * transaction, «Змінити й у N уже розібраних» counts the other transactions of the merchant the run will change, is
 * off until «Запам’ятати» is on, and saving with it changes the past ones «за правилом». A merchant name of 60+
 * characters with one long word; the screenshot of the open dialog goes to `WS_SHOT`.
 */
const LONG =
  "Синтетичниймерчантздуженайдовшоюназвоюбезпробілів для перевірки переносу в діалозі зміни категорії";

test("BUD-01@main-flows FR 3 e2e: «Змінити й у N уже розібраних» in the details applies the rule to the past", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  try {
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("500.00"),
      balanceDate: "2026-11-01",
    });
    const ids: string[] = [];
    for (const [amount, date] of [
      ["-12.40", "2026-11-02"],
      ["-31.15", "2026-11-03"],
      ["-7.80", "2026-11-04"],
      ["-1284.60", "2026-11-05"],
    ] as const)
      ids.push(await world.transaction(account, amount, date, null, LONG));
    const p = world.page;
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.goto(`/#/money/transactions/${ids[3]}`);
    await p.getByRole("button", { name: "Змінити категорію" }).click();
    const dialog = p.getByRole("dialog", { name: "Змінити категорію" });
    await dialog.locator("button[aria-haspopup]").first().click();
    await p
      .getByRole("option", { name: /Продукти/ })
      .first()
      .click();
    const past = dialog.getByRole("checkbox", {
      name: /^Змінити й у 3\s+уже розібраних транзакціях «Синтетичний/,
    });
    await expect(past).toBeVisible();
    await expect(past).toBeDisabled();
    // What the three are: their categories now and, on request, the list; «було → стане» only with the box on.
    const summary = dialog.getByRole("list", { name: "Зараз у них такі категорії:" });
    await expect(summary).toContainText(/Без категорії · 3/);
    await p.setViewportSize({ width: 1280, height: 500 });
    const show = dialog.getByRole("button", { name: "Показати ці транзакції" });
    await show.click();
    const rows = dialog.getByRole("region", { name: "Вже розібрані транзакції" }).getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(rows.first().locator("ins")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Зберегти" })).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("button", { name: "Скасувати" })).toBeInViewport({ ratio: 1 });
    await show.click();
    await p.setViewportSize({ width: 1280, height: 900 });
    await dialog.getByRole("checkbox", { name: /^Запам’ятати: / }).check();
    await past.check();
    await show.click();
    await expect(rows.first().locator("ins")).toContainText("Продукти");
    await show.click();
    await p.mouse.move(1200, 20);
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/bud01-main-flows-past-1280.png",
      fullPage: true,
    });
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
    await dialog.getByRole("button", { name: "Зберегти" }).click();
    await expect(dialog).toBeHidden();
    for (const id of ids.slice(0, 3))
      await expect
        .poll(
          async () => (await world.api<{ source: string }>("GET", `/v1/transactions/${id}/category`)).source,
        )
        .toBe("rule");
  } finally {
    await world.close();
  }
});

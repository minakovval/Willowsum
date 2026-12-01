import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * BUD-06@PoC FR 9: on the real stack an expense written off from a savings goal («Витратити з цілі») shows the mark
 * «з цілі» in the list «Транзакції» (where the comparison's and the trend's «Показати транзакції» lead), the other
 * expense does not. 1280 px with a long merchant name; the screenshot goes to `WS_SHOT`.
 */
const LONG = "Надзвичайнодовганазвамерчантабезпробілівдляперевірки переносу рядка в списку";

test("BUD-06@PoC FR 9: an expense spent from a goal shows «з цілі» in the list (FLW-37@PoC FR 5)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const savings = await world.account({
      kind: "savings",
      name: "Накопичення",
      balance: eur("6000.00"),
      balanceDate: "2026-10-01",
    });
    const goal = await world.api<{ id: string }>("POST", "/v1/goals", {
      template: "travel",
      name: "Відпустка",
      target: eur("4000.00"),
      targetDate: "2027-07-01",
      part: { kind: "envelope", accountId: savings, startAmount: "4000.00" },
    });
    const hotel = await world.transaction(savings, "-1800.00", "2026-10-10", null, LONG);
    await world.transaction(savings, "-25.00", "2026-10-11", null, "Звичайна витрата");
    await world.api("POST", `/v1/goals/${goal.id}/spends`, {
      transactions: [{ transactionId: hotel, accountId: savings }],
    });
    const p = world.page;
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.goto("/#/money/transactions");
    const row = p.getByRole("link", { name: new RegExp(`^${LONG.slice(0, 20)}`) });
    await expect(row).toBeVisible();
    await expect(row).toHaveAccessibleName(/з цілі/);
    await expect(p.getByRole("link", { name: /^Звичайна витрата/ })).not.toHaveAccessibleName(/з цілі/);
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/bud06-from-goal-1280.png",
      fullPage: true,
    });
  } finally {
    await world.close();
  }
});

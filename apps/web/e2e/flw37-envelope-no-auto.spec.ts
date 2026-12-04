import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { eur, worldToday, World } from "./world.ts";

/**
 * FLW-37@PoC AC3 end to end (wave 2, row 148): a transfer of 199 € arrives on the account of a goal's part «Частина
 * рахунку (конверт)» — nothing is counted into the goal by itself, the card has no «Автовнесок», and the contribution
 * appears only after the manual «Внести». The real API and a real browser at 1280 px; synthetic accounts and amounts.
 */
test.use({ viewport: { width: 1280, height: 880 } });

interface Goal {
  readonly id: string;
  readonly collected: { readonly amount: string; readonly currency: string };
  readonly contributions: readonly unknown[];
}

test("FLW-37@PoC AC3: 199 € arrives on the envelope's account — not counted into the goal, no «Автовнесок»; counted only after the manual «Внести»", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const today = worldToday();
    const current = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("1000.00"),
      balanceDate: today,
    });
    const savings = await world.account({
      kind: "savings",
      name: "Накопичення",
      balance: eur("5000.00"),
      balanceDate: today,
    });
    const created = await world.api<Goal>("POST", "/v1/goals", {
      template: "travel",
      name: "Відпустка",
      target: eur("4000.00"),
      targetDate: `${Number(today.slice(0, 4)) + 1}-07-01`,
      part: { kind: "envelope", accountId: savings, startAmount: "1000.00" },
    });
    const collected = async (): Promise<string> =>
      (await world.api<{ goals: Goal[] }>("GET", "/v1/goals")).goals.find((g) => g.id === created.id)!
        .collected.amount;
    expect(Number(await collected())).toBe(1000);

    // 199 € reaches the account of the part (a transfer from another account of the space).
    const transfer = await world.page.request.fetch("/v1/transactions/transfers", {
      method: "POST",
      headers: {
        origin: world.baseUrl,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      data: JSON.stringify({
        fromAccountId: current,
        toAccountId: savings,
        amount: eur("199.00"),
        date: today,
      }),
    });
    expect(transfer.status(), await transfer.text()).toBe(201);

    // Not counted: the goal's collected sum and its contributions are as before, and the card has no «Автовнесок».
    expect(Number(await collected())).toBe(1000);
    const goals = (await world.api<{ goals: Goal[] }>("GET", "/v1/goals")).goals;
    expect(goals.find((g) => g.id === created.id)!.contributions).toHaveLength(0);
    const p = world.page;
    await p.goto("/#/planning/goals");
    await expect(p.getByRole("button", { name: "Внести" })).toBeVisible();
    await expect(p.getByText("Автовнесок")).toHaveCount(0);
    await expect(p.getByRole("button", { name: /Автовнесок/ })).toHaveCount(0);
    await expect(p.getByText(/1\s?000,00\s€/).first()).toBeVisible();

    // The manual «Внести» of 199 € is the only way the contribution appears.
    await p.getByRole("button", { name: "Внести" }).click();
    const dialog = p.getByRole("dialog", { name: /Внести у/ });
    await dialog.getByLabel(/Сума/).fill("199");
    await dialog.getByRole("button", { name: "Додати внесок" }).click();
    await expect(dialog).toBeHidden();
    await expect(p.getByText(/1\s?199,00\s€/).first()).toBeVisible();
    expect(Number(await collected())).toBe(1199);
  } finally {
    await world.close();
  }
});

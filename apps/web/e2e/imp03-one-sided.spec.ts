import { expect, test } from "@playwright/test";
import { runAxe } from "./a11y-v2.ts";
import { World, eur } from "./world.ts";

/**
 * IMP-03@poc FR 14, FR 15, FR 18, FR 22, S-059 «Пари» → «Односторонні» at 1280 px with long names: a flagged transfer,
 * a card payment and a marked one, with «Це переказ» and «Це не переказ». Accounts are real; the list is answered in
 * the browser with the shape of the server part (#760; the server has its own tests). The screenshot goes to `WS_SHOT`.
 */
const LONG = "Рахунок з надзвичайнодовгимсловомбезпробілівдляперевірки";

test("IMP-03@poc FR 14, FR 15, FR 22: «Односторонні» at 1280 px", async ({ browser }) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const account = await world.account({
      kind: "current",
      name: LONG,
      balance: eur("500.00"),
      balanceDate: "2026-11-01",
    });
    const p = world.page;
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const item = (n: number, amount: string, over: Record<string, unknown>) => ({
      transactionId: uuid(n),
      accountId: account,
      amount: { amount, currency: "EUR" },
      date: "2026-11-05",
      counterparty: null,
      description: null,
      state: "flagged",
      evidence: ["transfer-words"],
      ...over,
    });
    let items = [
      item(1, "-300.00", { description: `Переказ на рахунок у іншому банку ${LONG}` }),
      item(2, "600.00", { description: "Payment received — thank you", evidence: ["card-payment"] }),
      item(3, "-80.00", { state: "marked", description: "Переказ батькам" }),
    ];
    await p.route("**/v1/transfer-proposals", (r) =>
      r.fulfill({ json: { count: 0, items: [], more: false } }),
    );
    await p.route("**/v1/one-sided-transfers", (r) => r.fulfill({ json: { count: items.length, items } }));
    await p.route("**/v1/transactions/*/one-sided-transfer", (r) => {
      const id = r.request().url().split("/").at(-2);
      const { isTransfer } = r.request().postDataJSON() as { isTransfer: boolean };
      items = isTransfer
        ? items.map((i) => (i.transactionId === id ? { ...i, state: "marked" } : i))
        : items.filter((i) => i.transactionId !== id);
      return r.fulfill({ json: {} });
    });
    // The total of the part (FR 34), answered for the same three operations.
    const sum = (direction: "out" | "in", amount: string, count: number) => ({
      direction,
      amount: { amount, currency: "EUR" },
      approximate: false,
      withoutRateCount: 0,
      count,
    });
    await p.route("**/v1/pair-totals*", (r) =>
      r.fulfill({ json: { currency: "EUR", directions: [sum("out", "380.00", 2), sum("in", "600.00", 1)] } }),
    );
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.goto("/#/money/transactions/pairs");
    await p.getByRole("radio", { name: "Односторонні · 3" }).check({ force: true });
    await expect(p.getByRole("heading", { name: "Односторонній переказ" })).toHaveCount(3);
    await expect(p.getByText("платіж на картку")).toBeVisible();
    await expect(p.locator(".pairs-total")).toHaveText(/Списання380,00.€Надходження600,00.€/);
    expect(await runAxe(p)).toEqual([]);
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/imp03-one-sided-1280.png",
      fullPage: true,
    });
    await p.getByRole("button", { name: "Це переказ" }).first().click();
    await expect(p.getByText("Позначено як переказ")).toHaveCount(2);
    await p.getByRole("button", { name: "Це не переказ" }).first().click();
    await expect(p.getByRole("heading", { name: "Односторонній переказ" })).toHaveCount(2);
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});

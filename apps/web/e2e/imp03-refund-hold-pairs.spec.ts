import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * IMP-03@poc FR 10, FR 11, FR 18, S-059 «Пари» at 1280 px with long names: the cards «Повернення» and «Тимчасове блокування → витрата»
 * in «Пропозиції» and the three kinds in «Підтверджені» with «Роз'єднати». Accounts are real; the two lists are answered
 * in the browser with the shapes of #802, #804, #806 (the server part has its own tests). The screenshot goes to
 * `WS_SHOT` (the PR attaches it); the page must not scroll sideways.
 */
const LONG = "Рахунок з надзвичайнодовгимсловомбезпробілівдляперевірки";

test("IMP-03@poc FR 10, FR 11, FR 18: refund and hold cards and the confirmed list at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const card = await world.account({
      kind: "current",
      name: LONG,
      balance: eur("500.00"),
      balanceDate: "2026-11-01",
    });
    const p = world.page;
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const side = (id: number, amount: string, date: string) => ({
      accountId: card,
      amount: { amount, currency: "EUR" },
      date,
      transactionId: uuid(id),
    });
    const base = {
      ambiguousWith: [],
      bankRate: null,
      converted: null,
      difference: null,
      fee: null,
      rate: null,
      rateBand: null,
    };
    const proposals = [
      {
        ...base,
        pairKind: "refund",
        kind: "refund",
        confidence: "medium",
        score: 65,
        date: "2026-11-02",
        outflow: side(1, "-45.20", "2026-10-20"),
        inflow: side(2, "45.20", "2026-11-02"),
        evidence: [
          { code: "same-merchant", days: null, points: 30 },
          { code: "refund-30-days", days: 13, points: 20 },
        ],
      },
      {
        ...base,
        pairKind: "hold",
        kind: "hold",
        confidence: "high",
        score: 88,
        date: "2026-11-10",
        outflow: side(3, "-45.20", "2026-11-10"),
        inflow: side(4, "-46.00", "2026-11-12"),
        evidence: [
          { code: "hold-amount-close", days: null, points: 30 },
          { code: "hold-within-3-days", days: null, points: 20 },
        ],
      },
    ];
    const confirmedSide = (s: ReturnType<typeof side>, description: string | null) => ({
      ...s,
      counterparty: null,
      description,
    });
    const confirmed = ["transfer", "refund", "hold"].map((pairKind, i) => ({
      id: uuid(10 + i),
      pairKind,
      kind: pairKind === "transfer" ? "same-currency" : pairKind,
      date: "2026-11-10",
      fee: pairKind === "transfer" ? { amount: "2.00", currency: "EUR" } : null,
      currencyDifference: null,
      feeCategoryId: null,
      rate: null,
      outflow: confirmedSide(side(20 + i, "-45.20", "2026-11-10"), LONG),
      inflow: confirmedSide(side(30 + i, pairKind === "hold" ? "-46.00" : "45.20", "2026-11-12"), null),
    }));
    await p.route("**/v1/transfer-proposals", (r) =>
      r.fulfill({ json: { count: proposals.length, items: proposals, more: false } }),
    );
    await p.route("**/v1/transfer-pairs", (r) =>
      r.fulfill({ json: { count: confirmed.length, items: confirmed } }),
    );
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.goto("/#/money/transactions/pairs");
    await expect(p.getByRole("heading", { name: "Повернення" })).toBeVisible();
    await expect(p.getByRole("heading", { name: "Тимчасове блокування → витрата" })).toBeVisible();
    await expect(p.getByRole("radio", { name: "Пропозиції · 2" })).toBeChecked();
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/imp03-pairs-proposals-1280.png",
      fullPage: true,
    });
    await p.getByRole("radio", { name: "Підтверджені" }).check({ force: true });
    await expect(p.getByRole("button", { name: "Роз'єднати" })).toHaveCount(3);
    await p.screenshot({
      path: (process.env["WS_SHOT"] ?? "test-results/imp03-pairs-1280.png").replace(
        /\.png$/,
        "-confirmed.png",
      ),
      fullPage: true,
    });
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});

import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan, FileReview } from "./review.ts";

/** IMP-05@PoC FR 7 (#2471): what the apply writes of an operation's cell whose mark is in doubt. SYNTHETIC rows. */
const plan: FilePlan = {
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};
const run = async (currency: string, rows: readonly string[], balance = false) => {
  const header = `Date;Description;Card amount;Operation amount;Operation currency${balance ? ";Balance" : ""}`;
  const p = await isolatedStatementParser().parse(
    new TextEncoder().encode([header, ...rows.map((r, i) => `2026-03-1${i};S${i};${r}`)].join("\n") + "\n"),
    {},
    { account: { currencies: [currency], multiCurrency: false } },
  );
  const review = { accountCurrency: currency, checks: p.checks } as unknown as FileReview;
  const out = fileRows(p.events.events, plan, review);
  return {
    written: Object.fromEntries(out.rows.map((r) => [r.row, r.amount.amount.toFixed()])),
    issues: out.issues.map((i) => [i.row, i.issue]),
    asked: p.checks.clarifications.flatMap((c) =>
      c.kind === "amount" ? [[c.row, c.readings.map((r) => r.value)]] : [],
    ),
    flags: p.events.events.map((e) => e.flags),
  };
};

describe("IMP-05@PoC FR 7: a doubtful operation's cell is never written 1000 times larger in silence (#2471)", () => {
  it.each([
    ["a pair against «-12,50»", ["-950;-950.000;EUR", ";-12,50;EUR", ";-8.123;EUR"]],
    ["the mirrored pair against «-12.50»", ["-950;-950,000;EUR", ";-12.50;EUR", ";-8,123;EUR"]],
    ["a card comma and no proof", ["-950,50;;EUR", ";-7;EUR", ";-8.123;EUR"]],
    ["a column that shows the other mark", ["-950,50;;EUR", "-7,50;-7.50;EUR", ";-8.123;EUR"]],
  ])("IMP-05@PoC FR 7: «-8.123» EUR is refused by the apply — %s", async (_, rows) => {
    const out = await run("EUR", rows);
    expect(out.issues).toEqual([[4, "too-precise"]]);
    expect(out.written[4]).toBeUndefined();
  });

  it.each([
    [".", ["-950;-950.000;JPY", "-2000;-12,50;EUR", ";-8.000;JPY"]],
    [",", ["-950;-950,000;JPY", "-2000;-12.50;EUR", ";-8,000;JPY"]],
  ])("IMP-05@PoC FR 7: a purchase in euro does not make 8 yen 8000 («%s»)", async (_, rows) => {
    const out = await run("JPY", rows);
    expect(out.written[4]).toBe("-8");
    expect(out.asked.map(([row, readings]) => [row, [...(readings as string[])].sort()])).toEqual([
      [4, ["-8", "-8000"]],
    ]);
  });

  it("IMP-05@PoC FR 7: a question left unanswered writes what the column's pair proves, not the thousands", async () => {
    const out = await run("EUR", ["-950;-950.000;EUR", ";-12,50;EUR", ";-8.120;EUR"]);
    expect(out.asked.map(([row]) => row)).toContain(4);
    expect(out.written[4]).toBe("-8.12");
  });

  it("IMP-05@PoC FR 7: a row the balances confirm is written as read, neither asked nor marked", async () => {
    const out = await run(
      "EUR",
      ["-950,50;;EUR;20000,00", ";-8.400;EUR;11600,00", ";-1.123;EUR;10477,00", "-7,00;;EUR;10470,00"],
      true,
    );
    expect(out.written).toEqual({ 2: "-950.5", 3: "-8400", 4: "-1123", 5: "-7" });
    expect(out.asked).toEqual([]);
    expect(out.flags).toEqual([[], [], [], []]);
  });
});

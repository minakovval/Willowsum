// Security review of #2742 (ENG-09@engine FR 9): the thresholds over the file and over each table. Invented values.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { EngineReading } from "../../file-parsers/index.ts";
import { checkAgainstAccount, type Offer } from "./account-history.ts";

/** Tables of rows `[sum in the file, sum in the account, balance after the row]`; each row is shared. */
async function check(
  tables: readonly (readonly (readonly [string, string, string?])[])[],
  offers: readonly Offer[] = [],
  debt = false,
) {
  const date = "2026-04-03";
  const current = {
    tables: tables.map((lines, t) => ({
      firstRecord: t * 100 + 1,
      chronological: lines.map((_, i) => t * 100 + i + 2),
      operations: lines.map(([amount, , balance], i) => ({
        record: t * 100 + i + 2,
        row: t * 100 + i + 2,
        date,
        amount,
        text: `t${t} r${i}`,
        currency: null,
        balance: balance ?? null,
      })),
    })),
    open: [],
  } as unknown as EngineReading;
  const { checked, differs } = await checkAgainstAccount({
    current,
    reading: current,
    skip: new Set(),
    person: {},
    offers,
    descriptions: new Map(),
    currency: "EUR",
    debt,
    operations: async () =>
      tables.flatMap((lines, t) =>
        lines.map(([, amount], i) => ({
          date,
          amount: new Decimal(amount),
          currency: "EUR",
          description: `t${t} r${i}`,
        })),
      ),
    previousEnd: async () => null,
  });
  return { checked, differs: [...differs] };
}

describe("sec2742: ENG-09 requirement FR-9, the thresholds over the file and over a table", () => {
  it("tables too small to tell alone contradict together", async () => {
    const opposite = [
      ["-1", "1"],
      ["-2", "2"],
    ] as const;
    expect(await check([opposite, opposite])).toEqual({ checked: true, differs: ["direction"] });
  });

  it("a table with fewer than three shared operations tells nothing alone", async () => {
    const agreeing = ["1", "2", "3", "4", "5"].map((s) => [s, s] as const);
    const opposite = [
      ["-1", "1"],
      ["-2", "2"],
    ] as const;
    expect(await check([agreeing, opposite])).toEqual({ checked: true, differs: [] });
  });

  it("a debt told by a hint is what its balance is compared by", async () => {
    const lines = [
      ["-10", "-10", "110"],
      ["-5", "-5", "115"],
      ["-1", "-1", "116"],
    ] as const;
    const told = (moneyOrDebt: "money" | "debt"): Offer[] => [
      { table: 1, field: "balance-meaning", answers: { tables: { "1": { moneyOrDebt } } } },
    ];
    expect(await check([lines], told("debt"), true)).toEqual({ checked: true, differs: [] });
    const { differs } = await check([lines], told("money"), true);
    expect(differs).toContain("balance-meaning");
  });
});

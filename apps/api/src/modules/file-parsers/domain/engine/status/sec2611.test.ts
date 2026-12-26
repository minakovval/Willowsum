// Guards of the printed figures that no other test holds (ENG-07 FR 2, FR 3, FR 5). Invented data.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { compareFigures } from "../facts/checks.ts";
import type { LedgerRecord } from "../ledger.ts";
import { lines, search, statement } from "../search/fixtures.test-helper.ts";
import type { TableAnswers } from "../search/search.ts";
import { figureLines, printedFigures } from "./figures.ts";

const withTop = (top: string[], rows: string[][], answers?: Omit<TableAnswers, "table">) =>
  search([...lines(...top), ...rows], {
    around: top.map((_, i) => i),
    ...(answers ? { answers: { table: top.length, ...answers } } : {}),
  });
const roles = { amount: 2, balance: null } as const;
const byRow = { currency: { kind: "by-row", rest: null } } as const;

describe("guards of the printed figures", () => {
  it("ENG-07@engine, FR 2: an operation worded as a total leaves the file unverified", () => {
    const rows = statement([-1250, -300, 50000, -4210, -99, -15000, 2500, -760, -5000]);
    rows[8]![1] = "DEBIT TOTAL 4521";
    const { status } = withTop(["Opening balance; 1 000,00"], rows);
    expect(status!.groups).toMatchObject([{ status: "unverified", reason: "amount-unknown" }]);
  });

  it("ENG-07@engine, FR 5: ends of two codes, or beside two currencies, prove no direction", () => {
    const rows = lines("13.01.2026; Shop A; 3,00; EUR", "14.01.2026; Shop B; 7,00; EUR");
    const codes = withTop(["Opening balance; 1 000,00 USD", "Closing balance; 990,00 EUR"], rows, { roles });
    expect(codes.direction!.rule).toMatchObject({ basis: "open" });
    rows[1]![3] = "CHF";
    const two = withTop(["Opening balance; 1 000,00", "Closing balance; 990,00"], rows, { roles, ...byRow });
    expect(two.direction!.rule).toMatchObject({ basis: "open" });
  });

  it("ENG-07@engine, FR 2: with two currencies a figure without a code verifies neither", () => {
    const rows = lines(
      "13.01.2026; Shop A; 3,00; DR; EUR",
      "14.01.2026; Shop B; 7,00; DR; CHF",
      "15.01.2026; Shop C; 2,00; CR; EUR",
      "16.01.2026; Shop D; 4,00; CR; CHF",
    );
    const answers = { roles, ...byRow, direction: [{ field: "table", value: "as-marked" }] } as const;
    const read = (code: string) =>
      withTop([`Total debits; 3,00${code}`, `Total credits; 2,00${code}`], rows, answers).status!.groups.map(
        (group) => [group.currency, group.status],
      );
    expect(read(" EUR")).toContainEqual(["EUR", "verified"]);
    expect(read("")).toEqual([
      ["EUR", "unverified"],
      ["CHF", "unverified"],
    ]);
  });

  it("ENG-07@engine, FR 5: a figure of two readings is none while the file shows no decimal mark", () => {
    const scope = { operations: new Set([1]), currency: null, several: false };
    const opening = (text: string, mark: "dot" | "comma" | null) =>
      printedFigures(
        figureLines(
          [
            ["Opening balance", text],
            ["Shop A", "-100"],
          ],
          [0],
        ),
        { ...scope, mark },
      ).opening;
    expect(opening("1.000", null)).toEqual({ unavailable: "figure-unreadable" });
    expect(opening("1.000", "comma")).toMatchObject({ value: new Decimal("1000") });
    expect(opening("1000", null)).toMatchObject({ value: new Decimal("1000") });
  });

  it("IMP-17@engine FR 3: columns picked without the balance do not hide a broken chain", () => {
    const rows = statement([-1250, -300, 50000, -4210, -99, -15000, 2500, -760]);
    rows[4]![2] = "-1,99";
    expect(withTop([], rows, { roles }).status!.status).toBe("mismatch");
  });

  it("ENG-07@engine, FR 3: a reference to a cell is the number that cell prints, never one of an operation", () => {
    const record = (index: number, own: Partial<LedgerRecord>): LedgerRecord => ({
      ...{ index, class: "footer", reason: "after-table", marks: [], date: null, continuationOf: null },
      ...{ amount: null, balance: null },
      ...own,
    });
    const five = new Decimal("5");
    const compare = (at: number, cell: Decimal | null) =>
      compareFigures(
        { records: [record(0, { class: "operation", amount: five }), record(1, {})] },
        {
          ...{ kind: "closing-balance", account: null, currency: null, computed: five },
          reference: { origin: "printed", record: at, column: 2, value: five },
          cellAt: () => cell,
        },
      );
    expect(compare(1, five).state).toBe("passed");
    expect(() => compare(1, new Decimal("6"))).toThrow();
    expect(() => compare(1, null)).toThrow();
    expect(() => compare(0, five)).toThrow();
  });

  it("ENG-07@engine, FR 2: a subtotal is not the turnover of the file", () => {
    const kinds = (label: string) => figureLines([[label, "10,00"]], [0]).map((line) => line.kind);
    expect(kinds("Total debits")).toEqual(["turnoverOut"]);
    for (const label of [
      "Subtotal debits",
      "Sub total debits",
      "Sous-total débits",
      "Zwischensumme Soll",
      "Mezisoučet debet",
    ]) {
      expect(kinds(label), label).toEqual([]);
    }
  });

  it("ENG-07@engine, FR 2: a long run of spaces inside a labelled figure changes nothing", () => {
    const read = (gap: string) => figureLines([[`Closing balance:${gap}1 000,00`]], [0]);
    expect(read(" ".repeat(30))).toEqual(read(" "));
    expect(read(" ")).toHaveLength(1);
    // Two numbers apart are not one.
    expect(figureLines([["Closing balance: 3   250,00"]], [0])).toMatchObject([{ number: null }]);
  });
});

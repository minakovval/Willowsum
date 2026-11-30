import { describe, expect, it } from "vitest";
import { operationKind, operationTypes, type HistoryColumn, type HistoryRow } from "./index.ts";

/**
 * BUD-21@PoC FR 31, EC18: what a value of the operation-type column means — spelled as a person or a bank spells it
 * (a typo, a cut word, punctuation around it), and, for a value no word places, the sign of its amounts. Synthetic values.
 */
describe("BUD-21@PoC FR 31: a value of the operation-type column spelled loosely", () => {
  it("BUD-21@PoC FR 31: «Expence» (a misspelling of «Expense») is an expense", () => {
    expect(operationKind("Expence")).toBe("expense");
  });

  it("BUD-21@PoC FR 31: «Expens» (a cut word) is an expense", () => {
    expect(operationKind("Expens")).toBe("expense");
  });

  it("BUD-21@PoC FR 31: «Incom» is an income", () => {
    expect(operationKind("Incom")).toBe("income");
  });

  it("BUD-21@PoC FR 31: «витрта» (a letter missed) is an expense", () => {
    expect(operationKind("витрта")).toBe("expense");
  });

  it("BUD-21@PoC FR 31: case, spaces and punctuation around a word do not matter", () => {
    expect(operationKind("  EXPENSE. ")).toBe("expense");
    expect(operationKind("«Дохід»")).toBe("income");
    expect(operationKind("Надходження коштів")).toBe("income");
    expect(operationKind("Spendings")).toBe("expense");
    expect(operationKind("Revenues")).toBe("income");
  });

  it("BUD-21@PoC EC18: a value near no known word stays unknown — a question", () => {
    expect(operationKind("Коригування балансу")).toBeNull();
    expect(operationKind("Refund")).toBeNull();
    expect(operationKind("Exchange")).toBeNull();
    expect(operationKind("Інше")).toBeNull();
    expect(operationKind("")).toBeNull();
  });

  it("BUD-21@PoC FR 31: a transfer stays a transfer, and a word near «transfer» is never read as an expense or an income", () => {
    expect(operationKind("Transfer")).toBe("transfer");
    expect(operationKind("Переказ між рахунками")).toBe("transfer");
    expect(operationKind("Transfr")).toBeNull();
    expect(operationKind("Ignore")).toBeNull();
  });
});

describe("BUD-21@PoC FR 31: a value no word places, by the sign of its amounts", () => {
  const column: HistoryColumn = {
    column: 2,
    header: "Тип",
    role: {
      chosen: { value: "transfer-flag", label: "transfer-flag", score: 0.8, examples: [] },
      alternatives: [],
      evidence: [],
      flags: [],
    },
  };
  const row = (mark: string, amount: string): HistoryRow =>
    ({
      row: 1,
      date: "2026-03-01",
      amount,
      currency: "UAH",
      description: "Синтетичний опис",
      counterparty: null,
      category: null,
      subcategory: null,
      transferMark: mark,
      tags: null,
      account: null,
      flags: [],
    }) satisfies HistoryRow;

  it("BUD-21@PoC FR 31: amounts with a sign — a value all of whose amounts are negative is preselected as an expense by the sign, all positive as an income", () => {
    const types = operationTypes(
      [
        row("Витрата", "-10.00"),
        row("Списання X", "-5.00"),
        row("Списання X", "-7.00"),
        row("Зарахування Y", "3.00"),
        row("Мішане", "-1.00"),
        row("Мішане", "1.00"),
      ],
      [column],
    )!;
    expect(types.signed).toBe(true);
    expect(types.values).toEqual([
      { value: "Мішане", count: 2, kind: null, bySign: false },
      { value: "Списання X", count: 2, kind: "expense", bySign: true },
      { value: "Витрата", count: 1, kind: "expense", bySign: false },
      { value: "Зарахування Y", count: 1, kind: "income", bySign: true },
    ]);
  });

  it("BUD-21@PoC EC18: amounts without a sign — an unknown value stays a question", () => {
    const types = operationTypes([row("Витрата", "10.00"), row("Списання X", "5.00")], [column])!;
    expect(types.signed).toBe(false);
    expect(types.values.find((v) => v.value === "Списання X")).toEqual({
      value: "Списання X",
      count: 1,
      kind: null,
      bySign: false,
    });
  });
});

describe("BUD-21@PoC FR 31 (sign preselection guard)", () => {
  it("BUD-21@PoC FR 31: a value spelt near «transfer» or «ignore» is not preselected by the sign", () => {
    const col = {
      column: 1,
      role: { chosen: { value: "transfer-flag" }, alternatives: [], evidence: [] },
    } as never;
    const row = (mark: string, amount: string) =>
      ({
        row: 1,
        date: "2026-03-01",
        amount,
        currency: "UAH",
        description: "x",
        counterparty: null,
        category: null,
        subcategory: null,
        transferMark: mark,
        tags: null,
        account: null,
        flags: [],
      }) as never;
    const types = operationTypes(
      [row("Витрата", "-1.00"), row("Transver", "-5.00"), row("Ignor", "-2.00")],
      [col],
    )!;
    expect(types.values.filter((v) => v.value !== "Витрата").map((v) => [v.kind, v.bySign])).toEqual([
      [null, false],
      [null, false],
    ]);
  });
});

import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import {
  buildLedger,
  NothingToImportError,
  type OutcomeError,
  RECORD_CLASSES,
  settleOutcomes,
  type RecordLedger,
  type TableLayout,
} from "./index.ts";

// Synthetic readers: an ISO date and a plain decimal; «pending» is a state the caller knows but has not proven.
const readDate: TableLayout["readDate"] = (cell) => {
  if (cell.trim() === "") return { kind: "empty" };
  return /^\d{4}-\d{2}-\d{2}$/.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" };
};
const readFigure: TableLayout["readFigure"] = (cell) => {
  if (cell.trim() === "") return { kind: "empty" };
  return /^-?\d+(\.\d+)?$/.test(cell) ? { kind: "value", value: new Decimal(cell) } : { kind: "unreadable" };
};

/** Columns: date, description, amount, balance, state. Record 0 is the header. */
function layout(records: readonly unknown[], over: Partial<TableLayout> = {}): TableLayout {
  return {
    headerRecords: new Set([0]),
    firstRecord: 1,
    lastRecord: records.length - 1,
    columns: 5,
    dateColumn: 0,
    amountColumns: [2],
    balanceColumn: 3,
    stateColumn: 4,
    descriptionColumns: [1],
    balanceRecords: new Set(),
    totalRecords: new Set(),
    readDate,
    readFigure,
    readState: (value) => ({ pending: value === "pending", open: value !== "done" }),
    ...over,
  };
}

const HEADER = ["Date", "Description", "Amount", "Balance", "State"];
const row = (date: string, text: string, amount: string, balance = "", state = ""): string[] => [
  date,
  text,
  amount,
  balance,
  state,
];
const read = (body: string[][], over: Partial<TableLayout> = {}): RecordLedger => {
  const records = [HEADER, ...body];
  return buildLedger(records, layout(records, over));
};
const classes = (ledger: RecordLedger) => ledger.records.map((record) => record.class);
const total = (ledger: RecordLedger) => RECORD_CLASSES.reduce((sum, name) => sum + ledger.counts[name], 0);

describe("record classes", () => {
  it("ENG-02@engine FR 4: every record gets one of the nine classes with its index and a reason", () => {
    const records = [
      ["Statement"],
      HEADER,
      row("", "Opening", "100", ""),
      row("2026-03-01", "Shop", "-10"),
      row("", "second line", ""),
      row("", "", ""),
      row("2026-03-02", "Total", "-10"),
      row("2026-03-02", "??", "ten"),
      ["Printed by the bank"],
    ];
    const ledger = buildLedger(
      records,
      layout(records, {
        headerRecords: new Set([1]),
        firstRecord: 2,
        lastRecord: 7,
        balanceRecords: new Set([2]),
        totalRecords: new Set([6]),
      }),
    );
    expect(classes(ledger)).toEqual([
      "intro",
      "header",
      "balance",
      "operation",
      "continuation",
      "empty",
      "total",
      "unrecognised",
      "footer",
    ]);
    expect(ledger.records.map((record) => record.index)).toEqual(records.map((_, index) => index));
    expect(ledger.records.every((record) => record.reason.length > 0)).toBe(true);
    expect(ledger.records[4]?.continuationOf).toBe(3);
  });

  it("ENG-02@engine FR 4: a record with a value in the amount or balance column is never a continuation", () => {
    const ledger = read([
      row("2026-03-01", "Shop", "-10", "90"),
      row("", "carried", "", "90"),
      row("2026-03-02", "Note without amount", ""),
      row("", "orphan text", ""),
    ]);
    expect(classes(ledger).slice(2)).toEqual(["unrecognised", "unrecognised", "unrecognised"]);
  });

  it("ENG-02@engine FR 4: two undated records with an amount take the date above, with a mark", () => {
    const ledger = read([
      row("2026-03-01", "Shop", "-10"),
      row("", "Bakery", "-4.20"),
      row("", "Station", "-45.00"),
    ]);
    for (const record of ledger.records.slice(2)) {
      expect(record).toMatchObject({
        class: "operation",
        date: "2026-03-01",
        marks: ["date-from-row-above"],
      });
    }
  });

  it("ENG-02@engine FR 4: a single undated record, or one with nothing dated above, is unrecognised", () => {
    const single = read([row("2026-03-01", "Shop", "-10"), row("", "Bakery", "-4")]);
    expect(single.records[2]).toMatchObject({ class: "unrecognised", reason: "too-few-undated-records" });
    const top = read([row("", "a", "-1"), row("", "b", "-2"), row("2026-03-01", "c", "-3")]);
    expect(top.records.slice(1, 3).map((record) => record.reason)).toEqual([
      "no-date-above",
      "no-date-above",
    ]);
  });

  it("ENG-02@engine FR 4: the date above is not taken across a record whose date cannot be told", () => {
    const ledger = read([
      row("2026-03-01", "Shop", "-10"),
      row("03/02", "?", "-1"),
      row("", "a", "-1"),
      row("", "b", "-2"),
    ]);
    expect(classes(ledger).slice(2)).toEqual(["unrecognised", "unrecognised", "unrecognised"]);
  });

  it("ENG-02@engine AC11: an undated pending record is an operation without a date, not dated from above", () => {
    const ledger = read([
      row("2026-03-01", "Shop", "-10", "", "done"),
      row("", "Bakery", "-4", "", "done"),
      row("", "Station", "-5", "", "done"),
      row("", "Card hold", "-12.50", "", "pending"),
    ]);
    expect(ledger.records[4]).toMatchObject({
      class: "operation",
      date: null,
      marks: ["pending"],
      reason: "pending-without-date",
    });
    expect(ledger.openStates).toEqual([{ value: "pending", records: [4] }]);
  });

  it("ENG-02@engine edge case 15: the first table record without a date and a state is unrecognised and listed", () => {
    const ledger = read([
      row("", "Unknown", "-3"),
      row("2026-03-01", "Shop", "-10"),
      row("", "Bakery", "-4"),
    ]);
    expect(ledger.records[1]).toMatchObject({ class: "unrecognised", reason: "no-date-above", index: 1 });
  });

  it("ENG-07@engine FR 7: a would-be header that reads as date and amount is an operation", () => {
    const records = [HEADER, row("2026-03-01", "Shop", "-10"), row("2026-03-02", "Cafe", "-5"), HEADER];
    const ledger = buildLedger(records, layout(records, { headerRecords: new Set([0, 2, 3]) }));
    expect(classes(ledger)).toEqual(["header", "operation", "operation", "header"]);
  });

  it("ENG-07@engine FR 7: a would-be header that carries the balance chain on is not left a header", () => {
    const records = [
      HEADER,
      row("2026-03-01", "Shop", "-10", "90"),
      row("", "Cafe", "-5", "85"),
      row("", "Bar", "-5", "80"),
    ];
    const ledger = buildLedger(records, layout(records, { headerRecords: new Set([0, 2]) }));
    expect(classes(ledger)).toEqual(["header", "operation", "operation", "operation"]);
    const broken = [HEADER, row("2026-03-01", "Shop", "-10", "90"), row("", "Page", "-5", "85.01")];
    const kept = buildLedger(broken, layout(broken, { headerRecords: new Set([0, 2]) }));
    expect(classes(kept)).toEqual(["header", "operation", "header"]);
  });

  it("ENG-07@engine FR 7: a would-be header with date and amount but an unreadable balance needs a person", () => {
    const records = [
      HEADER,
      row("2026-03-01", "Shop", "-10", "90"),
      row("2026-03-02", "Cafe", "-5", "85 CR"),
      row("2026-03-03", "Bar", "-5", "80"),
    ];
    const ledger = buildLedger(records, layout(records, { headerRecords: new Set([0, 2]) }));
    expect(ledger.records[2]).toMatchObject({ class: "unrecognised", reason: "balance-unreadable" });
  });

  it("ENG-07@engine FR 7: the chain finds a would-be header newest first, in the first row and after a total", () => {
    const newestFirst = [
      HEADER,
      row("2026-03-03", "Bar", "-5", "80"),
      row("02/03", "Cafe", "-5", "85"),
      row("2026-03-01", "Shop", "-10", "90"),
    ];
    const firstRow = [HEADER, row("02/03", "Cafe", "-5", "85"), row("2026-03-03", "Bar", "-5", "80")];
    const afterTotal = [
      HEADER,
      row("2026-03-01", "Shop", "-10", "90"),
      row("", "Total", "-10"),
      row("02/03", "Cafe", "-5", "85"),
    ];
    const cases: [string[][], number, number[]][] = [
      [newestFirst, 2, []],
      [firstRow, 1, []],
      [afterTotal, 3, [2]],
    ];
    for (const [records, index, totals] of cases) {
      const ledger = buildLedger(
        records,
        layout(records, { headerRecords: new Set([0, index]), totalRecords: new Set(totals) }),
      );
      expect(ledger.records[index]).toMatchObject({ class: "unrecognised", reason: "date-unreadable" });
    }
  });

  it("ENG-07@engine AC10: 10 operations, two of them on two records, and a header are 13 records", () => {
    const body = Array.from({ length: 10 }, (_, i) => row("2026-03-01", `Op ${i}`, "-1"));
    body.splice(7, 0, row("", "more", ""));
    body.splice(3, 0, row("", "more", ""));
    const ledger = read(body);
    expect(ledger.records).toHaveLength(13);
    expect(ledger.counts).toMatchObject({ operation: 10, continuation: 2, header: 1, unrecognised: 0 });
    expect(total(ledger)).toBe(13);
  });

  it("ENG-07@engine edge case 8: a row split by an unquoted thousands comma needs a person; no operation of -1.00", () => {
    const records = [
      ["Date", "Description", "Amount", "Note"],
      ["2026-03-02", "Rent", "-1", "200.00", ""],
      ["2026-03-03", "Coffee", "-4.50", ""],
    ];
    const ledger = buildLedger(
      records,
      layout(records, { columns: 4, balanceColumn: null, stateColumn: null }),
    );
    expect(ledger.records[1]).toMatchObject({ class: "unrecognised", reason: "cell-count-differs" });
    expect(ledger.counts.operation).toBe(1);
    expect(settleOutcomes(ledger, [{ record: 2, outcome: "imported" }]).needsPerson).toEqual([1]);
  });
});

describe("nothing to import", () => {
  it("ENG-07@engine edge case 2: 50 records without one operation are an error with a reason", () => {
    const body = Array.from({ length: 50 }, () => row("?", "x", "y"));
    expect(() => read(body)).toThrow(NothingToImportError);
    try {
      read(body);
    } catch (error) {
      const failed = error as NothingToImportError;
      expect(failed.reason).toBe("table-records-unrecognised");
      expect(failed.ledger.counts.unrecognised).toBe(50);
    }
  });

  it("ENG-07@engine FR 11: balances alone or an empty file are no error; a header alone is", () => {
    const ledger = read([row("2026-03-01", "Opening", "500")], { balanceRecords: new Set([1]) });
    expect(ledger.counts).toMatchObject({ balance: 1, operation: 0 });
    expect(buildLedger([[""]], layout([[""]])).counts.empty).toBe(1);
    expect(() => read([])).toThrow(NothingToImportError);
  });
});

describe("outcomes", () => {
  const body = Array.from({ length: 98 }, (_, i) => row("2026-03-01", `Op ${i}`, "-1"));
  const ledger = read([...body, row("?", "a", "-1"), row("?", "b", "-1")]);
  const given = body.map((_, i) => ({
    record: i + 1,
    outcome: i < 3 ? ("duplicate" as const) : ("imported" as const),
  }));

  it("ENG-07@engine AC5: 100 data records are 95 imported, 3 duplicates and 2 unrecognised", () => {
    const results = settleOutcomes(ledger, given);
    expect(ledger.counts).toMatchObject({ operation: 98, unrecognised: 2 });
    expect(results.counts).toEqual({ imported: 95, duplicate: 3, skipped: 0, error: 0, failed: 0 });
    expect(results.needsPerson).toEqual([99, 100]);
  });

  it("ENG-07@engine FR 7: a missing, a second or a stray outcome is refused", () => {
    const refusal = (outcomes: typeof given) => {
      try {
        settleOutcomes(ledger, outcomes);
      } catch (error) {
        return (error as OutcomeError).code;
      }
      return null;
    };
    expect(refusal(given.slice(1))).toBe("OUTCOME_MISSING");
    expect(refusal([...given, { record: 1, outcome: "imported" }])).toBe("OUTCOME_REPEATED");
    expect(refusal([...given, { record: 99, outcome: "imported" }])).toBe("OUTCOME_NOT_AN_OPERATION");
  });
});

describe("identity", () => {
  it("ENG-07@engine FR 7: records = sum of all classes over generated tables", () => {
    // A seeded generator: the same tables on every run.
    let seed = 20261224;
    const pick = <T>(values: readonly T[]): T => {
      seed = (seed * 48271) % 2147483647;
      return values[seed % values.length]!;
    };
    const cell = () => pick(["", "", "2026-03-01", "-5", "10", "text", "pending", "done"]);
    for (let run = 0; run < 500; run += 1) {
      const records = Array.from({ length: pick([1, 2, 5, 12, 30]) }, () =>
        Array.from({ length: pick([1, 4, 5, 5, 5, 5, 6]) }, cell),
      );
      const some = () => new Set(records.map((_, i) => i).filter(() => pick([0, 1, 2, 3, 4, 5, 6]) === 0));
      let ledger: RecordLedger;
      try {
        ledger = buildLedger(
          records,
          layout(records, {
            headerRecords: some(),
            balanceRecords: some(),
            totalRecords: some(),
            firstRecord: pick([0, 1, 2]),
            lastRecord: records.length - pick([1, 2]),
          }),
        );
      } catch (error) {
        ledger = (error as NothingToImportError).ledger;
      }
      expect(ledger.records.map((record) => record.index)).toEqual(records.map((_, i) => i));
      expect(total(ledger)).toBe(records.length);
    }
  });
});

describe("a line under the operations that names a balance", () => {
  const ops = [row("2026-03-01", "Shop", "-10"), row("2026-03-02", "Cafe", "-5")];

  it("ENG-02@engine FR 6: an undated one outside the description column is a balance", () => {
    const ledger = read([...ops, ["Endsaldo", "", "85", "", ""]]);
    expect(classes(ledger)).toEqual(["header", "operation", "operation", "balance"]);
  });

  it("ENG-02@engine FR 6: a dated line with more than the word stays an operation", () => {
    const ledger = read([...ops, row("2026-03-03", "Endsaldo Korrektur", "-10")]);
    expect(classes(ledger).at(-1)).toBe("operation");
  });

  it("ENG-02@engine FR 6: a line with a date the column cannot read is not taken for a balance", () => {
    const ledger = read([...ops, ["03.03.2026", "Endsaldo", "-10", "", ""]]);
    expect(classes(ledger).at(-1)).not.toBe("balance");
  });
});

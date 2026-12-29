// ENG-08@engine FR 10, FR 11, AC 13: the rows of a reading and their counts — every row once. Every file here is
// invented.
import { describe, expect, it } from "vitest";

import { isolatedStatementParser, type EngineAnswers, type EngineReading } from "../../file-parsers/index.ts";
import { BatchNotFoundError } from "./batches.ts";
import { classCounts, engineRowsOf, rowsOfReading } from "./engine-reading.ts";

const parser = isolatedStatementParser();
/** The reading of a file, with every field that holds it answered by the first variant offered. */
async function read(...lines: string[]): Promise<EngineReading> {
  const bytes = () => Promise.resolve(new TextEncoder().encode(lines.join("\n")));
  let answers: EngineAnswers = {};
  for (;;) {
    const got = await parser.readEngine(bytes, { uploadedOn: "2026-07-01", account: null }, answers);
    const next = got.open.find((open) => open.blocks)?.variants[0]?.answers;
    if (!next) return got;
    answers = { ...answers, ...next, tables: { ...answers.tables, ...next.tables } };
  }
}

const total = (counts: ReturnType<typeof classCounts>) =>
  counts.operations + counts.skipped.reduce((sum, c) => sum + c.count, 0);

describe("ENG-08@engine FR 11: the counts account for every row of the report once", () => {
  it("ENG-08@engine AC13: two totals and one balance are counted and listed as rows", async () => {
    const reading = await read(
      "Date;Description;Amount;Balance",
      "13.04.2026;A;-10.00;90.00",
      "15.04.2026;B;-5.00;85.00",
      "17.04.2026;C;40.00;125.00",
      "18.04.2026;D;-0.50;124.50",
      ";Total;24.50;",
      ";Total;24.50;",
      ";Closing balance;;124.50",
    );
    const counts = classCounts(reading);
    const by = new Map(counts.skipped.map((c) => [c.class, c.count]));
    expect(counts.operations).toBe(4);
    expect([by.get("total"), by.get("balance")]).toEqual([2, 1]);
    const rows = rowsOfReading(reading);
    expect(
      rows.filter((r) => r.class === "total" || r.class === "balance").map((r) => [r.row, r.text]),
    ).toEqual([
      [6, "Total · 24.50"],
      [7, "Total · 24.50"],
      [8, "Closing balance · 124.50"],
    ]);
    expect(total(counts)).toBe(rows.length);
  });

  it("ENG-08@engine AC13: a listed row has its number and its words, a long number only its last 4", async () => {
    const reading = await read(
      "Opening balance: 100.00",
      "",
      "Date;Description;Amount;Balance",
      "13.04.2026;A;-10.00;90.00",
      "15.04.2026;B;-5.00;85.00",
      "17.04.2026;C;40.00;125.00",
      "18.04.2026;D;-0.50;124.50",
      ";Total card 4111 1111 1111 1111;24.50;",
      ";Closing balance UA213223130000026007233566001;;124.50",
    );
    const skipped = rowsOfReading(reading).filter((r) => r.reason !== null && r.class !== "header");
    expect(skipped.every((r) => r.row !== null)).toBe(true);
    const shown = skipped.filter((r) => r.class !== "empty");
    expect(shown.map((r) => [r.row, r.text])).toEqual([
      [1, expect.stringContaining("Opening balance")],
      [8, expect.stringContaining("Total card …1111")],
      [9, expect.stringContaining("Closing balance …6001")],
    ]);
    expect(JSON.stringify(reading.report)).not.toMatch(/4111 1111|UA2132231/);
    expect(total(classCounts(reading))).toBe(rowsOfReading(reading).length);
  });

  it("ENG-08@engine FR 11: a record in both the report and unplaced is one row; one in neither other list is not lost", () => {
    const line = (record: number, kind: string) => ({
      record,
      row: record + 1,
      block: null,
      class: kind,
      reason: "date-unreadable",
      marks: [],
      cells: ["digest"],
    });
    const reading = {
      tables: [
        { operations: [{ record: 1, row: 2, marks: [], text: "A", amount: "-10.50", balance: "90.00" }] },
      ],
      report: [line(0, "header"), line(2, "operation")],
      unplaced: [2, 9],
    } as unknown as EngineReading;
    const rows = rowsOfReading(reading);
    expect(rows.map((r) => [r.record, r.row, r.class, r.reason])).toEqual([
      [0, 1, "header", "date-unreadable"],
      [1, 2, "operation", null],
      [2, 3, "operation", "date-unreadable"],
      [9, null, "unplaced", "unplaced"],
    ]);
    expect([rows[1]!.amount, rows[1]!.balance]).toEqual(["-10.50", "90.00"]);
    const counts = classCounts(reading);
    expect(counts).toEqual({
      operations: 1,
      skipped: [
        { class: "header", count: 1 },
        { class: "operation", count: 1 },
        { class: "unplaced", count: 1 },
      ],
      unplaced: 2,
    });
    expect(total(counts)).toBe(rows.length);
    expect(JSON.stringify(rows)).not.toContain("digest");
  });

  it("ENG-08@engine FR 11: on a file with rows nobody can read, the rows are the engine's records, each once", async () => {
    const reading = await read(
      "Date;Description;Amount",
      "13.04.2026;A;-10.00",
      "15.04.2026;B;-5.00",
      "soon;C;-7.00",
      "17.04.2026;D;100.00",
      "",
      "a note under the table 12.50",
    );
    const records = [
      ...reading.tables.flatMap((t) => t.operations.map((o) => o.record)),
      ...reading.report.map((l) => l.record),
      ...reading.unplaced,
    ];
    const rows = rowsOfReading(reading);
    expect(rows.map((r) => r.record)).toEqual([...new Set(records)].sort((a, b) => a - b));
    expect(total(classCounts(reading))).toBe(rows.length);
    expect(rows.length).toBeGreaterThan(3);
  });
});

describe("ENG-08@engine FR 10: a cursor of a batch removed meanwhile", () => {
  it("ENG-08@engine FR 10: the batch gone before its state is read for the 409 is not found", async () => {
    let looks = 0;
    const tx = {
      findBatch: async () => (looks++ === 0 ? { state: "needs-review" } : null),
      files: async () => [{ id: "file", fileId: "stored" }],
    };
    const ctx = {
      run: (work: (t: typeof tx) => unknown) => work(tx),
      ports: {},
      householdId: "household",
    } as unknown as Parameters<typeof engineRowsOf>[0];
    const after = { parseId: "parse", record: 0 };
    await expect(engineRowsOf(ctx, "batch", "file", { view: "operations", limit: 1, after })).rejects.toThrow(
      BatchNotFoundError,
    );
  });
});
